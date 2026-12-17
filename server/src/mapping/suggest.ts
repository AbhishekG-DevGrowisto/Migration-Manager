import type { ColumnStats } from "./analyze.js";
import { FIELD_BY_ID, type TargetType } from "./shopifyFields.js";

export type Platform = "magento" | "shopify" | "woocommerce" | "unknown";
export type Confidence = "high" | "medium" | "low";

export interface Suggestion {
  column: string;
  targetType: TargetType;
  targetField: string | null;
  confidence: Confidence;
  reason: string;
  config?: Record<string, string>;
}

/** lower-case, punctuation -> single spaces, "option 1" -> "option1" */
export function norm(header: string): string {
  return header
    .toLowerCase()
    .replace(/\(s\)/g, "s") // "value(s)" -> "values"
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\boption (\d)\b/g, "option$1");
}

// ---------------- alias tables (normalised header -> target field) ----------------

interface Alias {
  target: string;
  config?: Record<string, string>;
}
type AliasTable = Record<string, Alias>;

const a = (target: string, config?: Record<string, string>): Alias => ({ target, config });

/** Shopify's own product CSV plus the names most platforms agree on. */
const BASE: AliasTable = {
  handle: a("product.handle"), "url handle": a("product.handle"), slug: a("product.handle"), permalink: a("product.handle"),
  title: a("product.title"), name: a("product.title"), "product name": a("product.title"), "product title": a("product.title"),
  "body html": a("product.descriptionHtml"), description: a("product.descriptionHtml"), "long description": a("product.descriptionHtml"),
  "product description": a("product.descriptionHtml"), "full description": a("product.descriptionHtml"),
  vendor: a("product.vendor"), brand: a("product.vendor"), manufacturer: a("product.vendor"), brands: a("product.vendor"),
  "product category": a("product.category"), "google product category": a("product.category"), taxonomy: a("product.category"),
  type: a("product.productType"), "product type": a("product.productType"),
  categories: a("product.collections"), category: a("product.collections"), collections: a("product.collections"),
  tags: a("product.tags"), tag: a("product.tags"),
  status: a("product.status"), published: a("product.published"), "gift card": a("product.giftCard"),
  "seo title": a("seo.title"), "meta title": a("seo.title"), "page title": a("seo.title"),
  "seo description": a("seo.description"), "meta description": a("seo.description"),

  sku: a("variant.sku"), "variant sku": a("variant.sku"), "item sku": a("variant.sku"), "item number": a("variant.sku"),
  price: a("variant.price"), "variant price": a("variant.price"), "regular price": a("variant.price"),
  "compare at price": a("variant.compareAtPrice"), "variant compare at price": a("variant.compareAtPrice"), "compare price": a("variant.compareAtPrice"),
  "cost per item": a("variant.cost"), cost: a("variant.cost"), "unit cost": a("variant.cost"),
  barcode: a("variant.barcode"), "variant barcode": a("variant.barcode"), ean: a("variant.barcode"), upc: a("variant.barcode"),
  gtin: a("variant.barcode"), isbn: a("variant.barcode"),
  weight: a("variant.weight"), "variant weight": a("variant.weight"), "variant grams": a("variant.weight", { unit: "g" }),
  "variant weight unit": a("variant.weightUnit"), "weight unit": a("variant.weightUnit"),
  "variant requires shipping": a("variant.requiresShipping"), "requires shipping": a("variant.requiresShipping"),
  "variant taxable": a("variant.taxable"), taxable: a("variant.taxable"),
  "variant inventory policy": a("variant.inventoryPolicy"), "inventory policy": a("variant.inventoryPolicy"),
  "variant image": a("variant.image"),
  "country of origin": a("variant.countryOfOrigin", { transform: "country-name-to-code" }),
  "country of manufacture": a("variant.countryOfOrigin", { transform: "country-name-to-code" }),
  "hs code": a("variant.hsCode"), "hs tariff code": a("variant.hsCode"), "harmonized system code": a("variant.hsCode"),

  "variant inventory qty": a("inventory.quantity"), qty: a("inventory.quantity"), quantity: a("inventory.quantity"),
  stock: a("inventory.quantity"), "stock quantity": a("inventory.quantity"), "inventory quantity": a("inventory.quantity"),
  "variant inventory tracker": a("inventory.tracked"), "track inventory": a("inventory.tracked"),

  "image src": a("media.src"), "image url": a("media.src"), image: a("media.src"), "main image": a("media.src"), "featured image": a("media.src"),
  "additional images": a("media.additional"), gallery: a("media.additional"), "gallery images": a("media.additional"),
  "image alt text": a("media.alt"), "image alt": a("media.alt"), "alt text": a("media.alt"),
};

const MAGENTO: AliasTable = {
  "product type": a("structure.productType"), visibility: a("structure.visibility"), "store view code": a("structure.storeView"),
  "url key": a("product.handle"),
  "product online": a("product.status", { transform: "online-flag-to-status" }),
  "tax class name": a("variant.taxable", { transform: "tax-class-to-boolean" }),
  "allow backorders": a("variant.inventoryPolicy", { transform: "backorders-to-policy" }),
  "manage stock": a("inventory.tracked"),
  "special price": a("structure.specialPrice"), "special price from date": a("structure.specialPriceFrom"), "special price to date": a("structure.specialPriceTo"),
  "base image": a("media.src"), "base image label": a("media.alt"), "additional images": a("media.additional"),
  "additional attributes": a("structure.attributesKeyValue"),
  "configurable variations": a("structure.variations"),
  "associated skus": a("structure.associatedSkus"),
  "related skus": a("structure.relatedSkus"), "crosssell skus": a("structure.relatedSkus"), "upsell skus": a("structure.relatedSkus"),
};

const WOO: AliasTable = {
  type: a("structure.productType"), parent: a("structure.parentSku"),
  published: a("product.published"), "short description": a("product.descriptionHtml"),
  "sale price": a("structure.specialPrice"), "date sale price starts": a("structure.specialPriceFrom"), "date sale price ends": a("structure.specialPriceTo"),
  "tax status": a("variant.taxable", { transform: "tax-status-to-boolean" }),
  "backorders allowed": a("variant.inventoryPolicy", { transform: "backorders-to-policy" }),
  "weight kg": a("variant.weight", { unit: "kg" }), "weight lbs": a("variant.weight", { unit: "lb" }),
  images: a("media.additional"),
};

const SHOPIFY: AliasTable = {
  type: a("product.productType"), "product type": a("product.productType"),
};

const PLATFORM_ALIASES: Record<Platform, AliasTable> = { magento: MAGENTO, shopify: SHOPIFY, woocommerce: WOO, unknown: {} };

/** Columns the source needs no Shopify equivalent for. [pattern, reason] */
const MAGENTO_SYSTEM: [RegExp, string][] = [
  [/^use config /, "Magento inheritance flag (not product data)"],
  [/^(custom design|custom layout update|page layout|product options container|msrp display actual price type|display product options in)/, "Magento storefront layout setting"],
  [/^(attribute set code|product websites|website id|created at|updated at|new from date|new to date)$/, "Magento system field"],
  [/^(is decimal divided|is qty decimal|enable qty increments|qty increments|min cart qty|max cart qty|notify on stock below|out of stock qty)$/, "Magento stock-rule setting with no Shopify equivalent"],
  [/^(map enabled|map price|gift message available|hide from product page)$/, "Magento-only setting"],
  [/^(related|crosssell|upsell) position$/, "Ordering of related products"],
  [/^(small|thumbnail|swatch) image( label)?$/, "Alternate image role; Shopify generates sizes from the main image"],
  [/^is in stock$/, "Shopify derives stock status from the inventory quantity"],
];

/** Hints for columns with no target that still deserve a look (stay unassigned). */
const HINTS: [RegExp, string][] = [
  [/^short description$/, "Shopify has no short description. Append it to the description or keep it as a metafield."],
  [/^meta keywords$/, "Shopify has no meta keywords field. Usually dropped; a metafield if you need it."],
  [/^msrp price$/, "MSRP is not a Shopify price field. Candidate for a metafield."],
  [/^country of manufacture$/, "Candidate for a metafield (or Shopify's country-of-origin field)."],
  [/^custom options$/, "Magento customisable options have no direct Shopify equivalent (needs an app or variants)."],
  [/^additional image labels?$/, "Alt texts for the additional images (can feed media alt text later)."],
  [/^configurable variation labels$/, "Names of the variant axes (e.g. size=Size). Useful as option names."],
  [/^(bundle|downloadable) /, "Bundle/downloadable product data has no direct Shopify equivalent."],
  [/^image position$/, "Image ordering."],
];

// ---------------- platform detection ----------------

export function detectPlatform(columns: string[]): { platform: Platform; evidence: string[] } {
  const set = new Set(columns.map(norm));
  const has = (...names: string[]) => names.filter((n) => set.has(n));

  const magento = has("attribute set code", "product websites", "store view code", "configurable variations", "additional attributes", "url key", "base image", "product online", "associated skus");
  if (set.has("sku") && magento.length >= 3) return { platform: "magento", evidence: magento };

  const shopify = has("variant sku", "body html", "option1 name", "variant price", "variant inventory qty");
  if (set.has("handle") && shopify.length >= 1) return { platform: "shopify", evidence: ["handle", ...shopify] };

  const woo = has("regular price", "sale price", "parent", "attribute 1 name", "tax status", "in stock", "date sale price starts");
  if (set.has("type") && set.has("sku") && woo.length >= 2) return { platform: "woocommerce", evidence: ["type", "sku", ...woo] };

  return { platform: "unknown", evidence: [] };
}

// ---------------- helpers ----------------

const NUMERIC = new Set(["integer", "decimal"]);
const rank = { high: 3, medium: 2, low: 1 } as const;

function lookup(platform: Platform, n: string): Alias | undefined {
  return PLATFORM_ALIASES[platform][n] ?? BASE[n];
}

function optionAlias(n: string): Alias | undefined {
  const m = /^option([123]) (name|value)$/.exec(n) ?? /^attribute ([123]) (name|values?)$/.exec(n);
  if (!m) return undefined;
  return a(`option.${m[1]}.${m[2] === "name" ? "name" : "value"}`);
}

/** Does the column's content fit the target? Returns a warning string when it does not. */
function contentProblem(col: ColumnStats, target: string): string | null {
  const field = FIELD_BY_ID.get(target);
  if (!field || col.nonEmpty === 0) return null;
  const numeric = NUMERIC.has(col.type) && col.typeShare >= 0.8;
  switch (field.valueType) {
    case "number":
      return numeric ? null : `values do not look numeric (mostly ${col.type})`;
    case "url":
      return col.type === "url" && col.typeShare >= 0.5 ? null : `values do not look like URLs or image paths (mostly ${col.type})`;
    case "boolean":
      return col.type === "boolean" || (col.distinct <= 3 && col.nonEmpty > 0) ? null : "values are not a yes/no flag";
    default:
      return null;
  }
}

export interface SuggestContext {
  platform: Platform;
  duplicateOf: Map<string, string>; // column -> earlier identical column
}

export function buildContext(columns: ColumnStats[], duplicateColumns: string[][], platform: Platform): SuggestContext {
  const duplicateOf = new Map<string, string>();
  for (const group of duplicateColumns) for (const c of group.slice(1)) duplicateOf.set(c, group[0]);
  return { platform, duplicateOf };
}

// ---------------- the engine ----------------

export function suggestMappings(columns: ColumnStats[], ctx: SuggestContext): Suggestion[] {
  const { platform } = ctx;
  const out: Suggestion[] = [];
  const optionNames = new Set(["color", "colour", "size", "material", "style", "flavor", "flavour", "pattern"]);
  let nextOption = 1;

  // Pass 1: every column on its own merits
  for (const col of columns) {
    const n = norm(col.name);
    const ignore = (reason: string, confidence: Confidence): Suggestion => ({
      column: col.name, targetType: "ignore", targetField: null, confidence, reason,
    });

    if (col.nonEmpty === 0) {
      out.push(ignore("Column is empty on every row", "high"));
      continue;
    }

    const alias = lookup(platform, n) ?? optionAlias(n);
    if (alias) {
      const problem = contentProblem(col, alias.target);
      const exactPlatform = PLATFORM_ALIASES[platform][n] !== undefined;
      out.push({
        column: col.name,
        targetType: "shopify",
        targetField: alias.target,
        confidence: problem ? "low" : "high",
        reason: problem
          ? `Name matches ${FIELD_BY_ID.get(alias.target)?.label}, but ${problem}.`
          : `Column name matches ${FIELD_BY_ID.get(alias.target)?.label}${exactPlatform && platform !== "unknown" ? ` (${platform} export)` : ""}.`,
        config: alias.config,
      });
      continue;
    }

    if (platform === "magento") {
      const sys = MAGENTO_SYSTEM.find(([re]) => re.test(n));
      if (sys) {
        out.push(ignore(sys[1], "medium"));
        continue;
      }
    }

    const hint = HINTS.find(([re]) => re.test(n));
    if (hint) {
      out.push({ column: col.name, targetType: "unassigned", targetField: null, confidence: "low", reason: hint[1] });
      continue;
    }

    const dupOf = ctx.duplicateOf.get(col.name);
    if (dupOf) {
      out.push(ignore(`Identical to "${dupOf}" on every row`, "medium"));
      continue;
    }

    if (col.distinct === 1 && col.fillRate >= 0.9) {
      out.push(ignore(`Same value on every row ("${col.samples[0]?.slice(0, 40)}")`, "low"));
      continue;
    }

    if (optionNames.has(n) && col.distinct <= 50 && nextOption <= 3) {
      out.push({
        column: col.name, targetType: "shopify", targetField: `option.${nextOption}.value`, confidence: "low",
        reason: "Looks like a variant axis (few distinct values). Confirm the option slot.",
        config: { optionName: col.name },
      });
      nextOption++;
      continue;
    }

    const metafieldHint = col.fillRate >= 0.05 && col.distinct >= 2 ? " Has varied data: a candidate for a metafield if you want to keep it." : "";
    out.push({
      column: col.name, targetType: "unassigned", targetField: null, confidence: "low",
      reason: `No matching Shopify field. Needs your decision.${metafieldHint}`,
    });
  }

  // Pass 2: single-use targets can only have one source column
  const byTarget = new Map<string, Suggestion[]>();
  for (const s of out) {
    if (s.targetType !== "shopify" || !s.targetField) continue;
    if (FIELD_BY_ID.get(s.targetField)?.multi) continue;
    byTarget.set(s.targetField, [...(byTarget.get(s.targetField) ?? []), s]);
  }
  const order = new Map(columns.map((c, i) => [c.name, i]));
  const fill = new Map(columns.map((c) => [c.name, c.fillRate]));
  for (const [target, list] of byTarget) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(
      (x, y) =>
        rank[y.confidence] - rank[x.confidence] ||
        (fill.get(y.column) ?? 0) - (fill.get(x.column) ?? 0) ||
        (order.get(x.column) ?? 0) - (order.get(y.column) ?? 0),
    );
    const winner = sorted[0];
    for (const loser of sorted.slice(1)) {
      loser.targetType = "unassigned";
      loser.targetField = null;
      loser.confidence = "low";
      loser.reason = `Also looks like ${FIELD_BY_ID.get(target)?.label}, but "${winner.column}" is the better match. Needs your decision.`;
      loser.config = undefined;
    }
  }

  return out;
}
