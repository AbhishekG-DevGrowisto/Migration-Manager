import type { Analysis, ColumnStats } from "./analyze.js";
import { FIELD_BY_ID } from "./shopifyFields.js";
import type { Platform } from "./suggest.js";

/** A column's current destination (suggested or chosen). */
export interface MappingState {
  column: string;
  targetType: "shopify" | "metafield" | "ignore" | "unassigned";
  targetField: string | null;
  status: "SUGGESTED" | "APPROVED";
}

export interface DatasetProfile {
  platform: Platform;
  platformEvidence: string[];
  rowCount: number;
  columnCount: number;
  /** column that identifies a product (handle, else SKU) and how often it repeats */
  keyColumn: { column: string; field: string; repeatRate: number } | null;
  productTypes: { value: string; count: number }[] | null;
  hasVariantStructure: boolean;
  signals: string[];
}

export interface MappingIssue {
  level: "error" | "warning" | "info";
  code: string;
  message: string;
  columns?: string[];
}

const mappedTo = (maps: MappingState[], field: string) => maps.filter((m) => m.targetType === "shopify" && m.targetField === field);

export function buildProfile(
  analysis: Analysis,
  maps: MappingState[],
  platform: Platform,
  platformEvidence: string[],
): DatasetProfile {
  const stats = new Map(analysis.columns.map((c) => [c.name, c]));
  const signals: string[] = [];

  const keyMap = mappedTo(maps, "product.handle")[0] ?? mappedTo(maps, "variant.sku")[0];
  let keyColumn: DatasetProfile["keyColumn"] = null;
  if (keyMap?.targetField) {
    const s = stats.get(keyMap.column);
    if (s && s.nonEmpty > 0) {
      keyColumn = { column: keyMap.column, field: keyMap.targetField, repeatRate: Math.max(0, 1 - s.distinct / s.nonEmpty) };
    }
  }
  if (keyColumn && keyColumn.repeatRate > 0.02) {
    signals.push(`"${keyColumn.column}" repeats on ${(keyColumn.repeatRate * 100).toFixed(0)}% of rows: several rows describe the same product (variants or store views).`);
  }

  const typeMap = mappedTo(maps, "structure.productType")[0];
  const typeStats = typeMap ? stats.get(typeMap.column) : undefined;
  const productTypes = typeStats?.topValues ?? null;
  if (productTypes && productTypes.length > 1) {
    signals.push(`Source product types: ${productTypes.map((t) => `${t.value} (${t.count})`).join(", ")}.`);
  }
  const parentLike = productTypes?.some((t) => /configurable|variable|grouped|bundle/i.test(t.value)) ?? false;

  const variationsMap = mappedTo(maps, "structure.variations")[0];
  const variationsStats = variationsMap ? stats.get(variationsMap.column) : undefined;
  const hasVariationData = (variationsStats?.nonEmpty ?? 0) > 0;
  if (hasVariationData) {
    signals.push(`"${variationsMap!.column}" has data on ${variationsStats!.nonEmpty.toLocaleString()} rows: parent products list their variants in a packed column.`);
  }

  const optionCols = maps.filter((m) => m.targetType === "shopify" && m.targetField?.startsWith("option."));
  if (optionCols.length > 0) signals.push(`${optionCols.length} option column(s) mapped.`);

  const storeView = mappedTo(maps, "structure.storeView")[0];
  const storeViewStats = storeView ? stats.get(storeView.column) : undefined;
  if (storeViewStats && storeViewStats.nonEmpty > 0) {
    signals.push(`"${storeView!.column}" is filled on ${storeViewStats.nonEmpty.toLocaleString()} rows: those rows are per-store-view overrides, not extra products.`);
  }

  const attrs = mappedTo(maps, "structure.attributesKeyValue")[0];
  const attrStats = attrs ? stats.get(attrs.column) : undefined;
  if (attrStats && attrStats.nonEmpty > 0) {
    signals.push(`"${attrs!.column}" packs custom attributes as key=value pairs on ${attrStats.nonEmpty.toLocaleString()} rows (they become options or metafields later).`);
  }

  const hasVariantStructure = parentLike || hasVariationData || optionCols.length > 0 || (keyColumn?.repeatRate ?? 0) > 0.02;

  return {
    platform,
    platformEvidence,
    rowCount: analysis.rowCount,
    columnCount: analysis.columns.length,
    keyColumn,
    productTypes,
    hasVariantStructure,
    signals,
  };
}

export function checkMapping(
  analysis: Analysis,
  maps: MappingState[],
  profile: DatasetProfile,
): MappingIssue[] {
  const stats = new Map<string, ColumnStats>(analysis.columns.map((c) => [c.name, c]));
  const issues: MappingIssue[] = [];
  const shopify = maps.filter((m) => m.targetType === "shopify" && m.targetField);

  if (mappedTo(maps, "product.title").length === 0) {
    issues.push({ level: "error", code: "NO_TITLE", message: "No column is mapped to Title. Every product needs a title." });
  }
  if (mappedTo(maps, "variant.sku").length === 0) {
    issues.push({ level: "warning", code: "NO_SKU", message: "No column is mapped to Variant SKU. Variants cannot be matched or updated later without it." });
  }
  if (mappedTo(maps, "variant.price").length === 0) {
    issues.push({ level: "warning", code: "NO_PRICE", message: "No column is mapped to Variant price. Products would import with a price of 0." });
  }
  if (mappedTo(maps, "product.handle").length === 0 && mappedTo(maps, "product.title").length > 0) {
    issues.push({ level: "info", code: "NO_HANDLE", message: "No handle column is mapped. URL handles will be generated from titles." });
  }

  // a single-use target fed by several columns
  const perTarget = new Map<string, string[]>();
  for (const m of shopify) perTarget.set(m.targetField!, [...(perTarget.get(m.targetField!) ?? []), m.column]);
  for (const [field, cols] of perTarget) {
    if (cols.length > 1 && !FIELD_BY_ID.get(field)?.multi) {
      issues.push({
        level: "warning", code: "DUPLICATE_TARGET", columns: cols,
        message: `${cols.length} columns are mapped to ${FIELD_BY_ID.get(field)?.label}: ${cols.map((c) => `"${c}"`).join(", ")}. Only one can be used.`,
      });
    }
  }

  const nearEmpty = shopify.filter((m) => (stats.get(m.column)?.fillRate ?? 1) < 0.05 && FIELD_BY_ID.get(m.targetField!)?.level !== "structure");
  if (nearEmpty.length > 0) {
    issues.push({
      level: "warning", code: "MOSTLY_EMPTY", columns: nearEmpty.map((m) => m.column),
      message: `${nearEmpty.length} mapped column(s) are filled on fewer than 5% of rows.`,
    });
  }

  const unassigned = maps.filter((m) => m.targetType === "unassigned" && (stats.get(m.column)?.nonEmpty ?? 0) > 0);
  if (unassigned.length > 0) {
    issues.push({
      level: "warning", code: "UNASSIGNED_WITH_DATA", columns: unassigned.map((m) => m.column),
      message: `${unassigned.length} column(s) contain data but have no destination yet. Map each one, mark it as a metafield, or ignore it.`,
    });
  }

  const structured = shopify.filter((m) => FIELD_BY_ID.get(m.targetField!)?.level === "structure" && (stats.get(m.column)?.nonEmpty ?? 0) > 0);
  if (structured.length > 0) {
    issues.push({
      level: "info", code: "NEEDS_TRANSFORM", columns: structured.map((m) => m.column),
      message: `${structured.length} column(s) describe the source's own structure (parent/child links, packed attributes, sale prices). They are kept for later transformation steps, not imported directly.`,
    });
  }

  if (profile.hasVariantStructure) {
    const hasVariantInfo = shopify.some((m) => m.targetField?.startsWith("option.") || m.targetField === "structure.variations" || m.targetField === "structure.attributesKeyValue" || m.targetField === "structure.parentSku");
    if (!hasVariantInfo) {
      issues.push({
        level: "warning", code: "VARIANTS_UNMAPPED",
        message: "This file appears to contain variants, but no option, variation or attribute columns are mapped.",
      });
    }
  }

  const pending = maps.filter((m) => m.status !== "APPROVED").length;
  if (pending > 0) {
    issues.push({ level: "info", code: "UNREVIEWED", message: `${pending} of ${maps.length} column(s) are suggestions you have not approved yet.` });
  }
  return issues;
}
