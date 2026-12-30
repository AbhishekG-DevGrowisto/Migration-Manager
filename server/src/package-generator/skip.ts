import { isAbsoluteUrl } from "./convert.js";
import type { ProductDraft, VariantDraft } from "./transform.js";
import { RULES, validateProducts, type RuleCode } from "../validation/rules.js";

/**
 * "Skip validation" mode. Nothing is invented. Only data Shopify will accept is kept:
 *  - a single bad variant (no valid price, a missing or repeated option value) is left out of its product,
 *  - a product with no valid variant left, or any other blocking problem, is left out entirely,
 *  - a single bad image or metafield value is left out of its product.
 * Everything that was left out is reported.
 */

export interface SkippedProduct {
  handle: string;
  title: string | null;
  row: number | null;
  reasons: string[];
}

export interface TrimmedProduct extends SkippedProduct {
  /** variants removed from a product that stays */
  dropped: number;
}

export interface SkipResult {
  kept: ProductDraft[];
  skipped: SkippedProduct[];
  trimmed: TrimmedProduct[];
  /** products whose images were left out because their addresses are not full web links */
  imagesLeftOut: TrimmedProduct[];
  variantsDropped: number;
}

/** Errors that are fixed by leaving one value out; the product itself is still fine. */
const VALUE_LEVEL = new Set<RuleCode>(["IMAGE_URL_INVALID", "METAFIELD_INVALID", "METAOBJECT_ENTRY_MISSING"]);

export const MAX_SKIPPED_LISTED = 5000;

/** Why a variant cannot be imported, or null when it can. `seen` holds the option combinations already kept. */
function variantProblem(p: ProductDraft, v: VariantDraft, seen: Set<string>): string | null {
  if (v.price === null || v.bad["variant.price"]) return "Variant has no valid price";
  if (Number(v.price) < 0) return "Variant price is negative";
  if (p.optionNames.length > 0) {
    if (p.optionNames.some((_, i) => !v.options[i])) return "Variant has no value for an option";
    const combo = p.optionNames.map((_, i) => v.options[i].toLowerCase()).join("\u0000");
    if (seen.has(combo)) return "Variant repeats the option values of another variant";
    seen.add(combo);
  }
  return null;
}

export function skipInvalidProducts(products: ProductDraft[], opts: { imageBaseUrl: string | null }): SkipResult {
  const kept: ProductDraft[] = [];
  const skipped: SkippedProduct[] = [];
  const trimmed: TrimmedProduct[] = [];
  const imagesLeftOut: TrimmedProduct[] = [];
  let variantsDropped = 0;
  const handles = new Set<string>();
  const at = (p: ProductDraft) => ({ handle: p.handle, title: p.title, row: p.rows[0] ?? null });

  for (const p of products) {
    // 1. variants: keep only the ones Shopify can import
    const why = new Set<string>();
    let dropped = 0;
    const seen = new Set<string>();
    const good: VariantDraft[] = [];
    for (const v of p.variants) {
      const problem = variantProblem(p, v, seen);
      if (problem) { why.add(problem); dropped++; } else good.push(v);
    }
    p.variants = good;
    p.bad = {};
    for (const v of good) {
      v.bad = {}; // values that did not convert (cost, compare-at, stock...) are simply empty
      if (v.weight !== null && v.weight < 0) v.weight = null;
      if (v.inventoryQuantity !== null && v.inventoryQuantity < 0) v.inventoryQuantity = null;
    }
    if (good.length === 0) {
      skipped.push({ ...at(p), reasons: [...(why.size ? why : ["Product has no variants"])] });
      continue;
    }

    // 2. product level: anything still blocking leaves the product out
    const reasons = new Set<string>();
    validateProducts([p], (code) => {
      if (RULES[code].level === "error" && !VALUE_LEVEL.has(code)) reasons.add(RULES[code].title);
    }, opts);
    if (handles.has(p.handle)) reasons.add(RULES.DUPLICATE_HANDLE.title);
    if (reasons.size > 0) {
      skipped.push({ ...at(p), reasons: [...reasons] });
      continue;
    }
    handles.add(p.handle);

    // 3. single values that cannot be imported
    const before = p.media.length;
    p.media = p.media.filter((m) => isAbsoluteUrl(m.src));
    if (p.media.length < before) imagesLeftOut.push({ ...at(p), reasons: ["image addresses are short paths"], dropped: before - p.media.length });
    for (const v of p.variants) {
      if (v.image && !isAbsoluteUrl(v.image)) v.image = null;
      v.metafields = v.metafields.filter((m) => !m.problem);
    }
    p.metafields = p.metafields.filter((m) => !m.problem);

    if (dropped > 0) {
      variantsDropped += dropped;
      trimmed.push({ ...at(p), reasons: [...why], dropped });
    }
    kept.push(p);
  }
  return { kept, skipped, trimmed, imagesLeftOut, variantsDropped };
}
