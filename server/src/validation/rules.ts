/**
 * Validation rules for built product drafts. Pure: drafts in, issues out.
 * Errors block the import package; warnings and infos are shown but do not.
 */
import { isAbsoluteUrl } from "../package-generator/convert.js";
import type { ProductDraft } from "../package-generator/transform.js";

export type IssueLevel = "error" | "warning" | "info";

export interface IssueRule {
  level: IssueLevel;
  title: string;
}

/** Every rule in one place: the UI groups by it and the summary counts by it. */
export const RULES = {
  // setup (decisions that are missing or unsafe)
  NO_PRODUCTS: { level: "error", title: "No products could be built from this file" },
  NO_TITLE_MAPPING: { level: "error", title: "No column is mapped to Title" },
  MAPPING_UNAPPROVED: { level: "error", title: "Field mappings not approved yet" },
  UNASSIGNED_WITH_DATA: { level: "warning", title: "Columns with data and no destination" },
  METAFIELD_KEY_INVALID: { level: "error", title: "Metafield namespace or key is not valid in Shopify" },
  METAFIELD_RESERVED: { level: "error", title: "Metafield uses a namespace Shopify reserves" },
  METAFIELD_DUPLICATE_KEY: { level: "error", title: "Two approved metafields share a namespace and key" },
  METAFIELD_UNREVIEWED: { level: "info", title: "Metafield recommendations not decided (left out of the package)" },
  METAOBJECT_UNREVIEWED: { level: "info", title: "Metaobject suggestions not decided (values stay plain metafields)" },
  METAOBJECT_LINK_UNAPPROVED: { level: "error", title: "Metaobject approved but the metafield that links to it is not" },
  METAOBJECT_NEAR_DUPLICATES: { level: "warning", title: "Metaobject entries that look like the same value" },
  ROWS_SKIPPED_STORE_VIEW: { level: "info", title: "Per-store-view rows skipped" },
  ROWS_SKIPPED_TYPE: { level: "warning", title: "Rows of an unsupported product type skipped" },
  SALE_PRICES: { level: "info", title: "Sale prices applied or skipped" },
  OPTIONS_FROM_VARIATIONS: { level: "info", title: "Variant options taken from the source's variation axes" },
  // products
  MISSING_TITLE: { level: "error", title: "Product has no title" },
  TITLE_TOO_LONG: { level: "error", title: "Title longer than 255 characters" },
  DUPLICATE_HANDLE: { level: "error", title: "Two products use the same handle" },
  HANDLE_GENERATED: { level: "info", title: "Handle generated from the title" },
  NO_VENDOR: { level: "warning", title: "Product has no vendor" },
  NO_PRODUCT_TYPE: { level: "info", title: "Product has no product type" },
  NO_DESCRIPTION: { level: "info", title: "Product has no description" },
  DESCRIPTION_SCRIPT: { level: "warning", title: "Description contains a script tag" },
  TOO_MANY_TAGS: { level: "error", title: "More than 250 tags on a product" },
  TAG_TOO_LONG: { level: "error", title: "Tag longer than 255 characters" },
  SEO_TITLE_LONG: { level: "warning", title: "SEO title longer than 70 characters" },
  SEO_DESCRIPTION_LONG: { level: "warning", title: "SEO description longer than 320 characters" },
  ORPHAN_VARIANT: { level: "warning", title: "Variant row whose parent product was not found" },
  PARENT_WITHOUT_CHILDREN: { level: "warning", title: "Parent product with no variants found" },
  INVALID_VALUE: { level: "warning", title: "Value could not be converted and was left out" },
  // options and variants
  TOO_MANY_OPTIONS: { level: "error", title: "More than 3 options on a product" },
  DUPLICATE_OPTION_NAME: { level: "error", title: "Two options share a name" },
  TOO_MANY_VARIANTS: { level: "error", title: "More than 2,048 variants on a product (Shopify's limit)" },
  VARIANTS_OVER_100: { level: "info", title: "More than 100 variants: only in the Matrixify file (Shopify's own CSV import stops at 100)" },
  TOO_MANY_OPTION_VALUES: { level: "error", title: "An option has more than 250 values" },
  VARIANTS_WITHOUT_OPTIONS: { level: "error", title: "Several variants but no option tells them apart" },
  VARIANT_OPTION_MISSING: { level: "error", title: "Variant has no value for an option" },
  DUPLICATE_VARIANT: { level: "error", title: "Two variants of a product have the same option values" },
  MISSING_SKU: { level: "warning", title: "Variant has no SKU" },
  DUPLICATE_SKU: { level: "warning", title: "SKU used by more than one variant" },
  MISSING_PRICE: { level: "warning", title: "Variant has no price (imports as 0.00)" },
  INVALID_PRICE: { level: "error", title: "Price is not a number" },
  NEGATIVE_PRICE: { level: "error", title: "Price is negative" },
  COMPARE_AT_NOT_HIGHER: { level: "warning", title: "Compare-at price is not higher than the price" },
  BARCODE_FORMAT: { level: "warning", title: "Barcode is not 8, 12, 13 or 14 digits" },
  WEIGHT_NO_UNIT: { level: "warning", title: "Weight has no unit (kilograms assumed)" },
  NEGATIVE_WEIGHT: { level: "error", title: "Weight is negative" },
  INVALID_INVENTORY: { level: "error", title: "Inventory quantity is not a whole number" },
  NEGATIVE_INVENTORY: { level: "warning", title: "Inventory quantity is negative" },
  // media and metafields
  VARIANTS_SKIPPED: { level: "warning", title: "Variants left out of the package because Shopify would reject them (validation skipped)" },
  PRODUCT_SKIPPED: { level: "warning", title: "Product left out of the package because Shopify would reject it (validation skipped)" },
  IMAGE_URL_SKIPPED: { level: "info", title: "Images left out: the source has short paths only (set the image address to include them)" },
  IMAGE_URL_INVALID: { level: "error", title: "Image address is not an absolute http(s) URL" },
  TOO_MANY_IMAGES: { level: "warning", title: "More than 250 images on a product (extras left out)" },
  NO_IMAGES: { level: "info", title: "Product has no images" },
  METAFIELD_INVALID: { level: "error", title: "Metafield value does not fit its type" },
  METAOBJECT_ENTRY_MISSING: { level: "error", title: "Metafield points at a metaobject entry that does not exist" },
} as const satisfies Record<string, IssueRule>;

export type RuleCode = keyof typeof RULES;

export interface Issue {
  code: RuleCode;
  level: IssueLevel;
  message: string;
  /** product handle, when the issue belongs to one product */
  handle?: string;
  sku?: string;
  /** 1-based data row in the source file */
  row?: number;
  field?: string;
}

export type Emit = (code: RuleCode, message: string, where?: { handle?: string; sku?: string; row?: number; field?: string }) => void;

const INVALID_ERRORS: Record<string, RuleCode> = {
  "variant.price": "INVALID_PRICE",
  "variant.compareAtPrice": "INVALID_PRICE",
  "variant.cost": "INVALID_PRICE",
  "structure.specialPrice": "INVALID_PRICE",
  "inventory.quantity": "INVALID_INVENTORY",
};

const FIELD_LABELS: Record<string, string> = {
  "variant.price": "price", "variant.compareAtPrice": "compare-at price", "variant.cost": "cost per item",
  "structure.specialPrice": "sale price", "inventory.quantity": "inventory quantity",
};

/** Shopify's own product CSV import rejects products with more variants than this; Matrixify (API) allows 2,048. */
export const MAX_NATIVE_CSV_VARIANTS = 100;

const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Levenshtein distance, stopping early once it is certain to exceed `max`. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/**
 * Pairs of values that are probably the same thing typed two ways ("Polyster Blend" /
 * "Polyester Blend", "Cotton" / "cotton"). Values must differ by at most 1 character once
 * case and punctuation are ignored, so "Men" / "Women" style pairs are not flagged.
 * Capped so a messy list cannot flood the report.
 */
export function findNearDuplicates(values: string[], maxPairs = 20): [string, string][] {
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const items = [...new Set(values)].map((v) => ({ v, n: norm(v) })).filter((x) => x.n.length >= 3);
  const out: [string, string][] = [];
  const byFirst = new Map<string, typeof items>();
  for (const it of items) byFirst.set(it.n[0], [...(byFirst.get(it.n[0]) ?? []), it]);
  for (const group of byFirst.values()) {
    for (let i = 0; i < group.length && out.length < maxPairs; i++) {
      for (let j = i + 1; j < group.length && out.length < maxPairs; j++) {
        const a = group[i];
        const b = group[j];
        if (a.n === b.n || within(a.n, b.n, 1)) out.push([a.v, b.v]);
      }
    }
  }
  return out;
}

/** Runs every product-level rule. Cross-product rules (handles, SKUs) need the whole list, so this takes it all. */
export function validateProducts(products: Iterable<ProductDraft>, emit: Emit, opts: { imageBaseUrl?: string | null } = {}): { products: number; variants: number } {
  const handles = new Map<string, string[]>(); // handle -> product titles (explicit handles only)
  const skus = new Map<string, number>();
  const skuHolders = new Map<string, string>();
  let productCount = 0;
  let variantCount = 0;
  let generated = 0;

  for (const p of products) {
    productCount++;
    const at = { handle: p.handle, row: p.rows[0] };
    const label = p.title ? `"${short(p.title)}"` : `row ${p.rows[0] ?? "?"}`;

    if (!p.title) emit("MISSING_TITLE", `${label}: every product needs a title.`, at);
    else if (p.title.length > 255) emit("TITLE_TOO_LONG", `${label} has ${p.title.length} characters (limit 255).`, at);

    if (p.handleGenerated) generated++;
    else handles.set(p.handle, [...(handles.get(p.handle) ?? []), p.title ?? `row ${p.rows[0]}`]);

    if (!p.vendor) emit("NO_VENDOR", `${label} has no vendor.`, at);
    if (!p.productType) emit("NO_PRODUCT_TYPE", `${label} has no product type.`, at);
    if (!p.descriptionHtml) emit("NO_DESCRIPTION", `${label} has no description.`, at);
    else if (/<script[\s>]/i.test(p.descriptionHtml)) emit("DESCRIPTION_SCRIPT", `${label}: the description contains a <script> tag, which Shopify will strip or reject.`, at);

    if (p.tags.length > 250) emit("TOO_MANY_TAGS", `${label} has ${p.tags.length} tags (limit 250).`, at);
    const longTag = p.tags.find((t) => t.length > 255);
    if (longTag) emit("TAG_TOO_LONG", `${label} has a tag of ${longTag.length} characters (limit 255): "${short(longTag, 40)}".`, at);
    if (p.seoTitle && p.seoTitle.length > 70) emit("SEO_TITLE_LONG", `${label}: SEO title is ${p.seoTitle.length} characters (search engines show about 70).`, at);
    if (p.seoDescription && p.seoDescription.length > 320) emit("SEO_DESCRIPTION_LONG", `${label}: SEO description is ${p.seoDescription.length} characters (search engines show about 320).`, at);

    if (p.orphan) emit("ORPHAN_VARIANT", `${label} points at a parent product that is not in the file, so it was imported as its own product.`, at);
    if (p.parentWithoutChildren) emit("PARENT_WITHOUT_CHILDREN", `${label} is a parent product but none of its variants were found, so it has one variant.`, at);

    for (const [field, raw] of Object.entries(p.bad)) {
      emit("INVALID_VALUE", `${label}: "${short(raw, 40)}" is not a valid ${field}; it was left out.`, { ...at, field });
    }

    // options
    if (p.optionNames.length > 3) emit("TOO_MANY_OPTIONS", `${label} has ${p.optionNames.length} options (${p.optionNames.join(", ")}). Shopify allows 3.`, at);
    const lower = p.optionNames.map((n) => n.toLowerCase());
    if (new Set(lower).size !== lower.length) emit("DUPLICATE_OPTION_NAME", `${label} has two options with the same name (${p.optionNames.join(", ")}).`, at);
    if (p.variants.length > 2048) emit("TOO_MANY_VARIANTS", `${label} has ${p.variants.length} variants (limit 2,048).`, at);
    else if (p.variants.length > MAX_NATIVE_CSV_VARIANTS) emit("VARIANTS_OVER_100", `${label} has ${p.variants.length} variants. Shopify's own CSV import accepts ${MAX_NATIVE_CSV_VARIANTS}, so it is only in products-matrixify.csv.`, at);
    if (p.variants.length > 1 && p.optionNames.length === 0) {
      emit("VARIANTS_WITHOUT_OPTIONS", `${label} has ${p.variants.length} variants but no option separates them. Set the attributes that differ (size, colour...) as variant options.`, at);
    }
    p.optionNames.forEach((name, i) => {
      const values = new Set(p.variants.map((v) => v.options[i] ?? "").filter(Boolean));
      if (values.size > 250) emit("TOO_MANY_OPTION_VALUES", `${label}: option "${name}" has ${values.size} values (limit 250).`, at);
    });
    const combos = new Map<string, { n: number; sku: string | null }>();
    for (const v of p.variants) {
      const vAt = { ...at, row: v.row || at.row, sku: v.sku ?? undefined };
      variantCount++;

      const emptyAt = v.options.findIndex((o) => o === "");
      if (emptyAt !== -1) emit("VARIANT_OPTION_MISSING", `${label}: variant ${v.sku ?? `row ${v.row}`} has no value for "${p.optionNames[emptyAt]}".`, vAt);
      else if (p.optionNames.length > 0) {
        const combo = v.options.map((o) => o.toLowerCase()).join("\u0000");
        const seen = combos.get(combo);
        combos.set(combo, { n: (seen?.n ?? 0) + 1, sku: seen?.sku ?? v.sku });
        if (seen && seen.n === 1) {
          emit("DUPLICATE_VARIANT", `${label}: more than one variant is ${v.options.join(" / ")} (SKUs ${seen.sku ?? "none"} and ${v.sku ?? "none"}). Give one of them a different option value in the source.`, vAt);
        }
      }

      if (!v.sku) emit("MISSING_SKU", `${label}: variant on row ${v.row} has no SKU.`, vAt);
      else {
        skus.set(v.sku, (skus.get(v.sku) ?? 0) + 1);
        if (!skuHolders.has(v.sku)) skuHolders.set(v.sku, p.handle);
      }

      for (const [field, raw] of Object.entries(v.bad)) {
        const code = INVALID_ERRORS[field] ?? "INVALID_VALUE";
        const what = FIELD_LABELS[field] ?? field;
        emit(code, code === "INVALID_VALUE" ? `${label}: "${short(raw, 40)}" is not a valid ${what}; it was left out.` : `${label}: ${what} "${short(raw, 40)}" is not valid.`, { ...vAt, field });
      }

      if (v.price === null && !v.bad["variant.price"]) emit("MISSING_PRICE", `${label}: variant ${v.sku ?? `row ${v.row}`} has no price.`, vAt);
      if (v.price !== null && Number(v.price) < 0) emit("NEGATIVE_PRICE", `${label}: price ${v.price} is negative.`, vAt);
      if (v.compareAtPrice !== null && v.price !== null && Number(v.compareAtPrice) <= Number(v.price) && !v.saleApplied) {
        emit("COMPARE_AT_NOT_HIGHER", `${label}: compare-at ${v.compareAtPrice} is not higher than price ${v.price}, so no strike-through would show.`, vAt);
      }
      if (v.barcode && !/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(v.barcode)) emit("BARCODE_FORMAT", `${label}: barcode "${short(v.barcode, 30)}" is not a standard GTIN length.`, vAt);
      if (v.weight !== null && v.weight < 0) emit("NEGATIVE_WEIGHT", `${label}: weight ${v.weight} is negative.`, vAt);
      if (v.weight !== null && v.weight > 0 && !v.weightUnit) emit("WEIGHT_NO_UNIT", `${label}: weight ${v.weight} has no unit; kilograms will be assumed.`, vAt);
      if (v.inventoryQuantity !== null && v.inventoryQuantity < 0) emit("NEGATIVE_INVENTORY", `${label}: inventory ${v.inventoryQuantity} is negative.`, vAt);

      for (const m of v.metafields) validateMetafield(label, m, vAt, emit);
    }

    // media
    if (p.media.length === 0) emit("NO_IMAGES", `${label} has no images.`, at);
    if (p.mediaTruncated) emit("TOO_MANY_IMAGES", `${label} has ${p.media.length + p.mediaTruncated} images; Shopify allows 250, so ${p.mediaTruncated} were left out (variant images are kept first).`, at);
    for (const m of p.media) {
      if (!isAbsoluteUrl(m.src)) {
        const relative = /^\/|^[\w.-]+\//.test(m.src);
        if (relative && !opts.imageBaseUrl) {
          // Magento exports hold paths only. Without a base URL they cannot be checked, so this is a note, not an error.
          emit("IMAGE_URL_SKIPPED", `${label}: image "${short(m.src, 50)}" is a relative path and no image base URL is set, so it was not checked.`, { ...at, row: m.row });
        } else {
          emit("IMAGE_URL_INVALID", `${label}: image "${short(m.src, 50)}" is ${relative ? "a relative path that could not be completed" : "not a valid URL"}.`, { ...at, row: m.row });
        }
        break; // one per product is enough to find it
      }
    }
    for (const m of p.metafields) validateMetafield(label, m, at, emit);
  }

  if (generated > 0) emit("HANDLE_GENERATED", `${generated.toLocaleString("en-US")} product(s) have no handle in the source, so one was made from the title.`);
  for (const [handle, titles] of handles) {
    if (titles.length > 1) emit("DUPLICATE_HANDLE", `Handle "${handle}" is used by ${titles.length} products (${titles.slice(0, 3).map((t) => `"${short(t, 30)}"`).join(", ")}).`, { handle });
  }
  for (const [sku, n] of skus) {
    if (n > 1) emit("DUPLICATE_SKU", `SKU "${sku}" is used by ${n} variants (first on "${skuHolders.get(sku)}").`, { sku, handle: skuHolders.get(sku) });
  }
  return { products: productCount, variants: variantCount };
}

function validateMetafield(
  label: string,
  m: ProductDraft["metafields"][number],
  at: { handle?: string; sku?: string; row?: number },
  emit: Emit,
) {
  if (!m.problem) return;
  const name = `${m.namespace}.${m.key}`;
  if (m.ref && m.ref.missing.length > 0) emit("METAOBJECT_ENTRY_MISSING", `${label}: ${name} ${m.problem}.`, { ...at, field: name });
  else emit("METAFIELD_INVALID", `${label}: ${name} "${short(m.raw, 40)}" ${m.problem}.`, { ...at, field: name });
}
