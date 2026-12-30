/**
 * Turns the parsed rows plus every decision the user made (field mapping, attribute
 * destinations, approved metafields and metaobjects) into Shopify product drafts.
 * Pure apart from reading rows: no database, no files. Validation and the package
 * writer both work from the drafts this produces.
 */
import type { Row } from "../parsers/types.js";
import { parsePacked, parseVariations } from "../metafields/packed.js";
import { stable } from "../metaobjects/extract.js";
import {
  absolutize, clean, convertMetafield, isSpreadsheetError, slugify, splitList, splitUrls, toBool, toCountryCode, toInt, toInventoryPolicy,
  toIsoDate, toMoney, toNumber, toStatus, toTaxable, toWeightUnit, repairMojibake,
} from "./convert.js";

/** Shopify allows 250 media per product. */
export const MAX_MEDIA = 250;

export interface MappingCfg {
  column: string;
  field: string;
  config: Record<string, string> | null;
}

export interface DefCfg {
  kind: "column" | "attribute";
  column: string;
  key: string;
  /** the name the user sees: the attribute key, or the column name */
  label: string;
  destination: "metafield" | "tag" | "field" | "option";
  targetField: string | null;
  config: Record<string, string> | null;
  ownerType: "PRODUCT" | "VARIANT";
  namespace: string;
  mfKey: string;
  type: string;
}

export interface MetaobjectCfg {
  type: string;
  kind: "values" | "json" | "group";
  list: boolean;
  keySource: string;
  /** sources whose plain metafields are replaced by fields of the metaobject */
  absorbed: string[];
  entries: { handle: string; display: string; values: Record<string, unknown> }[];
}

export interface BuildConfig {
  mappings: MappingCfg[];
  defs: DefCfg[];
  metaobjects: MetaobjectCfg[];
  imageBaseUrl: string | null;
  /** epoch ms, used to decide whether a sale price window is open */
  now: number;
}

export interface MetafieldDraft {
  ownerType: "PRODUCT" | "VARIANT";
  namespace: string;
  key: string;
  /** the type that will be created (metaobject references override the chosen text type) */
  type: string;
  /** Shopify wire value; null when it does not fit (see problem) or when `ref` carries it */
  value: string | null;
  raw: string;
  problem?: string;
  /** metaobject entries this metafield points at, resolved by type + handle at import */
  ref?: { type: string; handles: string[]; missing: string[] };
}

export interface VariantDraft {
  row: number;
  sku: string | null;
  price: string | null;
  compareAtPrice: string | null;
  cost: string | null;
  barcode: string | null;
  weight: number | null;
  weightUnit: string | null;
  countryOfOrigin: string | null;
  hsCode: string | null;
  requiresShipping: boolean | null;
  taxable: boolean | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  inventoryQuantity: number | null;
  tracked: boolean | null;
  image: string | null;
  options: string[];
  metafields: MetafieldDraft[];
  /** raw text of values that could not be converted, by field id */
  bad: Record<string, string>;
  saleApplied?: boolean;
}

export interface MediaDraft {
  src: string;
  alt: string | null;
  row: number;
}

export interface ProductDraft {
  key: string;
  rows: number[];
  title: string | null;
  handle: string;
  handleGenerated: boolean;
  descriptionHtml: string | null;
  vendor: string | null;
  productType: string | null;
  category: string | null;
  collections: string[];
  tags: string[];
  status: "ACTIVE" | "DRAFT" | "ARCHIVED" | null;
  published: boolean | null;
  giftCard: boolean | null;
  seoTitle: string | null;
  seoDescription: string | null;
  optionNames: string[];
  variants: VariantDraft[];
  media: MediaDraft[];
  metafields: MetafieldDraft[];
  bad: Record<string, string>;
  /** the source marked this as a parent but no variants were found */
  parentWithoutChildren?: boolean;
  /** a variant row that pointed at a parent which does not exist, so it became a product */
  orphan?: boolean;
  /** images beyond Shopify's limit of 250 that were left out */
  mediaTruncated?: number;
}

export interface BuildStats {
  rowsRead: number;
  skippedStoreView: number;
  skippedType: { type: string; count: number }[];
  orphanVariants: number;
  parentsWithoutChildren: number;
  salePricesApplied: number;
  salePricesSkipped: number;
  /** options taken from the source's variation axes because none were approved for them */
  autoOptions: string[];
  /** skip mode: products left out of the package because Shopify would reject them */
  skipped?: {
    total: number;
    items: { handle: string; title: string | null; row: number | null; reasons: string[] }[];
    /** products that stay but lost some variants */
    trimmed: { handle: string; title: string | null; row: number | null; reasons: string[]; dropped: number }[];
    /** products that lost images because the addresses are short paths */
    imagesLeftOut: { handle: string; title: string | null; row: number | null; reasons: string[]; dropped: number }[];
    variantsDropped: number;
  };
  products: number;
  variants: number;
  images: number;
}

export interface BuildResult {
  products: ProductDraft[];
  stats: BuildStats;
}

const PARENT_TYPE = /configurable|variable|parent/i;
const UNSUPPORTED_TYPE = /^(grouped|bundle|bundled|external|affiliate|subscription_box)$/i;
/**
 * Store-view codes that mean "global scope", not an override. Magento exports a second row
 * for a SKU per store view ("default", "en_US"...) holding only the fields that differ, so
 * every other value, including "default", marks a partial override row.
 */
const DEFAULT_VIEWS = new Set(["", "admin", "all", "global"]);

/** Reads values from one row according to the mapping. */
class RowReader {
  private packedCache = new Map<string, Map<string, string>>();
  constructor(
    readonly row: Row,
    private byField: Map<string, string[]>,
  ) {}
  get(field: string): string {
    for (const col of this.byField.get(field) ?? []) {
      const v = clean(this.row[col]);
      if (v !== "") return v;
    }
    return "";
  }
  all(field: string): string[] {
    return (this.byField.get(field) ?? []).map((c) => clean(this.row[c])).filter((v) => v !== "");
  }
  column(col: string): string {
    return clean(this.row[col]);
  }
  packed(col: string): Map<string, string> {
    let m = this.packedCache.get(col);
    if (!m) {
      const raw = clean(this.row[col]);
      m = new Map(raw ? parsePacked(raw).map(([k, v]) => [k, isSpreadsheetError(v) ? "" : v.trim()] as [string, string]) : []);
      this.packedCache.set(col, m);
    }
    return m;
  }
  of(d: Pick<DefCfg, "kind" | "column" | "key">): string {
    return d.kind === "attribute" ? this.packed(d.column).get(d.key) ?? "" : clean(this.row[d.column]);
  }
}

/** Magento category paths ("Default Category/Men/Shoes") become readable collection titles ("Men - Shoes"). */
export const collectionTitle = (path: string): string =>
  path.replace(/^(Default Category|Root Catalog)\/?/i, "").split("/").map((s) => s.trim()).filter(Boolean).join(" - ");

const emptyVariant = (row: number): VariantDraft => ({
  row, sku: null, price: null, compareAtPrice: null, cost: null, barcode: null, weight: null, weightUnit: null,
  countryOfOrigin: null, hsCode: null, requiresShipping: null, taxable: null, inventoryPolicy: null,
  inventoryQuantity: null, tracked: null, image: null, options: [], metafields: [], bad: {},
});

const emptyProduct = (key: string, row: number): ProductDraft => ({
  key, rows: [row], title: null, handle: "", handleGenerated: false, descriptionHtml: null, vendor: null, productType: null,
  category: null, collections: [], tags: [], status: null, published: null, giftCard: null, seoTitle: null, seoDescription: null,
  optionNames: [], variants: [], media: [], metafields: [], bad: {},
});

/** Assigns a converted value when the field is still empty; keeps the raw text when it does not convert. */
function put<T>(bad: Record<string, string>, field: string, raw: string, converted: T | null | undefined, current: unknown, set: (v: T) => void) {
  if (raw === "" || (current !== null && current !== undefined && current !== "")) return;
  if (converted === null || converted === undefined) bad[field] = raw;
  else set(converted);
}

function setVariantField(v: VariantDraft, field: string, raw: string) {
  const b = v.bad;
  switch (field) {
    case "variant.sku": return put(b, field, raw, raw, v.sku, (x) => (v.sku = x));
    case "variant.price": return put(b, field, raw, toMoney(raw), v.price, (x) => (v.price = x));
    case "variant.compareAtPrice": return put(b, field, raw, toMoney(raw), v.compareAtPrice, (x) => (v.compareAtPrice = x));
    case "variant.cost": return put(b, field, raw, toMoney(raw), v.cost, (x) => (v.cost = x));
    case "variant.barcode": return put(b, field, raw, raw, v.barcode, (x) => (v.barcode = x));
    case "variant.weight": return put(b, field, raw, toNumber(raw), v.weight, (x) => (v.weight = x));
    case "variant.weightUnit": return put(b, field, raw, toWeightUnit(raw), v.weightUnit, (x) => (v.weightUnit = x));
    case "variant.countryOfOrigin": return put(b, field, raw, toCountryCode(raw), v.countryOfOrigin, (x) => (v.countryOfOrigin = x));
    case "variant.hsCode": return put(b, field, raw, raw, v.hsCode, (x) => (v.hsCode = x));
    case "variant.requiresShipping": return put(b, field, raw, toBool(raw), v.requiresShipping, (x) => (v.requiresShipping = x));
    case "variant.taxable": return put(b, field, raw, toTaxable(raw), v.taxable, (x) => (v.taxable = x));
    case "variant.inventoryPolicy": return put(b, field, raw, toInventoryPolicy(raw), v.inventoryPolicy, (x) => (v.inventoryPolicy = x));
    case "inventory.quantity": return put(b, field, raw, toInt(raw), v.inventoryQuantity, (x) => (v.inventoryQuantity = x));
    case "inventory.tracked": return put(b, field, raw, toBool(raw), v.tracked, (x) => (v.tracked = x));
    default: return undefined;
  }
}

function setProductField(p: ProductDraft, field: string, raw: string) {
  const b = p.bad;
  switch (field) {
    case "product.title": return put(b, field, raw, raw, p.title, (x) => (p.title = x));
    case "product.handle": return put(b, field, raw, slugify(raw) || null, p.handle, (x) => { p.handle = x; });
    case "product.descriptionHtml": return put(b, field, raw, raw, p.descriptionHtml, (x) => (p.descriptionHtml = x));
    case "product.vendor": return put(b, field, raw, raw, p.vendor, (x) => (p.vendor = x));
    case "product.productType": return put(b, field, raw, raw, p.productType, (x) => (p.productType = x));
    case "product.category": return put(b, field, raw, raw, p.category, (x) => (p.category = x));
    case "product.collections":
      if (raw) for (const c of splitList(raw, [","]).map(collectionTitle)) if (c && !p.collections.includes(c)) p.collections.push(c);
      return;
    case "product.status": return put(b, field, raw, toStatus(raw), p.status, (x) => (p.status = x));
    case "product.published": return put(b, field, raw, toBool(raw), p.published, (x) => (p.published = x));
    case "product.giftCard": return put(b, field, raw, toBool(raw), p.giftCard, (x) => (p.giftCard = x));
    case "seo.title": return put(b, field, raw, raw, p.seoTitle, (x) => (p.seoTitle = x));
    case "seo.description": return put(b, field, raw, raw, p.seoDescription, (x) => (p.seoDescription = x));
    default: return undefined;
  }
}

const addTag = (p: ProductDraft, tag: string) => {
  const t = tag.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  if (t && !p.tags.some((x) => x.toLowerCase() === t.toLowerCase())) p.tags.push(t);
};

export async function buildDrafts(readRows: () => AsyncIterable<Row>, cfg: BuildConfig): Promise<BuildResult> {
  const byField = new Map<string, string[]>();
  for (const m of cfg.mappings) byField.set(m.field, [...(byField.get(m.field) ?? []), m.column]);
  const configOf = (field: string) => cfg.mappings.find((m) => m.field === field)?.config ?? null;
  const has = (field: string) => byField.has(field);

  const variationsCol = byField.get("structure.variations")?.[0] ?? null;
  const absorbed = new Set(cfg.metaobjects.flatMap((m) => m.absorbed));
  const moByKey = new Map(cfg.metaobjects.map((m) => [m.keySource, m]));
  const moLookup = new Map(
    cfg.metaobjects.map((m) => {
      const map = new Map<string, string>();
      for (const e of m.entries) map.set(repairMojibake(m.kind === "json" ? stable(e.values) : e.display), e.handle);
      return [m.keySource, map] as const;
    }),
  );

  const productDefs = cfg.defs.filter((d) => d.destination !== "option" && !absorbed.has(d.label));
  const optionDefs = cfg.defs.filter((d) => d.destination === "option");
  // option slots in order: mapped option columns 1..3 first, then attributes set as options
  interface Slot {
    name: (r: RowReader) => string;
    value: (r: RowReader, axes: Record<string, string>) => string;
    /** a more readable value for the same thing (e.g. "Grey" for a list of hex codes), used when it keeps variants distinct */
    alt?: (r: RowReader, axes: Record<string, string>) => string;
    auto?: string;
  }
  const slots: Slot[] = [];
  for (let n = 1; n <= 3; n++) {
    if (!has(`option.${n}.value`)) continue;
    const staticName = configOf(`option.${n}.value`)?.optionName ?? `Option ${n}`;
    slots.push({ name: (r) => r.get(`option.${n}.name`) || staticName, value: (r) => r.get(`option.${n}.value`) });
  }
  for (const d of optionDefs) {
    const name = d.config?.optionName?.trim() || d.label;
    slots.push({ name: () => name, value: (r, axes) => r.of(d) || (axes[d.key.toLowerCase()] ?? "") });
  }

  // ---------- pass 1: which rows are parents, and which SKUs are their variants
  const parentSkus = new Set<string>();
  const childAxes = new Map<string, { parent: string; axes: Record<string, string> }>();
  const typeCol = byField.get("structure.productType")?.[0] ?? null;
  const storeCol = byField.get("structure.storeView")?.[0] ?? null;
  const skuCols = byField.get("variant.sku") ?? [];
  const parentCols = byField.get("structure.parentSku") ?? [];
  const firstOf = (row: Row, cols: string[]) => cols.map((c) => clean(row[c])).find((v) => v !== "") ?? "";

  const axisOrder: string[] = [];
  for await (const row of readRows()) {
    if (storeCol && !DEFAULT_VIEWS.has(clean(row[storeCol]).toLowerCase())) continue;
    const sku = firstOf(row, skuCols);
    const variations = variationsCol ? clean(row[variationsCol]) : "";
    const srcType = typeCol ? clean(row[typeCol]) : "";
    if (sku && (variations !== "" || PARENT_TYPE.test(srcType))) parentSkus.add(sku);
    if (sku && variations) {
      for (const v of parseVariations(variations)) {
        for (const k of Object.keys(v)) if (k !== "sku" && !axisOrder.includes(k)) axisOrder.push(k);
        if (v.sku && !childAxes.has(v.sku)) childAxes.set(v.sku, { parent: sku, axes: v });
      }
    }
  }

  // The source says which attributes tell variants apart. Shopify cannot hold variants without
  // options, so axes the user has not set up as options become options (and are reported).
  const attrCol = byField.get("structure.attributesKeyValue")?.[0] ?? null;
  const covered = new Set(optionDefs.map((d) => d.key.toLowerCase()));
  const autoOptions: string[] = [];
  for (const axis of axisOrder) {
    if (covered.has(axis)) continue;
    const name = axis.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    autoOptions.push(name);
    slots.push({
      auto: axis,
      name: () => name,
      value: (r, axes) => axes[axis] || (attrCol ? r.packed(attrCol).get(axis) ?? "" : ""),
      alt: (r, axes) => {
        const raw = axes[axis] ?? "";
        return attrCol && raw.startsWith("#") ? r.packed(attrCol).get(`filter_${axis}`) ?? "" : "";
      },
    });
  }

  // ---------- pass 2: build products
  const stats: BuildStats = {
    rowsRead: 0, skippedStoreView: 0, skippedType: [], orphanVariants: 0, parentsWithoutChildren: 0,
    salePricesApplied: 0, salePricesSkipped: 0, autoOptions: [], products: 0, variants: 0, images: 0,
  };
  const usedAuto = new Set<string>();
  const skippedTypes = new Map<string, number>();
  const products = new Map<string, ProductDraft>();
  const isParent = new Set<string>();
  const children = new Map<string, VariantDraft[]>();
  const optionRows = new Map<VariantDraft, string[]>(); // raw option names per variant, aligned with slots
  const optionAlt = new Map<VariantDraft, string[]>(); // readable alternatives, aligned with slots
  const slotNames = new Map<ProductDraft, string[]>();
  const sales = new Map<VariantDraft, { price: string; from: string; to: string }>();
  let anon = 0;

  const addMedia = (p: ProductDraft, r: RowReader, row: number) => {
    const urls = [...r.all("media.src").flatMap(splitUrls), ...r.all("media.additional").flatMap(splitUrls)];
    const alt = r.get("media.alt") || null;
    urls.filter((u) => !/^\/?no_selection$/i.test(u)).forEach((u, i) => {
      const src = absolutize(u, cfg.imageBaseUrl);
      if (!p.media.some((m) => m.src === src)) p.media.push({ src, alt: i === 0 ? alt : null, row });
    });
  };

  const buildVariant = (r: RowReader, row: number, axes: Record<string, string>, product: ProductDraft): VariantDraft => {
    const v = emptyVariant(row);
    for (const m of cfg.mappings) {
      const field = m.field;
      if (field.startsWith("variant.") || field.startsWith("inventory.")) {
        if (field === "variant.image") continue;
        setVariantField(v, field, r.column(m.column));
      }
    }
    // attributes that feed a standard variant field
    for (const d of productDefs) {
      if (d.destination === "field" && d.targetField && (d.targetField.startsWith("variant.") || d.targetField.startsWith("inventory."))) {
        setVariantField(v, d.targetField, r.of(d));
      }
    }
    const img = r.get("variant.image");
    if (img) {
      v.image = absolutize(splitUrls(img)[0] ?? img, cfg.imageBaseUrl);
      if (!product.media.some((m) => m.src === v.image)) product.media.push({ src: v.image, alt: null, row });
    }
    const sp = r.get("structure.specialPrice");
    if (sp) sales.set(v, { price: sp, from: r.get("structure.specialPriceFrom"), to: r.get("structure.specialPriceTo") });
    optionRows.set(v, slots.map((s) => s.value(r, axes).trim()));
    if (slots.some((s) => s.alt)) optionAlt.set(v, slots.map((s) => s.alt?.(r, axes).trim() ?? ""));
    const names = slotNames.get(product) ?? slots.map(() => "");
    slots.forEach((s, i) => {
      if (!names[i]) names[i] = s.name(r).trim();
    });
    slotNames.set(product, names);
    for (const d of productDefs) if (d.destination === "metafield" && d.ownerType === "VARIANT") pushMetafield(v.metafields, d, r);
    return v;
  };

  const pushMetafield = (into: MetafieldDraft[], d: DefCfg, r: RowReader) => {
    const raw = r.of(d);
    if (raw === "") return;
    const mo = moByKey.get(d.label);
    if (mo) {
      const lookup = moLookup.get(d.label)!;
      let parts: string[];
      if (mo.kind === "json") {
        try {
          const parsed: unknown = JSON.parse(raw);
          parts = (Array.isArray(parsed) ? parsed : [parsed]).filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null).map((x) => stable(x));
        } catch {
          parts = [];
        }
      } else {
        parts = mo.list ? splitList(raw) : [raw];
      }
      const handles: string[] = [];
      const missing: string[] = [];
      for (const part of parts) {
        const h = lookup.get(part);
        if (h) handles.push(h);
        else missing.push(mo.kind === "json" ? part.slice(0, 60) : part);
      }
      const problem = parts.length === 0 ? "value is not usable as a metaobject entry" : missing.length > 0 ? `no metaobject entry for ${missing.slice(0, 3).map((m) => `"${m}"`).join(", ")}` : undefined;
      into.push({
        ownerType: d.ownerType, namespace: d.namespace, key: d.mfKey, type: mo.list ? "list.metaobject_reference" : "metaobject_reference",
        value: null, raw, problem, ref: { type: mo.type, handles: [...new Set(handles)], missing },
      });
      return;
    }
    const c = convertMetafield(d.type, raw);
    into.push({ ownerType: d.ownerType, namespace: d.namespace, key: d.mfKey, type: d.type, value: c.value, raw, problem: c.problem });
  };

  const applyProductRow = (p: ProductDraft, r: RowReader, row: number) => {
    for (const m of cfg.mappings) {
      const raw = r.column(m.column);
      if (m.field === "product.tags") {
        for (const t of splitList(raw, [","])) addTag(p, t);
      } else {
        setProductField(p, m.field, raw);
      }
    }
    for (const d of productDefs) {
      const raw = r.of(d);
      if (raw === "") continue;
      if (d.destination === "field" && d.targetField && !d.targetField.startsWith("variant.") && !d.targetField.startsWith("inventory.")) {
        setProductField(p, d.targetField, raw);
      } else if (d.destination === "tag") {
        if (d.config?.tagMode === "value") {
          for (const v of splitList(raw)) addTag(p, `${d.config?.prefix ?? ""}${v}`);
        } else if (toBool(raw) === true && d.config?.tag) {
          addTag(p, d.config.tag);
        }
      } else if (d.destination === "metafield" && d.ownerType === "PRODUCT") {
        if (!p.metafields.some((x) => x.namespace === d.namespace && x.key === d.mfKey)) pushMetafield(p.metafields, d, r);
      }
    }
    addMedia(p, r, row);
  };

  let rowNo = 0;
  for await (const row of readRows()) {
    rowNo++;
    stats.rowsRead++;
    if (storeCol && !DEFAULT_VIEWS.has(clean(row[storeCol]).toLowerCase())) {
      stats.skippedStoreView++;
      continue;
    }
    const r = new RowReader(row, byField);
    const srcType = typeCol ? r.column(typeCol) : "";
    if (UNSUPPORTED_TYPE.test(srcType)) {
      skippedTypes.set(srcType.toLowerCase(), (skippedTypes.get(srcType.toLowerCase()) ?? 0) + 1);
      continue;
    }
    const sku = r.get("variant.sku");
    const link = (sku && childAxes.get(sku)) || null;
    const parentRef = link?.parent ?? (parentCols.length ? firstOf(row, parentCols) : "");
    const handleRaw = r.get("product.handle");

    // a variant row of a parent that exists
    if (parentRef && parentRef !== sku && parentSkus.has(parentRef)) {
      const holder = products.get(`sku:${parentRef}`) ?? (() => {
        const stub = emptyProduct(`sku:${parentRef}`, rowNo);
        stub.rows = [];
        products.set(stub.key, stub);
        return stub;
      })();
      const v = buildVariant(r, rowNo, link?.axes ?? {}, holder);
      holder.rows.push(rowNo);
      holder.variants.push(v);
      addMedia(holder, r, rowNo);
      children.set(holder.key, [...(children.get(holder.key) ?? []), v]);
      continue;
    }
    if (parentRef && parentRef !== sku) stats.orphanVariants++;

    const handleKey = handleRaw ? `handle:${slugify(handleRaw)}` : "";
    const parentLike = sku !== "" && parentSkus.has(sku);
    const key = parentLike ? `sku:${sku}` : handleKey || (sku ? `sku:${sku}` : `row:${++anon}`);

    let p = products.get(key);
    const merging = !!p && p.title !== null; // a later row of the same handle (Shopify CSV layout)
    if (!p) {
      p = emptyProduct(key, rowNo);
      products.set(key, p);
    } else if (!merging) {
      p.rows.unshift(rowNo); // holder created by earlier children: this is the parent row
    } else {
      p.rows.push(rowNo);
    }
    if (parentRef && parentRef !== sku) p.orphan = true;
    applyProductRow(p, r, rowNo);

    if (parentLike) {
      isParent.add(key);
      continue; // parent rows carry product data only; variants come from the children
    }
    const hasVariantData = !merging || sku !== "" || slots.some((s) => s.value(r, {}).trim() !== "");
    if (hasVariantData) p.variants.push(buildVariant(r, rowNo, {}, p));
  }

  // ---------- finish: options, sale prices, handles
  const usedHandles = new Set<string>();
  for (const p of products.values()) if (p.handle) usedHandles.add(p.handle);
  const out: ProductDraft[] = [];

  for (const p of products.values()) {
    if (p.title === null && p.variants.length === 0 && p.rows.length === 0) continue;
    if (isParent.has(p.key) && (children.get(p.key)?.length ?? 0) === 0) {
      p.parentWithoutChildren = true;
      stats.parentsWithoutChildren++;
    }
    const names = slotNames.get(p) ?? [];
    const keep = slots.map((_, i) => p.variants.some((v) => (optionRows.get(v)?.[i] ?? "") !== ""));
    p.optionNames = slots.flatMap((_, i) => (keep[i] ? [names[i] || `Option ${i + 1}`] : []));
    // readable values (e.g. "Grey" instead of "#5E5855,#CECBC2") only where they keep every variant distinct
    const useAlt = slots.map((s, i) => {
      if (!keep[i] || !s.alt) return false;
      const alts = p.variants.map((v) => optionAlt.get(v)?.[i] ?? "");
      if (alts.some((a) => a === "")) return false;
      const key = (pick: (v: VariantDraft, n: number) => string) => p.variants.map((v) => slots.map((_, n) => (keep[n] ? pick(v, n) : "")).join("\u0000")).map((k) => k.toLowerCase());
      const before = new Set(key((v, n) => optionRows.get(v)?.[n] ?? "")).size;
      const after = new Set(key((v, n) => (n === i ? optionAlt.get(v)?.[n] ?? "" : optionRows.get(v)?.[n] ?? ""))).size;
      return after >= before;
    });
    slots.forEach((s, i) => {
      if (keep[i] && s.auto) usedAuto.add(names[i] || s.name({} as RowReader));
    });
    for (const v of p.variants) {
      const raw = optionRows.get(v) ?? [];
      v.options = slots.flatMap((_, i) => (keep[i] ? [(useAlt[i] ? optionAlt.get(v)?.[i] : raw[i]) ?? ""] : []));
      const s = sales.get(v);
      if (s) {
        const sale = toMoney(s.price);
        const from = s.from ? toIsoDate(s.from, true) : undefined;
        const to = s.to ? toIsoDate(s.to, true) : undefined;
        const started = from === undefined || from === null || Date.parse(from) <= cfg.now;
        const open = to === undefined || to === null || Date.parse(to) >= cfg.now;
        if (sale === null || sale === undefined) {
          v.bad["structure.specialPrice"] = s.price;
        } else if (v.price && Number(sale) < Number(v.price) && started && open) {
          v.compareAtPrice = v.compareAtPrice ?? v.price;
          v.price = sale;
          v.saleApplied = true;
          stats.salePricesApplied++;
        } else {
          stats.salePricesSkipped++;
        }
      }
    }
    // a parent without children still sells as one product
    if (p.variants.length === 0) p.variants.push(emptyVariant(p.rows[0] ?? 0));

    if (!p.handle) {
      const base = slugify(p.title ?? "") || slugify(p.variants[0]?.sku ?? "") || "product";
      let h = base;
      for (let i = 2; usedHandles.has(h); i++) h = `${base}-${i}`;
      usedHandles.add(h);
      p.handle = h;
      p.handleGenerated = true;
    }
    if (p.media.length > MAX_MEDIA) {
      // keep the images variants point at first, then the rest in their original order
      const wanted = new Set(p.variants.map((v) => v.image).filter((x): x is string => !!x));
      const keepSrc = new Set([...p.media.filter((m) => wanted.has(m.src)), ...p.media.filter((m) => !wanted.has(m.src))].slice(0, MAX_MEDIA).map((m) => m.src));
      p.mediaTruncated = p.media.length - MAX_MEDIA;
      p.media = p.media.filter((m) => keepSrc.has(m.src));
    }
    stats.variants += p.variants.length;
    stats.images += p.media.length;
    out.push(p);
  }
  stats.products = out.length;
  stats.autoOptions = [...usedAuto];
  stats.skippedType = [...skippedTypes].map(([type, count]) => ({ type, count }));
  return { products: out, stats };
}
