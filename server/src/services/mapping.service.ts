import { prisma } from "../config/prisma.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { FieldMapping } from "../generated/prisma/client.js";
import { type Analysis } from "../mapping/analyze.js";
import { buildProfile, checkMapping, type MappingState } from "../mapping/profile.js";
import { FIELD_BY_ID, type TargetType } from "../mapping/shopifyFields.js";
import { buildContext, detectPlatform, suggestMappings, type Confidence } from "../mapping/suggest.js";
import type { ApproveInput, UpdateColumnInput } from "../schemas/mapping.schema.js";
import { getAnalysis } from "./analysis.service.js";

const CONFIDENCE_RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

function parseConfig(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return null;
  }
}

const toState = (m: FieldMapping): MappingState => ({
  column: m.sourceColumn,
  targetType: m.targetType as TargetType,
  targetField: m.targetField,
  status: m.status as "SUGGESTED" | "APPROVED",
});

/**
 * Makes the stored mappings match the file's current columns: columns that are new
 * get suggestions, columns that no longer exist are dropped, existing choices stay.
 */
export async function syncMappings(fileId: string, analysis: Analysis) {
  const existing = await prisma.fieldMapping.findMany({ where: { sourceFileId: fileId } });
  const have = new Set(existing.map((m) => m.sourceColumn));
  const names = new Set(analysis.columns.map((c) => c.name));

  const stale = existing.filter((m) => !names.has(m.sourceColumn)).map((m) => m.id);
  const missing = analysis.columns.filter((c) => !have.has(c.name));

  let created = 0;
  if (missing.length > 0) {
    const { platform } = detectPlatform(analysis.columns.map((c) => c.name));
    const ctx = buildContext(analysis.columns, analysis.duplicateColumns, platform);
    // suggest against the whole file so cross-column rules (conflicts, options) stay consistent
    const all = suggestMappings(analysis.columns, ctx);
    const wanted = new Set(missing.map((c) => c.name));
    const rows = all.filter((s) => wanted.has(s.column));
    await prisma.$transaction([
      ...stale.map((id) => prisma.fieldMapping.delete({ where: { id } })),
      ...rows.map((s) =>
        prisma.fieldMapping.upsert({
          where: { sourceFileId_sourceColumn: { sourceFileId: fileId, sourceColumn: s.column } },
          update: {},
          create: {
            sourceFileId: fileId,
            sourceColumn: s.column,
            targetType: s.targetType,
            targetField: s.targetField,
            config: s.config ? JSON.stringify(s.config) : null,
            confidence: s.confidence,
            reason: s.reason,
            status: "SUGGESTED",
          },
        }),
      ),
    ]);
    created = rows.length;
  } else if (stale.length > 0) {
    await prisma.fieldMapping.deleteMany({ where: { id: { in: stale } } });
  }
  return { created };
}

export async function getMapping(projectId: string, fileId: string) {
  const analysis = await getAnalysis(projectId, fileId);
  const { created } = await syncMappings(fileId, analysis);

  if (created > 0) {
    // first time this file reaches the mapping step
    await prisma.project.updateMany({ where: { id: projectId, currentStep: "UPLOAD" }, data: { currentStep: "MAPPING" } });
  }

  const rows = await prisma.fieldMapping.findMany({ where: { sourceFileId: fileId } });
  const byColumn = new Map(rows.map((m) => [m.sourceColumn, m]));
  const states = rows.map(toState);

  const { platform, evidence } = detectPlatform(analysis.columns.map((c) => c.name));
  const profile = buildProfile(analysis, states, platform, evidence);
  const issues = checkMapping(analysis, states, profile);

  const columns = analysis.columns.map((c) => {
    const m = byColumn.get(c.name)!;
    return {
      ...c,
      mapping: {
        targetType: m.targetType as TargetType,
        targetField: m.targetField,
        config: parseConfig(m.config),
        confidence: m.confidence as Confidence,
        reason: m.reason,
        status: m.status as "SUGGESTED" | "APPROVED",
      },
    };
  });

  const count = (f: (m: FieldMapping) => boolean) => rows.filter(f).length;
  return {
    fileId,
    analysis: {
      rowCount: analysis.rowCount,
      generatedAt: analysis.generatedAt,
      durationMs: analysis.durationMs,
      duplicateColumns: analysis.duplicateColumns,
    },
    profile,
    columns,
    summary: {
      total: rows.length,
      approved: count((m) => m.status === "APPROVED"),
      needsReview: count((m) => m.status !== "APPROVED"),
      shopify: count((m) => m.targetType === "shopify"),
      metafield: count((m) => m.targetType === "metafield"),
      ignored: count((m) => m.targetType === "ignore"),
      unassigned: count((m) => m.targetType === "unassigned"),
    },
    issues,
  };
}

/** Records a decision. Any edit counts as approval: the user chose it. */
export async function updateColumn(projectId: string, fileId: string, input: UpdateColumnInput) {
  const analysis = await getAnalysis(projectId, fileId);
  await syncMappings(fileId, analysis);
  const existing = await prisma.fieldMapping.findUnique({
    where: { sourceFileId_sourceColumn: { sourceFileId: fileId, sourceColumn: input.column } },
  });
  if (!existing) throw new HttpError(404, `Column "${input.column}" does not exist in this file`);
  const field = input.targetField ? FIELD_BY_ID.get(input.targetField) : null;
  await prisma.fieldMapping.update({
    where: { id: existing.id },
    data: {
      targetType: input.targetType,
      targetField: input.targetType === "shopify" ? input.targetField! : null,
      config: input.config && Object.keys(input.config).length ? JSON.stringify(input.config) : null,
      confidence: "high",
      reason:
        input.targetType === "shopify"
          ? `Set by you: ${field?.label}.`
          : `Set by you: ${input.targetType === "ignore" ? "ignore" : input.targetType === "metafield" ? "keep as a metafield" : "leave unassigned"}.`,
      status: "APPROVED",
    },
  });
  return getMapping(projectId, fileId);
}

/** Approves suggestions. Unassigned columns are never auto-approved: they need a decision. */
export async function approveSuggestions(projectId: string, fileId: string, input: ApproveInput) {
  const analysis = await getAnalysis(projectId, fileId);
  await syncMappings(fileId, analysis);
  const min = CONFIDENCE_RANK[input.minConfidence];
  const rows = await prisma.fieldMapping.findMany({
    where: { sourceFileId: fileId, status: "SUGGESTED", targetType: { not: "unassigned" } },
  });
  const only = input.columns ? new Set(input.columns) : null;
  const ids = rows
    .filter((m) => CONFIDENCE_RANK[m.confidence as Confidence] >= min && (!only || only.has(m.sourceColumn)))
    .map((m) => m.id);
  if (ids.length > 0) await prisma.fieldMapping.updateMany({ where: { id: { in: ids } }, data: { status: "APPROVED" } });
  return { approved: ids.length, mapping: await getMapping(projectId, fileId) };
}

/** Throws away every decision and re-runs the suggestions from scratch. */
export async function resetMapping(projectId: string, fileId: string) {
  await getAnalysis(projectId, fileId); // validates the file
  await prisma.fieldMapping.deleteMany({ where: { sourceFileId: fileId } });
  return getMapping(projectId, fileId);
}

export async function refreshAnalysis(projectId: string, fileId: string) {
  await getAnalysis(projectId, fileId, true);
  return getMapping(projectId, fileId);
}
