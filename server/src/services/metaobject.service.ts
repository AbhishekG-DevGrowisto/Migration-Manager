import fs from "node:fs/promises";
import path from "node:path";
import { processedDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import type { MetafieldDefinition, MetaobjectDefinition } from "../generated/prisma/client.js";
import { readNdjson } from "../mapping/analyze.js";
import type { Confidence } from "../mapping/suggest.js";
import { uniqueKey } from "../metafields/recommend.js";
import { detectCandidates, type Candidate, type FieldSpec, type MoSource } from "../metaobjects/detect.js";
import { EXTRACTION_VERSION, extractEntries, signatureOf, type CandidateData, type Entry, type Extraction } from "../metaobjects/extract.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { UpdateMetaobjectInput } from "../schemas/metaobject.schema.js";
import { getAnalysis } from "./analysis.service.js";
import { collectSources, getMetafields } from "./metafield.service.js";

const CACHE_FILE = "metaobjects.json";
/** a group is only real when its members agree on (almost) every row */
const MIN_GROUP_CONSISTENCY = 0.95;
const SAMPLE_ENTRIES = 5;

const sourceId = (kind: string, column: string, key: string) => `${kind}\u0000${column}\u0000${key}`;
const text = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const parseFields = (raw: string): FieldSpec[] => {
  try {
    return JSON.parse(raw) as FieldSpec[];
  } catch {
    return [];
  }
};

/** Sources the user kept as metafields: the only ones a metaobject may be built from. */
async function eligibleSources(projectId: string, fileId: string) {
  await getMetafields(projectId, fileId); // validates the file and syncs mappings + definitions
  const { sources, rowCount } = await collectSources(projectId, fileId);
  const defs = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId } });
  const byId = new Map(defs.map((d) => [sourceId(d.sourceKind, d.sourceColumn, d.sourceKey), d]));

  const eligible: MoSource[] = [];
  const metafieldOf = new Map<string, MetafieldDefinition>();
  for (const s of sources) {
    const d = byId.get(sourceId(s.kind, s.column, s.key));
    if (!d || d.destination !== "metafield" || d.status === "EXCLUDED" || metafieldOf.has(s.label)) continue;
    eligible.push({ label: s.label, kind: s.kind, column: s.column, key: s.key, stats: s.stats });
    metafieldOf.set(s.label, d);
  }
  return { eligible, metafieldOf, rowCount };
}

const inFlight = new Map<string, Promise<Extraction>>();

async function getExtraction(projectId: string, fileId: string, rowCount: number, sources: MoSource[], candidates: Candidate[]): Promise<Extraction> {
  const dir = processedDir(projectId, fileId);
  const cachePath = path.join(dir, CACHE_FILE);
  const signature = signatureOf(candidates);
  try {
    const c = JSON.parse(await fs.readFile(cachePath, "utf8")) as Extraction;
    if (c.version === EXTRACTION_VERSION && c.signature === signature && c.rowCount === rowCount) return c;
  } catch {
    /* no usable cache */
  }
  const jobKey = `${fileId}\u0000${signature}`;
  const running = inFlight.get(jobKey);
  if (running) return running;
  const job = (async () => {
    const result = await extractEntries(readNdjson(path.join(dir, "rows.ndjson")), sources, candidates);
    const tmp = `${cachePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(result));
    await fs.rename(tmp, cachePath);
    return result;
  })().finally(() => inFlight.delete(jobKey));
  inFlight.set(jobKey, job);
  return job;
}

/** Detects, confirms against the rows, and returns what survives together with its data. */
async function detect(projectId: string, fileId: string) {
  const { eligible, metafieldOf, rowCount } = await eligibleSources(projectId, fileId);
  const all = detectCandidates(eligible);
  const extraction = all.length > 0 ? await getExtraction(projectId, fileId, rowCount, eligible, all) : null;
  const data = (c: Candidate) => extraction?.candidates[c.detectionKey];

  const groups = all.filter((c) => c.kind === "group" && (data(c)?.consistency ?? 0) >= MIN_GROUP_CONSISTENCY && (data(c)?.entryCount ?? 0) >= 2);
  const inGroup = new Set(groups.flatMap((g) => g.sources));
  const candidates = all.filter((c) => {
    const d = data(c);
    if (!d || d.entryCount === 0) return false;
    if (c.kind === "group") return groups.includes(c);
    if (c.kind === "values") return !inGroup.has(c.keySource); // the group already covers it
    return (d.jsonFields?.length ?? 0) > 0;
  });
  return { candidates, extraction, metafieldOf, rowCount };
}

async function syncDefinitions(projectId: string, fileId: string, candidates: Candidate[], extraction: Extraction | null) {
  const existing = await prisma.metaobjectDefinition.findMany({ where: { sourceFileId: fileId } });
  const wanted = new Set(candidates.map((c) => c.detectionKey));
  const stale = existing.filter((d) => !wanted.has(d.detectionKey));
  const have = new Set(existing.map((d) => d.detectionKey));
  const missing = candidates.filter((c) => !have.has(c.detectionKey));

  if (stale.length > 0) await prisma.metaobjectDefinition.deleteMany({ where: { id: { in: stale.map((d) => d.id) } } });
  if (missing.length === 0) return 0;

  const usedTypes = new Set(existing.filter((d) => wanted.has(d.detectionKey)).map((d) => d.type));
  const rows = missing.map((c) => {
    const d = extraction!.candidates[c.detectionKey];
    const fields = c.kind === "json" ? d.jsonFields! : c.fields;
    const displayField = c.kind === "json" ? fields.find((f) => f.from === d.displayFrom)?.key ?? fields[0].key : c.displayField;
    const base = c.type.length >= 3 ? c.type : `${c.type}_type`;
    const type = uniqueKey(base, usedTypes);
    usedTypes.add(type);
    return {
      projectId, sourceFileId: fileId, detectionKey: c.detectionKey, kind: c.kind, type, name: c.name, displayField,
      fields: JSON.stringify(fields), sources: JSON.stringify(c.sources), keySource: c.keySource, list: c.list,
      status: "SUGGESTED", confidence: c.confidence, reason: c.reason,
    };
  });
  await prisma.metaobjectDefinition.createMany({ data: rows });
  return rows.length;
}

/** An entry as the user sees it: values keyed by the definition's current field keys. */
function presentEntry(e: Entry, fields: FieldSpec[], displayField: string) {
  const values: Record<string, unknown> = {};
  for (const f of fields) values[f.key] = f.from === null ? null : e.values[f.from] ?? null;
  const display = text(values[displayField]) || e.display;
  return { handle: e.handle, display, values, referencedBy: e.count };
}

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

export async function getMetaobjects(projectId: string, fileId: string) {
  const { extraction, metafieldOf, rowCount, created } = await withFileLock(fileId, async () => {
    const found = await detect(projectId, fileId);
    return { ...found, created: await syncDefinitions(projectId, fileId, found.candidates, found.extraction) };
  });
  if (created > 0) {
    await prisma.project.updateMany({
      where: { id: projectId, currentStep: { in: ["UPLOAD", "MAPPING", "METAFIELDS"] } },
      data: { currentStep: "METAOBJECTS" },
    });
  }

  const defs = await prisma.metaobjectDefinition.findMany({ where: { sourceFileId: fileId }, orderBy: { createdAt: "asc" } });
  const order: Record<string, number> = { group: 0, json: 1, values: 2 };
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  defs.sort((a, b) => rank[a.confidence] - rank[b.confidence] || order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));

  const definitions = defs.map((d) => {
    const fields = parseFields(d.fields);
    const sources = JSON.parse(d.sources) as string[];
    const data: CandidateData | undefined = extraction?.candidates[d.detectionKey];
    const keyMf = metafieldOf.get(d.keySource);
    const twin = d.status === "EXCLUDED" ? undefined : defs.find((o) => o.id !== d.id && o.status !== "EXCLUDED" && o.type === d.type);
    return {
      id: d.id,
      kind: d.kind as Candidate["kind"],
      type: d.type,
      name: d.name,
      displayField: d.displayField,
      fields,
      list: d.list,
      status: d.status as "SUGGESTED" | "APPROVED" | "EXCLUDED",
      confidence: d.confidence as Confidence,
      reason: d.reason,
      entryCount: data?.entryCount ?? 0,
      referencingRows: data?.referencingRows ?? 0,
      consistency: data?.consistency ?? null,
      truncated: data?.truncated ?? false,
      sampleEntries: (data?.entries ?? []).slice(0, SAMPLE_ENTRIES).map((e) => presentEntry(e, fields, d.displayField)),
      // how products are linked to the entries
      reference: keyMf
        ? {
            source: d.keySource,
            metafield: `${keyMf.namespace}.${keyMf.key}`,
            ownerType: keyMf.ownerType,
            referenceType: d.list ? "list.metaobject_reference" : "metaobject_reference",
            rows: data?.referencingRows ?? 0,
          }
        : null,
      // group members whose plain metafield is replaced by a field of this metaobject
      absorbedSources: sources.filter((s) => s !== d.keySource),
      conflict: twin ? `The type "${d.type}" is also used by "${twin.name}". Each metaobject needs its own type.` : null,
    };
  });

  const active = definitions.filter((d) => d.status !== "EXCLUDED");
  const issues: { level: "error" | "warning" | "info"; code: string; message: string }[] = [];
  if (definitions.length === 0) {
    issues.push({
      level: "info", code: "NO_CANDIDATES",
      message: "No metaobject structures found. They are looked for among the attributes and columns you keep as metafields (reused value lists, JSON records, attribute groups).",
    });
  }
  const conflicts = active.filter((d) => d.conflict);
  if (conflicts.length > 0) issues.push({ level: "error", code: "CONFLICT", message: `${conflicts.length} metaobject(s) share a type with another one.` });
  for (const d of active) {
    if (d.truncated) issues.push({ level: "warning", code: "TOO_MANY_ENTRIES", message: `"${d.name}" has more than 5,000 different entries; only the first 5,000 were collected.` });
  }
  const pending = definitions.filter((d) => d.status === "SUGGESTED").length;
  if (pending > 0) {
    issues.push({ level: "info", code: "UNREVIEWED", message: `${pending} suggestion(s) are waiting for your decision. Without approval the values stay plain metafields.` });
  }

  return {
    fileId,
    rowCount,
    definitions,
    summary: {
      total: definitions.length,
      approved: definitions.filter((d) => d.status === "APPROVED").length,
      suggested: pending,
      excluded: definitions.filter((d) => d.status === "EXCLUDED").length,
      entries: active.filter((d) => d.status === "APPROVED").reduce((n, d) => n + d.entryCount, 0),
    },
    issues,
  };
}

/**
 * Everything the package builder needs: all definitions of the file with their decision,
 * plus the entries extracted from the rows. Keeps the definitions in sync like a normal read.
 */
export async function metaobjectsForBuild(projectId: string, fileId: string) {
  const { extraction, metafieldOf } = await withFileLock(fileId, async () => {
    const found = await detect(projectId, fileId);
    await syncDefinitions(projectId, fileId, found.candidates, found.extraction);
    return found;
  });
  const defs = await prisma.metaobjectDefinition.findMany({ where: { sourceFileId: fileId }, orderBy: { createdAt: "asc" } });
  return {
    items: defs.map((d) => ({
      def: d,
      fields: parseFields(d.fields),
      sources: JSON.parse(d.sources) as string[],
      entries: extraction?.candidates[d.detectionKey]?.entries ?? [],
      entryCount: extraction?.candidates[d.detectionKey]?.entryCount ?? 0,
      keyMetafield: metafieldOf.get(d.keySource) ?? null,
    })),
  };
}

async function findDefinition(projectId: string, fileId: string, moId: string): Promise<MetaobjectDefinition> {
  const def = await prisma.metaobjectDefinition.findFirst({ where: { id: moId, sourceFileId: fileId, projectId } });
  if (!def) throw new HttpError(404, "Metaobject definition not found");
  return def;
}

/** Saves edits made in the definition builder. Changing a definition approves it unless a status is given. */
export async function updateMetaobject(projectId: string, fileId: string, moId: string, input: UpdateMetaobjectInput) {
  await getMetaobjects(projectId, fileId);
  const def = await findDefinition(projectId, fileId, moId);
  const current = parseFields(def.fields);
  const { status, fields: inFields, ...rest } = input;

  let fields = current;
  if (inFields) {
    const keys = inFields.map((f) => f.key);
    if (new Set(keys).size !== keys.length) throw new HttpError(400, "Field keys must be unique");
    const known = new Set(current.map((f) => f.from).filter((f): f is string => f !== null));
    const used = new Set<string>();
    for (const f of inFields) {
      if (f.from === null) continue;
      if (!known.has(f.from)) throw new HttpError(400, `"${f.from}" is not a value this metaobject can be filled from`);
      if (used.has(f.from)) throw new HttpError(400, `"${f.from}" is used by two fields`);
      used.add(f.from);
    }
    fields = inFields;
  }
  const displayField = rest.displayField ?? def.displayField;
  const display = fields.find((f) => f.key === displayField);
  if (!display) throw new HttpError(400, "The display field must be one of the fields");
  if (display.from === null) throw new HttpError(400, "The display field must be filled from the data, not an empty field you added");
  const keyFrom = def.kind === "values" ? "value" : def.kind === "group" ? def.keySource : null;
  if (keyFrom && !fields.some((f) => f.from === keyFrom)) throw new HttpError(400, "The field that identifies an entry cannot be removed");

  const next = { ...def, ...rest, displayField, fields: JSON.stringify(fields) };
  const edited = next.type !== def.type || next.name !== def.name || next.displayField !== def.displayField || next.fields !== def.fields;
  const nextStatus = status ?? (edited ? "APPROVED" : def.status);

  if (nextStatus !== "EXCLUDED") {
    const twin = await prisma.metaobjectDefinition.findFirst({
      where: { sourceFileId: fileId, type: next.type, NOT: [{ id: def.id }, { status: "EXCLUDED" }] },
    });
    if (twin && (nextStatus === "APPROVED" || edited)) {
      throw new HttpError(409, `The type "${next.type}" is already used by "${twin.name}". Each metaobject needs its own type.`);
    }
  }

  await prisma.metaobjectDefinition.update({
    where: { id: def.id },
    data: {
      type: next.type, name: next.name, displayField, fields: next.fields, status: nextStatus,
      ...(edited ? { confidence: "high", reason: "Set by you." } : {}),
    },
  });
  return getMetaobjects(projectId, fileId);
}

/** The entries of one metaobject, paged. Derived from the rows; nothing is stored per entry. */
export async function listEntries(projectId: string, fileId: string, moId: string, offset: number, limit: number) {
  const { extraction } = await detect(projectId, fileId); // validates the file; one detection per request
  const def = await findDefinition(projectId, fileId, moId);
  const data = extraction?.candidates[def.detectionKey];
  const fields = parseFields(def.fields);
  const entries = (data?.entries ?? []).slice(offset, offset + limit).map((e) => presentEntry(e, fields, def.displayField));
  return { fields, entries, offset, limit, total: data?.entryCount ?? 0, available: data?.entries.length ?? 0 };
}

/** Discards every decision for this file and detects again. */
export async function resetMetaobjects(projectId: string, fileId: string) {
  await getAnalysis(projectId, fileId); // validates the file
  await prisma.metaobjectDefinition.deleteMany({ where: { sourceFileId: fileId, projectId } });
  return getMetaobjects(projectId, fileId);
}
