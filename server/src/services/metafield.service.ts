import { prisma } from "../config/prisma.js";
import type { MetafieldDefinition } from "../generated/prisma/client.js";
import type { ColumnStats } from "../mapping/analyze.js";
import { ATTRIBUTE_FIELD_IDS, FIELD_BY_ID } from "../mapping/shopifyFields.js";
import type { Confidence } from "../mapping/suggest.js";
import {
  destinationWarning, humanize, recommendDestination, recommendType, slugKey, typeWarning, uniqueKey, type Destination,
} from "../metafields/recommend.js";
import { DEFAULT_NAMESPACE, TYPE_BY_ID, type OwnerType } from "../metafields/types.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { BulkInput, UpdateDefinitionInput } from "../schemas/metafield.schema.js";
import { getAnalysis } from "./analysis.service.js";
import { getAttributeAnalysis } from "./attributes.service.js";
import { syncMappings } from "./mapping.service.js";

type SourceKind = "column" | "attribute";
type Config = Record<string, string>;

interface Source {
  kind: SourceKind;
  column: string;
  key: string; // "" for whole columns
  label: string;
  stats: ColumnStats;
  isVariantAxis: boolean;
}

interface PackedInfo {
  column: string;
  rowsWithData: number;
  keyCount: number;
  truncated: boolean;
}

type DefWithFile = MetafieldDefinition & { sourceFile: { originalName: string } };

const sourceId = (kind: string, column: string, key: string) => `${kind}\u0000${column}\u0000${key}`;
const slot = (d: Pick<MetafieldDefinition, "ownerType" | "namespace" | "key">) => `${d.ownerType}\u0000${d.namespace}\u0000${d.key}`;
const rankDown = (c: Confidence, max: Confidence): Confidence => {
  const order: Confidence[] = ["low", "medium", "high"];
  return order[Math.min(order.indexOf(c), order.indexOf(max))];
};
const parseConfig = (raw: string | null): Config | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Config;
  } catch {
    return null;
  }
};
const singleUse = (fieldId: string | null) => !!fieldId && !FIELD_BY_ID.get(fieldId)?.multi;

/** Everything in this file that needs a home: columns the user marked as metafields, and keys of packed columns. */
export async function collectSources(projectId: string, fileId: string) {
  const analysis = await getAnalysis(projectId, fileId);
  await syncMappings(fileId, analysis);
  const maps = await prisma.fieldMapping.findMany({ where: { sourceFileId: fileId } });
  const stats = new Map(analysis.columns.map((c) => [c.name, c]));
  const order = new Map(analysis.columns.map((c, i) => [c.name, i]));
  maps.sort((a, b) => (order.get(a.sourceColumn) ?? 0) - (order.get(b.sourceColumn) ?? 0));

  const sources: Source[] = [];
  /** standard fields already fed by a whole column: field id -> column */
  const columnTargets = new Map<string, string>();
  for (const m of maps) {
    const s = stats.get(m.sourceColumn);
    if (m.targetType === "metafield" && s) {
      sources.push({ kind: "column", column: m.sourceColumn, key: "", label: m.sourceColumn, stats: s, isVariantAxis: false });
    }
    if (m.targetType === "shopify" && m.targetField && (s?.nonEmpty ?? 0) > 0) columnTargets.set(m.targetField, m.sourceColumn);
  }

  const variationsColumn = maps.find((m) => m.targetType === "shopify" && m.targetField === "structure.variations")?.sourceColumn ?? null;
  const packed: PackedInfo[] = [];
  const axes = new Set<string>();
  for (const m of maps) {
    if (m.targetType !== "shopify" || m.targetField !== "structure.attributesKeyValue") continue;
    const attrs = await getAttributeAnalysis(projectId, fileId, analysis.rowCount, m.sourceColumn, variationsColumn);
    attrs.axes.forEach((a) => axes.add(a.toLowerCase()));
    packed.push({ column: m.sourceColumn, rowsWithData: attrs.rowsWithData, keyCount: attrs.keys.length, truncated: attrs.truncated });
    for (const k of [...attrs.keys].sort((a, b) => b.nonEmpty - a.nonEmpty)) {
      sources.push({
        kind: "attribute", column: m.sourceColumn, key: k.name, label: k.name, stats: k,
        isVariantAxis: axes.has(k.name.toLowerCase()),
      });
    }
  }
  return { sources, packed, axes: [...axes], variationsColumn, rowCount: analysis.rowCount, columnTargets };
}

/** Creates recommendations for new sources and removes rows whose source is gone. Existing rows are kept. */
async function syncDefinitions(projectId: string, fileId: string, sources: Source[], columnTargets: Map<string, string>) {
  const existing = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId } });
  const wanted = new Set(sources.map((s) => sourceId(s.kind, s.column, s.key)));
  const have = new Set(existing.map((d) => sourceId(d.sourceKind, d.sourceColumn, d.sourceKey)));
  const stale = existing.filter((d) => !wanted.has(sourceId(d.sourceKind, d.sourceColumn, d.sourceKey)));
  const missing = sources.filter((s) => !have.has(sourceId(s.kind, s.column, s.key)));

  if (stale.length > 0) await prisma.metafieldDefinition.deleteMany({ where: { id: { in: stale.map((d) => d.id) } } });
  if (missing.length === 0) return 0;

  // decisions already approved for other files of this project are reused
  const others = await prisma.metafieldDefinition.findMany({
    where: { projectId, status: "APPROVED", NOT: { sourceFileId: fileId } },
    include: { sourceFile: { select: { originalName: true } } },
  });
  const reusable = new Map(others.map((d) => [slugKey(d.sourceKey || d.sourceColumn), d]));

  const usedKeys = new Map<string, Set<string>>(); // owner + namespace -> metafield keys taken in this file
  const take = (owner: string, namespace: string, key: string) => {
    const k = `${owner}\u0000${namespace}`;
    if (!usedKeys.has(k)) usedKeys.set(k, new Set());
    const unique = uniqueKey(key, usedKeys.get(k)!);
    usedKeys.get(k)!.add(unique);
    return unique;
  };
  const usedFields = new Map(columnTargets); // single-use standard fields already taken: field -> who
  const staleIds = new Set(stale.map((d) => d.id));
  for (const d of existing) {
    if (staleIds.has(d.id)) continue;
    take(d.ownerType, d.namespace, d.key);
    if (d.destination === "field" && d.targetField && d.status !== "EXCLUDED") usedFields.set(d.targetField, d.sourceKey || d.sourceColumn);
  }

  const rows = missing.map((s) => {
    const base = { projectId, sourceFileId: fileId, sourceKind: s.kind, sourceColumn: s.column, sourceKey: s.key, status: "SUGGESTED" };
    const prior = reusable.get(slugKey(s.label));
    if (prior) {
      return {
        ...base,
        destination: prior.destination, targetField: prior.targetField, config: prior.config,
        ownerType: prior.ownerType, namespace: prior.namespace, key: take(prior.ownerType, prior.namespace, prior.key),
        name: prior.name, description: prior.description, type: prior.type, confidence: "high",
        reason: `Reuses the decision approved for "${prior.sourceFile.originalName}".`,
      };
    }

    const type = recommendType(s.stats);
    let destination: Destination = "metafield";
    let targetField: string | null = null;
    let config: Config | null = null;
    let confidence: Confidence = type.confidence;
    let reason = type.reason;

    if (s.kind === "column") {
      reason = `You marked this column as a metafield. ${type.reason}`;
    } else {
      const home = recommendDestination(s.stats, s.isVariantAxis);
      const taken = home?.destination === "field" && singleUse(home.targetField) ? usedFields.get(home.targetField!) : undefined;
      if (home && taken) {
        confidence = "medium";
        reason = `Would fit ${FIELD_BY_ID.get(home.targetField!)?.label}, but "${taken}" already provides it, so it is kept as a metafield. ${type.reason}`;
      } else if (home) {
        ({ destination, targetField, config, confidence, reason } = home);
        if (destination === "metafield") reason = `${home.reason} ${type.reason}`;
        if (destination === "field" && singleUse(targetField)) usedFields.set(targetField!, s.label);
      } else {
        confidence = rankDown(type.confidence, "medium"); // no standard home; you have not asked for this one yet
        reason = `No standard Shopify field for this, so it is a metafield candidate. ${type.reason}`;
      }
      if (s.stats.fillRate < 0.01) {
        confidence = "low";
        reason = `Present on only ${s.stats.nonEmpty.toLocaleString("en-US")} row(s). ${reason}`;
      }
    }

    return {
      ...base,
      destination, targetField, config: config ? JSON.stringify(config) : null,
      ownerType: "PRODUCT", namespace: DEFAULT_NAMESPACE, key: take("PRODUCT", DEFAULT_NAMESPACE, slugKey(s.label)),
      name: humanize(s.label), description: null, type: type.type, confidence, reason,
    };
  });
  await prisma.metafieldDefinition.createMany({ data: rows });
  return rows.length;
}

type Identity = Pick<MetafieldDefinition, "id" | "destination" | "targetField" | "ownerType" | "namespace" | "key" | "type">;

/** Why this row cannot be approved as it stands, or null. */
function conflictFor(d: Identity, inFile: MetafieldDefinition[], otherFiles: DefWithFile[], columnTargets: Map<string, string>): string | null {
  const active = inFile.filter((o) => o.id !== d.id && o.status !== "EXCLUDED");
  if (d.destination === "metafield") {
    const twin = active.find((o) => o.destination === "metafield" && slot(o) === slot(d));
    if (twin) return `${d.namespace}.${d.key} is already used by "${twin.sourceKey || twin.sourceColumn}" in this file.`;
    const clash = otherFiles.find((o) => o.destination === "metafield" && slot(o) === slot(d) && o.type !== d.type);
    if (clash) {
      return `${d.namespace}.${d.key} is already approved for "${clash.sourceFile.originalName}" with type ${clash.type}. Use the same type or a different key.`;
    }
    return null;
  }
  if (d.destination === "field" && singleUse(d.targetField)) {
    const label = FIELD_BY_ID.get(d.targetField!)?.label;
    const column = columnTargets.get(d.targetField!);
    if (column) return `${label} is already filled from the column "${column}". Only one source can feed it.`;
    const twin = active.find((o) => o.destination === "field" && o.targetField === d.targetField);
    if (twin) return `${label} is already filled from "${twin.sourceKey || twin.sourceColumn}". Only one source can feed it.`;
  }
  return null;
}

const approvedElsewhere = (projectId: string, fileId: string) =>
  prisma.metafieldDefinition.findMany({
    where: { projectId, status: "APPROVED", NOT: { sourceFileId: fileId } },
    include: { sourceFile: { select: { originalName: true } } },
  });

/** One sync per file at a time: two simultaneous first reads would otherwise both insert the same rows. */
const fileLocks = new Map<string, Promise<unknown>>();
function withFileLock<T>(fileId: string, work: () => Promise<T>): Promise<T> {
  const run = (fileLocks.get(fileId) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  fileLocks.set(fileId, tail);
  void tail.then(() => {
    if (fileLocks.get(fileId) === tail) fileLocks.delete(fileId);
  });
  return run;
}

export async function getMetafields(projectId: string, fileId: string) {
  const { sources, packed, axes, rowCount, columnTargets, created } = await withFileLock(fileId, async () => {
    const collected = await collectSources(projectId, fileId);
    return { ...collected, created: await syncDefinitions(projectId, fileId, collected.sources, collected.columnTargets) };
  });
  if (created > 0) {
    await prisma.project.updateMany({
      where: { id: projectId, currentStep: { in: ["UPLOAD", "MAPPING"] } },
      data: { currentStep: "METAFIELDS" },
    });
  }

  const defs = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId } });
  const others = await approvedElsewhere(projectId, fileId);
  const byId = new Map(defs.map((d) => [sourceId(d.sourceKind, d.sourceColumn, d.sourceKey), d]));

  const definitions = sources.flatMap((s) => {
    const d = byId.get(sourceId(s.kind, s.column, s.key));
    if (!d) return [];
    const excluded = d.status === "EXCLUDED";
    const destination = d.destination as Destination;
    const config = parseConfig(d.config);
    const shared = destination === "metafield" ? others.find((o) => o.destination === "metafield" && slot(o) === slot(d) && o.type === d.type) : undefined;
    return [{
      id: d.id,
      source: { kind: s.kind, column: s.column, key: s.key, label: s.label },
      stats: {
        type: s.stats.type, nonEmpty: s.stats.nonEmpty, fillRate: s.stats.fillRate, distinct: s.stats.distinct,
        distinctExact: s.stats.distinctExact, unique: s.stats.unique, samples: s.stats.samples,
        maxLength: s.stats.maxLength, pipeShare: s.stats.pipeShare,
      },
      destination,
      targetField: d.targetField,
      targetLabel: d.targetField ? FIELD_BY_ID.get(d.targetField)?.label ?? d.targetField : null,
      config,
      ownerType: d.ownerType as OwnerType,
      namespace: d.namespace,
      key: d.key,
      name: d.name,
      description: d.description,
      type: d.type,
      status: d.status as "SUGGESTED" | "APPROVED" | "EXCLUDED",
      confidence: d.confidence as Confidence,
      reason: d.reason,
      isVariantAxis: s.isVariantAxis,
      typeWarning: excluded ? null : destination === "metafield" ? typeWarning(s.stats, d.type) : destinationWarning(s.stats, destination, d.targetField, config),
      conflict: excluded ? null : conflictFor(d, defs, others, columnTargets),
      sharedWith: excluded || !shared ? null : shared.sourceFile.originalName,
    }];
  });

  const active = definitions.filter((d) => d.status !== "EXCLUDED");
  const count = (f: (d: (typeof definitions)[number]) => boolean) => definitions.filter(f).length;
  const issues: { level: "error" | "warning" | "info"; code: string; message: string }[] = [];

  if (definitions.length === 0) {
    issues.push({
      level: "info", code: "NO_CANDIDATES",
      message: 'Nothing to decide yet. In field mapping, set a column to "Keep as a metafield", or map a packed attribute column.',
    });
  }
  const conflicts = active.filter((d) => d.conflict);
  if (conflicts.length > 0) {
    issues.push({ level: "error", code: "CONFLICT", message: `${conflicts.length} row(s) clash with another source for the same place: ${conflicts.slice(0, 5).map((d) => d.source.label).join(", ")}.` });
  }
  const badFit = definitions.filter((d) => d.status === "APPROVED" && d.typeWarning);
  if (badFit.length > 0) {
    issues.push({ level: "warning", code: "TYPE_MISMATCH", message: `${badFit.length} approved row(s) have values that may not fit their destination: ${badFit.slice(0, 5).map((d) => d.source.label).join(", ")}${badFit.length > 5 ? "…" : ""}.` });
  }
  const axisAsMetafield = definitions.filter((d) => d.status === "APPROVED" && d.isVariantAxis && d.destination !== "option");
  if (axisAsMetafield.length > 0) {
    issues.push({ level: "info", code: "AXIS_NOT_OPTION", message: `${axisAsMetafield.map((d) => d.source.label).join(", ")}: the source uses these to build variants, but they are not set as variant options here.` });
  }
  const options = active.filter((d) => d.destination === "option");
  if (options.length > 3) {
    issues.push({ level: "error", code: "TOO_MANY_OPTIONS", message: `${options.length} attributes are set as variant options. Shopify allows at most 3 options per product.` });
  }
  for (const p of packed) {
    if (p.truncated) issues.push({ level: "warning", code: "TOO_MANY_KEYS", message: `"${p.column}" has more than 1,000 different keys; only the first 1,000 were analysed.` });
  }
  const pending = count((d) => d.status === "SUGGESTED");
  if (pending > 0) {
    issues.push({ level: "info", code: "UNREVIEWED", message: `${pending} recommendation(s) are waiting for your decision. Only approved rows go into the import package.` });
  }

  const dest = (x: Destination) => active.filter((d) => d.destination === x).length;
  return {
    fileId,
    rowCount,
    packed,
    variantAxes: axes,
    definitions,
    summary: {
      total: definitions.length,
      approved: count((d) => d.status === "APPROVED"),
      suggested: pending,
      excluded: count((d) => d.status === "EXCLUDED"),
      conflicts: conflicts.length,
      byDestination: { metafield: dest("metafield"), tag: dest("tag"), field: dest("field"), option: dest("option") },
    },
    issues,
  };
}

async function findDefinition(projectId: string, fileId: string, defId: string) {
  const def = await prisma.metafieldDefinition.findFirst({ where: { id: defId, sourceFileId: fileId, projectId } });
  if (!def) throw new HttpError(404, "Definition not found");
  return def;
}

/** Makes target and config consistent with the destination; throws 400 when something required is missing. */
function normalizeDestination(destination: Destination, targetField: string | null, config: Config | null, label: string) {
  switch (destination) {
    case "field":
      if (!targetField || !ATTRIBUTE_FIELD_IDS.has(targetField)) throw new HttpError(400, "Choose a Shopify field for this attribute");
      return { targetField, config: null };
    case "tag": {
      const tagMode = config?.tagMode === "value" ? "value" : "flag";
      if (tagMode === "flag") {
        const tag = (config?.tag ?? humanize(label)).trim();
        if (!tag) throw new HttpError(400, "Enter the tag text");
        if (tag.length > 255 || tag.includes(",")) throw new HttpError(400, "A tag can be at most 255 characters and cannot contain a comma");
        return { targetField: null, config: { tagMode, tag } };
      }
      const prefix = (config?.prefix ?? "").trim();
      if (prefix.length > 100 || prefix.includes(",")) throw new HttpError(400, "The tag prefix can be at most 100 characters and cannot contain a comma");
      return { targetField: null, config: prefix ? { tagMode, prefix } : { tagMode } };
    }
    case "option": {
      const optionName = (config?.optionName ?? humanize(label)).trim();
      if (!optionName || optionName.length > 255) throw new HttpError(400, "Enter an option name (up to 255 characters)");
      return { targetField: null, config: { optionName } };
    }
    default:
      return { targetField: null, config: null };
  }
}

/** Saves the user's edits. Changing a row approves it unless a status is given. */
export async function updateDefinition(projectId: string, fileId: string, defId: string, input: UpdateDefinitionInput) {
  await getMetafields(projectId, fileId); // validates the file and syncs
  const def = await findDefinition(projectId, fileId, defId);
  const { status, destination: inDestination, targetField: inTarget, config: inConfig, ...fields } = input;

  const destination = (inDestination ?? def.destination) as Destination;
  const touchesDestination = inDestination !== undefined || inTarget !== undefined || inConfig !== undefined;
  const norm = touchesDestination
    ? normalizeDestination(
        destination,
        inTarget !== undefined ? inTarget : def.targetField,
        inConfig !== undefined ? inConfig : inDestination !== undefined && inDestination !== def.destination ? null : parseConfig(def.config),
        def.sourceKey || def.sourceColumn,
      )
    : { targetField: def.targetField, config: parseConfig(def.config) };
  const configJson = norm.config ? JSON.stringify(norm.config) : null;

  const edited =
    (Object.keys(fields) as (keyof typeof fields)[]).some((k) => fields[k] !== def[k]) ||
    destination !== def.destination || norm.targetField !== def.targetField || configJson !== (def.config ?? null);
  const next = { ...def, ...fields, destination, targetField: norm.targetField, config: configJson, status: status ?? (edited ? "APPROVED" : def.status) };

  if (next.status !== "EXCLUDED") {
    const inFile = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId } });
    const { columnTargets } = await collectSources(projectId, fileId);
    const problem = conflictFor(next, inFile, await approvedElsewhere(projectId, fileId), columnTargets);
    // a clash only blocks approving or changing the row; leaving a suggestion as it is stays possible
    if (problem && (next.status === "APPROVED" || edited)) throw new HttpError(409, problem);
  }

  const what =
    destination === "metafield" ? TYPE_BY_ID.get(next.type)?.label ?? next.type
    : destination === "tag" ? "product tag"
    : destination === "option" ? "variant option"
    : FIELD_BY_ID.get(norm.targetField ?? "")?.label ?? "Shopify field";
  await prisma.metafieldDefinition.update({
    where: { id: def.id },
    data: {
      ...fields,
      destination, targetField: norm.targetField, config: configJson,
      status: next.status,
      ...(edited ? { confidence: "high", reason: `Set by you (${what}).` } : {}),
    },
  });
  return getMetafields(projectId, fileId);
}

/** Approve / exclude / restore many at once. Clashing rows are skipped, never approved. */
export async function bulkUpdate(projectId: string, fileId: string, input: BulkInput) {
  await getMetafields(projectId, fileId);
  const inFile = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId } });
  const wanted = new Set(input.ids);
  const targets = inFile.filter((d) => wanted.has(d.id));
  const skipped: { id: string; reason: string }[] = [];
  let ids = targets.map((d) => d.id);

  if (input.action === "approve") {
    const others = await approvedElsewhere(projectId, fileId);
    const { columnTargets } = await collectSources(projectId, fileId);
    ids = [];
    for (const d of targets) {
      const problem = conflictFor(d, inFile, others, columnTargets);
      if (problem) skipped.push({ id: d.id, reason: problem });
      else ids.push(d.id);
    }
  }
  const status = input.action === "approve" ? "APPROVED" : input.action === "exclude" ? "EXCLUDED" : "SUGGESTED";
  if (ids.length > 0) await prisma.metafieldDefinition.updateMany({ where: { id: { in: ids } }, data: { status } });
  return { changed: ids.length, skipped, metafields: await getMetafields(projectId, fileId) };
}

/** Discards every decision for this file and recommends again from scratch. */
export async function resetMetafields(projectId: string, fileId: string) {
  await getAnalysis(projectId, fileId); // validates the file
  await prisma.metafieldDefinition.deleteMany({ where: { sourceFileId: fileId, projectId } });
  return getMetafields(projectId, fileId);
}
