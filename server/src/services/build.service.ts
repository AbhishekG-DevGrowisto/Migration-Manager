import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { processedDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import type { MetafieldDefinition, SourceFile } from "../generated/prisma/client.js";
import { readNdjson } from "../mapping/analyze.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { MetaobjectSpec } from "../package-generator/outputs.js";
import { MAX_SKIPPED_LISTED, skipInvalidProducts } from "../package-generator/skip.js";
import { buildDrafts, type BuildConfig, type BuildStats, type DefCfg, type MetaobjectCfg, type ProductDraft } from "../package-generator/transform.js";
import { getAnalysis } from "./analysis.service.js";
import { getMapping } from "./mapping.service.js";
import { getMetafields } from "./metafield.service.js";
import { metaobjectsForBuild } from "./metaobject.service.js";

/** Bump when the transformation changes so cached drafts are rebuilt. */
export const BUILD_VERSION = 9;
const DRAFTS_FILE = "drafts.ndjson";
const META_FILE = "drafts.meta.json";

type Config = Record<string, string>;
const parseConfig = (raw: string | null): Config | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Config;
  } catch {
    return null;
  }
};

export interface BuildContext {
  file: SourceFile;
  cfg: BuildConfig;
  signature: string;
  metaobjectSpecs: MetaobjectSpec[];
  /** what the user still has to decide, for validation */
  setup: {
    unapprovedMappings: string[];
    unassignedWithData: string[];
    hasTitleMapping: boolean;
    approvedDefs: MetafieldDefinition[];
    suggestedDefs: number;
    suggestedMetaobjects: number;
    metaobjects: {
      type: string;
      name: string;
      kind: string;
      keySource: string;
      keyMetafieldApproved: boolean;
      displays: string[];
    }[];
  };
}

/** Reads every decision for the file and turns it into the configuration the builder runs on. */
export async function loadBuildContext(projectId: string, fileId: string): Promise<BuildContext> {
  const analysis = await getAnalysis(projectId, fileId); // validates the file
  await getMapping(projectId, fileId); // syncs mappings
  await getMetafields(projectId, fileId); // syncs definitions
  const mo = await metaobjectsForBuild(projectId, fileId);

  const file = await prisma.sourceFile.findFirstOrThrow({ where: { id: fileId, projectId } });
  const maps = await prisma.fieldMapping.findMany({ where: { sourceFileId: fileId }, orderBy: { sourceColumn: "asc" } });
  const defs = await prisma.metafieldDefinition.findMany({ where: { sourceFileId: fileId }, orderBy: { createdAt: "asc" } });
  const stats = new Map(analysis.columns.map((c) => [c.name, c]));
  const order = new Map(analysis.columns.map((c, i) => [c.name, i]));
  maps.sort((a, b) => (order.get(a.sourceColumn) ?? 0) - (order.get(b.sourceColumn) ?? 0));

  const mappings = maps
    .filter((m) => m.targetType === "shopify" && m.targetField)
    .map((m) => ({ column: m.sourceColumn, field: m.targetField!, config: parseConfig(m.config) }));

  const approved = defs.filter((d) => d.status === "APPROVED");
  const label = (d: MetafieldDefinition) => d.sourceKey || d.sourceColumn;
  const defCfgs: DefCfg[] = approved.map((d) => ({
    kind: d.sourceKind as "column" | "attribute",
    column: d.sourceColumn,
    key: d.sourceKey,
    label: label(d),
    destination: d.destination as DefCfg["destination"],
    targetField: d.targetField,
    config: parseConfig(d.config),
    ownerType: d.ownerType as "PRODUCT" | "VARIANT",
    namespace: d.namespace,
    mfKey: d.key,
    type: d.type,
  }));

  const approvedMo = mo.items.filter((i) => i.def.status === "APPROVED");
  const metaobjects: MetaobjectCfg[] = approvedMo.map((i) => ({
    type: i.def.type,
    kind: i.def.kind as MetaobjectCfg["kind"],
    list: i.def.list,
    keySource: i.def.keySource,
    absorbed: i.sources.filter((s) => s !== i.def.keySource),
    entries: i.entries.map((e) => ({ handle: e.handle, display: e.display, values: e.values })),
  }));

  const cfg: BuildConfig = { mappings, defs: defCfgs, metaobjects, imageBaseUrl: file.imageBaseUrl, now: Date.now() };
  const metaobjectSpecs: MetaobjectSpec[] = approvedMo.map((i, n) => ({
    cfg: metaobjects[n], name: i.def.name, displayField: i.def.displayField, fields: i.fields,
  }));

  const signature = crypto
    .createHash("sha1")
    .update(
      JSON.stringify([
        BUILD_VERSION, file.sha256, file.rowCount, file.selectedSheet, file.imageBaseUrl, file.testMode,
        maps.map((m) => [m.sourceColumn, m.targetType, m.targetField, m.config, m.status]),
        defs.map((d) => [d.id, d.status, d.destination, d.targetField, d.config, d.ownerType, d.namespace, d.key, d.type, d.updatedAt.getTime()]),
        mo.items.map((i) => [i.def.id, i.def.status, i.def.type, i.def.fields, i.def.displayField, i.def.updatedAt.getTime(), i.entryCount]),
      ]),
    )
    .digest("hex");

  return {
    file,
    cfg,
    signature,
    metaobjectSpecs,
    setup: {
      unapprovedMappings: maps.filter((m) => (m.targetType === "shopify" || m.targetType === "metafield") && m.status !== "APPROVED").map((m) => m.sourceColumn),
      unassignedWithData: maps.filter((m) => m.targetType === "unassigned" && (stats.get(m.sourceColumn)?.nonEmpty ?? 0) > 0).map((m) => m.sourceColumn),
      hasTitleMapping: mappings.some((m) => m.field === "product.title"),
      approvedDefs: approved,
      suggestedDefs: defs.filter((d) => d.status === "SUGGESTED").length,
      suggestedMetaobjects: mo.items.filter((i) => i.def.status === "SUGGESTED").length,
      metaobjects: approvedMo.map((i) => ({
        type: i.def.type,
        name: i.def.name,
        kind: i.def.kind,
        keySource: i.def.keySource,
        keyMetafieldApproved: i.keyMetafield?.status === "APPROVED",
        displays: i.def.kind === "json" ? [] : i.entries.map((e) => e.display),
      })),
    },
  };
}

// ---------- cached drafts

interface DraftsMeta {
  version: number;
  signature: string;
  builtAt: string;
  stats: BuildStats;
}

const draftsPath = (projectId: string, fileId: string) => path.join(processedDir(projectId, fileId), DRAFTS_FILE);
const metaPath = (projectId: string, fileId: string) => path.join(processedDir(projectId, fileId), META_FILE);

const inFlight = new Map<string, Promise<DraftsMeta>>();

/** Drafts for the current decisions: reused when nothing changed, rebuilt otherwise. */
export async function ensureDrafts(projectId: string, fileId: string, ctx?: BuildContext): Promise<{ ctx: BuildContext; meta: DraftsMeta }> {
  const context = ctx ?? (await loadBuildContext(projectId, fileId));
  try {
    const meta = JSON.parse(await fs.readFile(metaPath(projectId, fileId), "utf8")) as DraftsMeta;
    if (meta.version === BUILD_VERSION && meta.signature === context.signature && fsSync.existsSync(draftsPath(projectId, fileId))) return { ctx: context, meta };
  } catch {
    /* no usable cache */
  }
  const jobKey = `${fileId}\u0000${context.signature}`;
  const running = inFlight.get(jobKey);
  if (running) return { ctx: context, meta: await running };

  const job = (async () => {
    const dir = processedDir(projectId, fileId);
    const built = await buildDrafts(() => readNdjson(path.join(dir, "rows.ndjson")), context.cfg);
    const stats = built.stats;
    let products = built.products;
    if (context.file.testMode) {
      // skip mode: what Shopify would reject is left out of the package, never replaced with made-up data
      const { kept, skipped, trimmed, variantsDropped } = skipInvalidProducts(products, { imageBaseUrl: context.file.imageBaseUrl });
      products = kept;
      stats.skipped = { total: skipped.length, items: skipped.slice(0, MAX_SKIPPED_LISTED), trimmed: trimmed.slice(0, MAX_SKIPPED_LISTED), variantsDropped };
      stats.products = kept.length;
      stats.variants = kept.reduce((n, p) => n + p.variants.length, 0);
      stats.images = kept.reduce((n, p) => n + p.media.length, 0);
    }
    const tmp = `${draftsPath(projectId, fileId)}.tmp`;
    const fd = fsSync.openSync(tmp, "w");
    try {
      for (let i = 0; i < products.length; i += 500) {
        fsSync.writeSync(fd, products.slice(i, i + 500).map((p) => JSON.stringify(p)).join("\n") + "\n");
      }
    } finally {
      fsSync.closeSync(fd);
    }
    await fs.rename(tmp, draftsPath(projectId, fileId));
    const meta: DraftsMeta = { version: BUILD_VERSION, signature: context.signature, builtAt: new Date().toISOString(), stats };
    await fs.writeFile(metaPath(projectId, fileId), JSON.stringify(meta));
    return meta;
  })().finally(() => inFlight.delete(jobKey));
  inFlight.set(jobKey, job);
  return { ctx: context, meta: await job };
}

export async function* readDrafts(projectId: string, fileId: string): AsyncGenerator<ProductDraft> {
  const rl = readline.createInterface({ input: fsSync.createReadStream(draftsPath(projectId, fileId), { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield JSON.parse(line) as ProductDraft;
}

export async function loadAllDrafts(projectId: string, fileId: string): Promise<ProductDraft[]> {
  const out: ProductDraft[] = [];
  for await (const p of readDrafts(projectId, fileId)) out.push(p);
  return out;
}

export function invalidateDrafts(projectId: string, fileId: string) {
  return Promise.all([fs.rm(draftsPath(projectId, fileId), { force: true }), fs.rm(metaPath(projectId, fileId), { force: true })]);
}

/** One page of the built products, optionally filtered by title, handle, SKU or vendor. */
export async function previewProducts(projectId: string, fileId: string, offset: number, limit: number, q: string) {
  const { meta } = await ensureDrafts(projectId, fileId);
  const needle = q.trim().toLowerCase();
  const items: ProductDraft[] = [];
  let matched = 0;
  for await (const p of readDrafts(projectId, fileId)) {
    if (needle) {
      const hay = [p.title, p.handle, p.vendor, p.productType, ...p.variants.map((v) => v.sku)].join("\u0000").toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    if (matched >= offset && items.length < limit) items.push(p);
    matched++;
    if (!needle && items.length >= limit) {
      matched = meta.stats.products; // no filter: the total is known without reading on
      break;
    }
  }
  return { items, offset, limit, total: needle ? matched : meta.stats.products, stats: meta.stats, builtAt: meta.builtAt };
}

export const IMAGE_BASE_RE = /^https?:\/\/[^\s]+$/i;

export async function setImageBaseUrl(projectId: string, fileId: string, value: string | null) {
  await getAnalysis(projectId, fileId); // validates the file
  if (value !== null && (!IMAGE_BASE_RE.test(value) || value.length > 500)) throw new HttpError(400, "The image base URL must start with http:// or https://");
  await prisma.sourceFile.update({ where: { id: fileId }, data: { imageBaseUrl: value } });
  return { imageBaseUrl: value };
}

export async function getSettings(projectId: string, fileId: string) {
  const file = await prisma.sourceFile.findFirstOrThrow({ where: { id: fileId, projectId } });
  return { imageBaseUrl: file.imageBaseUrl, testMode: file.testMode };
}

/** Skip mode: products Shopify would reject are left out of the package and decision errors no longer block it. */
export async function setTestMode(projectId: string, fileId: string, value: boolean) {
  await getAnalysis(projectId, fileId); // validates the file
  await prisma.sourceFile.update({ where: { id: fileId }, data: { testMode: value } });
  return { testMode: value };
}
