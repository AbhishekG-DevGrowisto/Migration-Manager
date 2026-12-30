import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { processedDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import { KEY_RE, NAMESPACE_RE, RESERVED_NAMESPACE_RE } from "../metafields/types.js";
import { HttpError } from "../middleware/errorHandler.js";
import { findNearDuplicates, RULES, validateProducts, type Emit, type Issue, type IssueLevel, type RuleCode } from "../validation/rules.js";
import type { BuildStats } from "../package-generator/transform.js";
import { ensureDrafts, loadAllDrafts, loadBuildContext, type BuildContext } from "./build.service.js";

const ISSUES_FILE = "validation.ndjson";
/** Counts are always exact; this many examples per rule are kept to look at. */
const MAX_EXAMPLES_PER_RULE = 200;

const issuesPath = (projectId: string, fileId: string) => path.join(processedDir(projectId, fileId), ISSUES_FILE);

export interface RuleSummary {
  code: RuleCode;
  level: IssueLevel;
  title: string;
  count: number;
}

/** Decisions that are missing or unsafe, independent of any single product. */
function setupIssues(ctx: BuildContext, stats: { products: number; skippedStoreView: number; skippedType: { type: string; count: number }[]; salePricesApplied: number; salePricesSkipped: number; autoOptions: string[]; skipped?: BuildStats["skipped"] }, emit: Emit) {
  const { setup } = ctx;
  const list = (items: string[], n = 8) => `${items.slice(0, n).map((c) => `"${c}"`).join(", ")}${items.length > n ? `, and ${items.length - n} more` : ""}`;

  if (stats.products === 0) emit("NO_PRODUCTS", "No products could be built. Check that a Title column is mapped and the file has rows.");
  if (!setup.hasTitleMapping) emit("NO_TITLE_MAPPING", "No column is mapped to Title. Map one in field mapping.");
  if (setup.unapprovedMappings.length > 0) {
    emit("MAPPING_UNAPPROVED", `${setup.unapprovedMappings.length} column mapping(s) are still suggestions: ${list(setup.unapprovedMappings)}. Approve or change them in field mapping.`);
  }
  if (setup.unassignedWithData.length > 0) {
    emit("UNASSIGNED_WITH_DATA", `${setup.unassignedWithData.length} column(s) have data but no destination, so they are not in the package: ${list(setup.unassignedWithData)}.`);
  }

  const seen = new Map<string, string>();
  for (const d of setup.approvedDefs.filter((x) => x.destination === "metafield")) {
    const name = `${d.namespace}.${d.key}`;
    const who = d.sourceKey || d.sourceColumn;
    if (!NAMESPACE_RE.test(d.namespace) || !KEY_RE.test(d.key)) emit("METAFIELD_KEY_INVALID", `Metafield ${name} (from "${who}") is not valid: namespace needs 3-255 and key 2-64 letters, digits, _ or -.`, { field: name });
    if (RESERVED_NAMESPACE_RE.test(d.namespace)) emit("METAFIELD_RESERVED", `Metafield ${name} (from "${who}") uses a namespace Shopify reserves (shopify, app--, protected).`, { field: name });
    const slot = `${d.ownerType}.${name}`;
    const prior = seen.get(slot);
    if (prior) emit("METAFIELD_DUPLICATE_KEY", `${d.ownerType.toLowerCase()} metafield ${name} is used by both "${prior}" and "${who}".`, { field: name });
    else seen.set(slot, who);
  }
  if (setup.suggestedDefs > 0) emit("METAFIELD_UNREVIEWED", `${setup.suggestedDefs} metafield/attribute recommendation(s) are not decided. Only approved ones are in the package.`);
  if (setup.suggestedMetaobjects > 0) emit("METAOBJECT_UNREVIEWED", `${setup.suggestedMetaobjects} metaobject suggestion(s) are not decided. Their values stay plain metafields.`);

  for (const mo of setup.metaobjects) {
    if (!mo.keyMetafieldApproved) {
      emit("METAOBJECT_LINK_UNAPPROVED", `Metaobject "${mo.name}" is approved, but the metafield "${mo.keySource}" that links products to it is not. Approve that metafield in attributes, or exclude the metaobject.`);
    }
    const pairs = findNearDuplicates(mo.displays);
    if (pairs.length > 0) {
      emit("METAOBJECT_NEAR_DUPLICATES", `Metaobject "${mo.name}" has entries that look like the same value: ${pairs.slice(0, 5).map(([a, b]) => `"${a}" / "${b}"`).join(", ")}${pairs.length > 5 ? ` and ${pairs.length - 5} more pair(s)` : ""}. Fix the source data, or accept them as separate entries.`);
    }
  }

  if (stats.skippedStoreView > 0) emit("ROWS_SKIPPED_STORE_VIEW", `${stats.skippedStoreView.toLocaleString("en-US")} row(s) belong to a specific store view; they are overrides of another row and were not turned into products.`);
  for (const t of stats.skippedType) emit("ROWS_SKIPPED_TYPE", `${t.count.toLocaleString("en-US")} "${t.type}" product(s) were skipped: that product type has no direct Shopify equivalent.`);
  if (stats.autoOptions?.length > 0) {
    emit("OPTIONS_FROM_VARIATIONS", `The source lists ${stats.autoOptions.join(" and ")} as the attributes that separate variants, so they became product options. To rename them or choose different values, set the attribute as an option in Attributes.`);
  }
  for (const s of stats.skipped?.items ?? []) {
    emit("PRODUCT_SKIPPED", `"${s.title ?? s.handle}" was left out: ${s.reasons.join("; ")}.`, { handle: s.handle, row: s.row ?? undefined });
  }
  for (const s of stats.skipped?.trimmed ?? []) {
    emit("VARIANTS_SKIPPED", `"${s.title ?? s.handle}": ${s.dropped} variant(s) left out (${s.reasons.join("; ")}).`, { handle: s.handle, row: s.row ?? undefined });
  }
  for (const s of stats.skipped?.imagesLeftOut ?? []) {
    emit("IMAGE_URL_SKIPPED", `"${s.title ?? s.handle}": ${s.dropped} image(s) left out, the source has short paths only. Enter the store address under "Product images" to include them.`, { handle: s.handle, row: s.row ?? undefined });
  }
  if (stats.salePricesApplied + stats.salePricesSkipped > 0) {
    emit("SALE_PRICES", `${stats.salePricesApplied.toLocaleString("en-US")} sale price(s) applied (original price became compare-at); ${stats.salePricesSkipped.toLocaleString("en-US")} skipped because the sale is not running now or is not lower than the price.`);
  }
}

/**
 * A rule that would make Shopify reject data is "error" in the RULES table. The package builder leaves that data out
 * instead of stopping, so it is reported as a warning: visible, but it never blocks the package.
 */
const levelOf = (code: RuleCode): IssueLevel => (RULES[code].level === "error" ? "warning" : RULES[code].level);

export async function runValidation(projectId: string, fileId: string) {
  const { ctx, meta } = await ensureDrafts(projectId, fileId);
  const products = await loadAllDrafts(projectId, fileId);

  const counts = new Map<RuleCode, number>();
  const stored = new Map<RuleCode, number>();
  const tmp = `${issuesPath(projectId, fileId)}.tmp`;
  const fd = fsSync.openSync(tmp, "w");
  const emit: Emit = (code, message, where) => {
    counts.set(code, (counts.get(code) ?? 0) + 1);
    const n = stored.get(code) ?? 0;
    if (n >= MAX_EXAMPLES_PER_RULE) return;
    stored.set(code, n + 1);
    const issue: Issue = { code, level: levelOf(code), message, ...where };
    fsSync.writeSync(fd, `${JSON.stringify(issue)}\n`);
  };

  let totals: { products: number; variants: number };
  try {
    setupIssues(ctx, meta.stats, emit);
    totals = validateProducts(products, emit, { imageBaseUrl: ctx.file.imageBaseUrl });
  } finally {
    fsSync.closeSync(fd);
  }
  await fs.rename(tmp, issuesPath(projectId, fileId));

  const summary: RuleSummary[] = [...counts].map(([code, count]) => ({
    code, level: levelOf(code), count,
    title: RULES[code].level === "error" ? `${RULES[code].title} (left out of the package)` : RULES[code].title,
  }));
  const sum = (level: IssueLevel) => summary.filter((s) => s.level === level).reduce((n, s) => n + s.count, 0);
  await prisma.validationRun.deleteMany({ where: { sourceFileId: fileId } });
  await prisma.validationRun.create({
    data: {
      projectId, sourceFileId: fileId, signature: ctx.signature,
      errors: sum("error"), warnings: sum("warning"), infos: sum("info"),
      productCount: totals.products, variantCount: totals.variants, summary: JSON.stringify(summary),
    },
  });
  const errors = sum("error");
  await prisma.project.updateMany({
    where: { id: projectId, currentStep: { in: ["UPLOAD", "ANALYSIS", "MAPPING", "METAFIELDS", "METAOBJECTS"] } },
    data: { currentStep: "VALIDATION" },
  });
  await prisma.project.updateMany({ where: { id: projectId, status: "READY" }, data: { status: "IN_PROGRESS" } });
  if (errors === 0) await prisma.project.updateMany({ where: { id: projectId, status: { in: ["DRAFT", "IN_PROGRESS"] } }, data: { status: "READY" } });
  return getValidation(projectId, fileId);
}

const RANK: Record<IssueLevel, number> = { error: 0, warning: 1, info: 2 };

export async function getValidation(projectId: string, fileId: string) {
  const ctx = await loadBuildContext(projectId, fileId);
  const run = await prisma.validationRun.findFirst({ where: { sourceFileId: fileId }, orderBy: { createdAt: "desc" } });
  const settings = { imageBaseUrl: ctx.file.imageBaseUrl };
  if (!run) return { fileId, settings, run: null };
  const summary = (JSON.parse(run.summary) as RuleSummary[]).sort((a, b) => RANK[a.level] - RANK[b.level] || b.count - a.count);
  return {
    fileId,
    settings,
    run: {
      id: run.id,
      createdAt: run.createdAt,
      errors: run.errors, warnings: run.warnings, infos: run.infos,
      products: run.productCount, variants: run.variantCount,
      // the data or the decisions changed after this run, so it no longer describes the package
      stale: run.signature !== ctx.signature,
      rules: summary,
    },
  };
}

/** Stored examples of the latest run, optionally narrowed to one rule or level. */
export async function listIssues(projectId: string, fileId: string, filter: { code?: string; level?: string }, offset: number, limit: number) {
  const run = await prisma.validationRun.findFirst({ where: { sourceFileId: fileId, projectId } });
  if (!run) throw new HttpError(404, "This file has not been validated yet");
  const items: Issue[] = [];
  let matched = 0;
  const file = issuesPath(projectId, fileId);
  if (fsSync.existsSync(file)) {
    const rl = readline.createInterface({ input: fsSync.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      const issue = JSON.parse(line) as Issue;
      if ((filter.code && issue.code !== filter.code) || (filter.level && issue.level !== filter.level)) continue;
      if (matched >= offset && items.length < limit) items.push(issue);
      matched++;
    }
  }
  return { items, offset, limit, total: matched };
}

export function invalidateValidation(projectId: string, fileId: string) {
  return fs.rm(issuesPath(projectId, fileId), { force: true });
}
