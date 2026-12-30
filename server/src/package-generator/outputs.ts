/**
 * Formatters for the import package: Shopify's product CSV, a complete JSON Lines
 * file (what the Phase 8 import engine will read), and the definition files.
 */
import { convertMetafield, clean, isAbsoluteUrl } from "./convert.js";
import type { MetafieldDraft, MetaobjectCfg, ProductDraft } from "./transform.js";

export interface MetafieldDefOut {
  ownerType: "PRODUCT" | "VARIANT";
  namespace: string;
  key: string;
  name: string;
  description: string | null;
  type: string;
  /** metaobject references name the definition they point at (by type, resolved at import) */
  validations?: { metaobjectType: string };
}

export interface MetaobjectDefOut {
  type: string;
  name: string;
  displayNameKey: string;
  fields: { key: string; name: string; type: string }[];
}

export interface MetaobjectSpec {
  cfg: MetaobjectCfg;
  name: string;
  displayField: string;
  fields: { key: string; name: string; type: string; from: string | null }[];
}

const GRAMS: Record<string, number> = { KILOGRAMS: 1000, GRAMS: 1, POUNDS: 453.592, OUNCES: 28.3495 };
const UNIT_SHORT: Record<string, string> = { KILOGRAMS: "kg", GRAMS: "g", POUNDS: "lb", OUNCES: "oz" };

export const effectiveStatus = (p: ProductDraft) => p.status ?? (p.published === false ? "DRAFT" : "ACTIVE");

const wire = (m: MetafieldDraft) =>
  m.ref
    ? { namespace: m.namespace, key: m.key, type: m.type, metaobjectRefs: { type: m.ref.type, handles: m.ref.handles } }
    : { namespace: m.namespace, key: m.key, type: m.type, value: m.value };

/** Metafields that carry a usable value; invalid ones are reported by validation and left out. */
const usable = (list: MetafieldDraft[]) => list.filter((m) => (m.ref ? m.ref.handles.length > 0 && m.ref.missing.length === 0 : m.value !== null));

/** Shopify downloads every image from its address, so only absolute http(s) URLs may go into the package. */
export const importableMedia = (p: ProductDraft) => p.media.filter((m) => isAbsoluteUrl(m.src));
const importableImage = (src: string | null) => (src && isAbsoluteUrl(src) ? src : null);
const cut = (s: string | null, n: number) => (s && s.length > n ? s.slice(0, n) : s);

export function productJson(p: ProductDraft) {
  const options = p.optionNames.length > 0
    ? p.optionNames.map((name, i) => ({ name, values: [...new Set(p.variants.map((v) => v.options[i]))] }))
    : [{ name: "Title", values: ["Default Title"] }];
  return {
    handle: p.handle,
    title: p.title,
    descriptionHtml: p.descriptionHtml,
    vendor: p.vendor,
    productType: p.productType,
    category: p.category,
    tags: p.tags,
    status: effectiveStatus(p),
    giftCard: p.giftCard ?? false,
    seo: { title: p.seoTitle, description: p.seoDescription },
    collections: p.collections,
    options,
    variants: p.variants.map((v) => ({
      sku: v.sku,
      price: v.price ?? "0.00",
      compareAtPrice: v.compareAtPrice,
      cost: v.cost,
      barcode: v.barcode,
      optionValues: p.optionNames.length > 0
        ? p.optionNames.map((name, i) => ({ optionName: name, name: v.options[i] }))
        : [{ optionName: "Title", name: "Default Title" }],
      taxable: v.taxable ?? true,
      requiresShipping: v.requiresShipping ?? true,
      inventoryPolicy: v.inventoryPolicy ?? "DENY",
      inventoryTracked: v.tracked ?? (v.inventoryQuantity !== null ? true : false),
      inventoryQuantity: v.inventoryQuantity,
      weight: v.weight !== null ? { value: v.weight, unit: v.weightUnit ?? "KILOGRAMS" } : null,
      countryCodeOfOrigin: v.countryOfOrigin,
      harmonizedSystemCode: v.hsCode,
      image: importableImage(v.image),
      metafields: usable(v.metafields).map(wire),
    })),
    media: importableMedia(p).map((m) => ({ originalSource: m.src, alt: m.alt })),
    metafields: usable(p.metafields).map(wire),
  };
}

// ---------- product CSV

export const CSV_HEADERS = [
  "Handle", "Title", "Body (HTML)", "Vendor", "Product Category", "Type", "Tags", "Published",
  "Option1 Name", "Option1 Value", "Option2 Name", "Option2 Value", "Option3 Name", "Option3 Value",
  "Variant SKU", "Variant Grams", "Variant Inventory Tracker", "Variant Inventory Qty", "Variant Inventory Policy",
  "Variant Fulfillment Service", "Variant Price", "Variant Compare At Price", "Variant Requires Shipping", "Variant Taxable",
  "Variant Barcode", "Image Src", "Image Position", "Image Alt Text", "Gift Card", "SEO Title", "SEO Description",
  "Variant Image", "Variant Weight Unit", "Cost per item", "Status",
] as const;

export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Column headers for the metafields that can be written as plain text in Shopify's CSV. */
export function metafieldColumns(defs: MetafieldDefOut[]) {
  return defs
    .filter((d) => !d.type.endsWith("metaobject_reference"))
    .map((d) => ({ def: d, header: `${titleCase(d.key)} (${d.ownerType === "VARIANT" ? "variant" : "product"}.metafields.${d.namespace}.${d.key})` }));
}

export const csvHeaderLine = (extra: { header: string }[]) => [...CSV_HEADERS, ...extra.map((e) => e.header)].map(csvCell).join(",");

export function productCsvRows(p: ProductDraft, extra: ReturnType<typeof metafieldColumns>): string[] {
  const media = importableMedia(p);
  const rows = Math.max(p.variants.length, media.length, 1);
  const lines: string[] = [];
  const productMf = new Map(usable(p.metafields).filter((m) => m.value !== null).map((m) => [`${m.namespace}.${m.key}`, m.value]));
  const status = effectiveStatus(p);
  const published = p.published ?? status === "ACTIVE";
  for (let i = 0; i < rows; i++) {
    const v = p.variants[i];
    const img = media[i];
    const first = i === 0;
    const cells: Record<string, unknown> = { Handle: p.handle };
    if (first) {
      Object.assign(cells, {
        // Product Category is left empty on purpose: Shopify only accepts names from its own taxonomy and rejects the row otherwise.
        Title: p.title, "Body (HTML)": p.descriptionHtml, Vendor: p.vendor, Type: p.productType,
        Tags: p.tags.map((t) => cut(t, 255)).join(", "), Published: published ? "true" : "false", "Gift Card": p.giftCard ? "true" : "false",
        "SEO Title": cut(p.seoTitle, 70), "SEO Description": cut(p.seoDescription, 320), Status: status.toLowerCase(),
        "Option1 Name": p.optionNames[0] ?? "Title", "Option2 Name": p.optionNames[1], "Option3 Name": p.optionNames[2],
      });
    }
    if (v) {
      const grams = v.weight !== null ? Math.round(v.weight * (GRAMS[v.weightUnit ?? "KILOGRAMS"] ?? 1000)) : "";
      Object.assign(cells, {
        "Option1 Value": p.optionNames.length > 0 ? v.options[0] : "Default Title", "Option2 Value": v.options[1], "Option3 Value": v.options[2],
        "Variant SKU": v.sku, "Variant Grams": grams, "Variant Inventory Tracker": v.tracked ?? v.inventoryQuantity !== null ? "shopify" : "",
        "Variant Inventory Qty": v.inventoryQuantity, "Variant Inventory Policy": (v.inventoryPolicy ?? "DENY").toLowerCase(),
        "Variant Fulfillment Service": "manual", "Variant Price": v.price ?? "0.00", "Variant Compare At Price": v.compareAtPrice,
        "Variant Requires Shipping": (v.requiresShipping ?? true) ? "true" : "false", "Variant Taxable": (v.taxable ?? true) ? "true" : "false",
        "Variant Barcode": v.barcode, "Variant Image": importableImage(v.image), "Variant Weight Unit": UNIT_SHORT[v.weightUnit ?? "KILOGRAMS"],
        "Cost per item": v.cost,
      });
    }
    if (img) Object.assign(cells, { "Image Src": img.src, "Image Position": i + 1, "Image Alt Text": img.alt });
    const mfCells = extra.map((e) => {
      if (e.def.ownerType === "VARIANT") {
        const m = v ? usable(v.metafields).find((x) => x.namespace === e.def.namespace && x.key === e.def.key) : undefined;
        return m?.value ?? "";
      }
      return first ? productMf.get(`${e.def.namespace}.${e.def.key}`) ?? "" : "";
    });
    lines.push([...CSV_HEADERS.map((h) => cells[h]), ...mfCells].map(csvCell).join(","));
  }
  return lines;
}

// ---------- Matrixify CSV (https://matrixify.app/documentation/products/)

/**
 * Matrixify reads this file and creates the products through the Shopify API, so it can carry what Shopify's own CSV
 * cannot: metafields without a pre-made definition, collections, country of origin, HS code, and up to 2,048 variants.
 * Rules taken from Matrixify's documentation: Status is Active/Draft/Archived, Variant Inventory Tracker is "shopify",
 * option name and value are empty when there are no options, a product is the rows that share a Handle.
 */
export const MATRIXIFY_HEADERS = [
  "Handle", "Command", "Title", "Body HTML", "Vendor", "Type", "Tags", "Status", "Published", "Gift Card",
  "SEO Title", "SEO Description", "Custom Collections",
  "Option1 Name", "Option1 Value", "Option2 Name", "Option2 Value", "Option3 Name", "Option3 Value",
  "Variant Command", "Variant SKU", "Variant Barcode", "Variant Price", "Variant Compare At Price", "Variant Cost",
  "Variant Taxable", "Variant Requires Shipping", "Variant Inventory Tracker", "Variant Inventory Policy", "Variant Inventory Qty",
  "Variant Fulfillment Service", "Variant Weight", "Variant Weight Unit", "Variant Country of Origin", "Variant HS Code",
  "Image Src", "Variant Image",
] as const;

const STATUS_WORD: Record<string, string> = { ACTIVE: "Active", DRAFT: "Draft", ARCHIVED: "Archived" };

/** `Metafield: namespace.key [type]` / `Variant Metafield: namespace.key [type]`. Metaobject references cannot be written here. */
export function matrixifyMetafieldColumns(defs: MetafieldDefOut[]) {
  return defs
    .filter((d) => !d.type.endsWith("metaobject_reference"))
    .map((d) => ({ def: d, header: `${d.ownerType === "VARIANT" ? "Variant Metafield" : "Metafield"}: ${d.namespace}.${d.key} [${d.type}]` }));
}

export const matrixifyHeaderLine = (extra: { header: string }[]) => [...MATRIXIFY_HEADERS, ...extra.map((e) => e.header)].map(csvCell).join(",");

export function productMatrixifyRows(p: ProductDraft, extra: ReturnType<typeof matrixifyMetafieldColumns>): string[] {
  const productMf = new Map(usable(p.metafields).filter((m) => m.value !== null).map((m) => [`${m.namespace}.${m.key}`, m.value]));
  const status = effectiveStatus(p);
  const hasOptions = p.optionNames.length > 0;
  return p.variants.map((v, i) => {
    const first = i === 0;
    const cells: Record<string, unknown> = { Handle: p.handle, "Variant Command": "MERGE" };
    if (first) {
      Object.assign(cells, {
        Command: "MERGE", Title: p.title, "Body HTML": p.descriptionHtml, Vendor: p.vendor, Type: p.productType, Tags: p.tags.map((t) => cut(t, 255)).join(", "),
        Status: STATUS_WORD[status] ?? "Draft", Published: (p.published ?? status === "ACTIVE") ? "TRUE" : "FALSE", "Gift Card": p.giftCard ? "TRUE" : "FALSE",
        "SEO Title": cut(p.seoTitle, 70), "SEO Description": cut(p.seoDescription, 320),
        // Matrixify splits this cell on commas, so a comma inside a collection title would make two collections
        "Custom Collections": p.collections.map((c) => c.replace(/\s*,\s*/g, " ")).join(", "),
        "Option1 Name": p.optionNames[0], "Option2 Name": p.optionNames[1], "Option3 Name": p.optionNames[2],
        // Matrixify downloads every link in this cell (separated by ";") and attaches the files to the product, in this order
        "Image Src": importableMedia(p).map((m) => m.src).join(";"),
      });
    }
    Object.assign(cells, {
      "Variant Image": importableImage(v.image),
      "Option1 Value": hasOptions ? v.options[0] : undefined, "Option2 Value": v.options[1], "Option3 Value": v.options[2],
      "Variant SKU": v.sku, "Variant Barcode": v.barcode, "Variant Price": v.price ?? "0.00", "Variant Compare At Price": v.compareAtPrice, "Variant Cost": v.cost,
      "Variant Taxable": (v.taxable ?? true) ? "TRUE" : "FALSE", "Variant Requires Shipping": (v.requiresShipping ?? true) ? "TRUE" : "FALSE",
      "Variant Inventory Tracker": (v.tracked ?? v.inventoryQuantity !== null) ? "shopify" : "",
      "Variant Inventory Policy": (v.inventoryPolicy ?? "DENY").toLowerCase(), "Variant Inventory Qty": v.inventoryQuantity,
      "Variant Fulfillment Service": "manual",
      "Variant Weight": v.weight, "Variant Weight Unit": v.weight !== null ? UNIT_SHORT[v.weightUnit ?? "KILOGRAMS"] : undefined,
      "Variant Country of Origin": v.countryOfOrigin, "Variant HS Code": v.hsCode,
    });
    const mfCells = extra.map((e) => {
      if (e.def.ownerType === "VARIANT") return usable(v.metafields).find((x) => x.namespace === e.def.namespace && x.key === e.def.key)?.value ?? "";
      return first ? productMf.get(`${e.def.namespace}.${e.def.key}`) ?? "" : "";
    });
    return [...MATRIXIFY_HEADERS.map((h) => cells[h]), ...mfCells].map(csvCell).join(",");
  });
}

// ---------- definitions

export function metaobjectDefinitions(specs: MetaobjectSpec[]): MetaobjectDefOut[] {
  return specs.map((s) => ({
    type: s.cfg.type,
    name: s.name,
    displayNameKey: s.displayField,
    fields: s.fields.map((f) => ({ key: f.key, name: f.name, type: f.type })),
  }));
}

/** Entries with each field value converted to its field type. Values that do not fit are counted, not written. */
export function metaobjectEntries(specs: MetaobjectSpec[]) {
  const out: { type: string; handle: string; fields: { key: string; value: string }[] }[] = [];
  let dropped = 0;
  for (const s of specs) {
    for (const e of s.cfg.entries) {
      const fields: { key: string; value: string }[] = [];
      for (const f of s.fields) {
        if (f.from === null) continue;
        const v = e.values[f.from];
        const raw = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : clean(v);
        if (raw === "") continue;
        const c = convertMetafield(f.type, raw);
        if (c.value === null) dropped++;
        else fields.push({ key: f.key, value: c.value });
      }
      out.push({ type: s.cfg.type, handle: e.handle, fields });
    }
  }
  return { entries: out, dropped };
}
