import type { ColumnStats } from "../mapping/analyze.js";
import type { Confidence } from "../mapping/suggest.js";
import { TYPE_BY_ID } from "./types.js";

/** "Country of Manufacture" / "country-of-manufacture" -> "country_of_manufacture" (2-64 chars) */
export function slugKey(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64)
    .replace(/_+$/g, "");
  if (s.length < 2) s = s ? `${s}_field` : "field";
  return s;
}

/** "country_of_manufacture" -> "Country of manufacture" */
export function humanize(name: string): string {
  const words = name.replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return "Field";
  return (words[0].toUpperCase() + words.slice(1)).slice(0, 255);
}

/** Picks a free key by appending _2, _3... (`used` holds keys already taken in the same owner + namespace). */
export function uniqueKey(base: string, used: Set<string>): string {
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const suffix = `_${i}`;
    const candidate = base.slice(0, 64 - suffix.length) + suffix;
    if (!used.has(candidate)) return candidate;
  }
}

export const DESTINATIONS = ["metafield", "tag", "field", "option"] as const;
export type Destination = (typeof DESTINATIONS)[number];

export interface DestinationRecommendation {
  destination: Destination;
  /** catalog id when destination = field */
  targetField: string | null;
  config: Record<string, string> | null;
  confidence: Confidence;
  reason: string;
}

const RE_BARCODE = /^(gtin|ean|upc|isbn|barcode)(_?\d*)$|_(gtin|ean|upc|barcode)$/;
const RE_COST = /^(cost|cost_price|unit_cost|cost_per_item|purchase_price)$/;
const RE_VENDOR = /^(brand|brand_name|manufacturer|vendor)$/;
const RE_PRODUCT_TYPE = /^(product_type(_filter)?|item_type)$/;
const RE_CATEGORY = /^(product_)?categor(y|ies)$/;
const RE_ORIGIN = /^country_of_(manufacture|origin)$/;
const RE_HS = /^(hs|hts)(_tariff)?_code$/;
/** flags that describe how the old store behaved, not the product */
const RE_SETTING = /(^|_)(sitemap|rma|allowed|exclude|excluded|enable|enabled|disable|disabled|config|visible|visibility|status|google|feed|index|noindex)(_|$)/;
/** flags shoppers see as a badge or use as a filter */
const RE_BADGE = /(best_?seller|^new$|newest|new_arrival|sale|featured|recommend|exclusive|limited|trending|clearance|popular|^hot$|eco|sustainab|organic|vegan|premium|online_only|gift|performance|award|staff_pick)/;
const RE_TEST = /^test(_|$)|_test$/;

/**
 * Where a packed attribute belongs in Shopify's product admin. Returns null when
 * it has no standard home, i.e. it is a metafield candidate.
 */
export function recommendDestination(s: ColumnStats, isVariantAxis: boolean): DestinationRecommendation | null {
  const n = slugKey(s.name);
  const numeric = (s.type === "integer" || s.type === "decimal") && s.typeShare >= 0.9;
  const field = (targetField: string, confidence: Confidence, reason: string): DestinationRecommendation => ({
    destination: "field", targetField, config: null, confidence, reason,
  });

  if (isVariantAxis) {
    return {
      destination: "option", targetField: null, config: { optionName: humanize(s.name) }, confidence: "high",
      reason: "The source builds its variants from this attribute, so it is a product option (Variants section).",
    };
  }
  if (RE_TEST.test(n)) {
    return { destination: "metafield", targetField: null, config: null, confidence: "low", reason: "Looks like test data rather than product information." };
  }
  if (RE_BARCODE.test(n)) return field("variant.barcode", "high", "Barcode / GTIN: goes in the variant's Barcode field (Inventory section).");
  if (RE_COST.test(n) && numeric) return field("variant.cost", "high", "Unit cost: goes in Cost per item (Pricing section).");
  if (RE_VENDOR.test(n)) return field("product.vendor", "high", "Brand: goes in Vendor (Product organization).");
  if (RE_PRODUCT_TYPE.test(n)) return field("product.productType", "medium", "Merchandising type: goes in Product type (Product organization).");
  if (RE_CATEGORY.test(n)) {
    return field("product.category", "medium", "Shopify's Category is a fixed taxonomy, so these values must be matched to it. A product tag is the simpler alternative.");
  }
  if (RE_ORIGIN.test(n)) return field("variant.countryOfOrigin", "medium", "Goes in Country/region of origin (Shipping section); names are converted to country codes.");
  if (RE_HS.test(n)) return field("variant.hsCode", "high", "Customs code: goes in HS code (Shipping section).");

  if (s.type === "boolean" && s.nonEmpty > 0) {
    if (RE_SETTING.test(n)) {
      return { destination: "metafield", targetField: null, config: null, confidence: "low", reason: "Looks like a setting of the old store rather than product information. Usually excluded." };
    }
    const badge = RE_BADGE.test(n);
    return {
      destination: "tag", targetField: null, config: { tagMode: "flag", tag: humanize(s.name) }, confidence: badge ? "high" : "medium",
      reason: `Yes/No flag${badge ? " used as a badge" : ""}: products where it is Yes get the tag "${humanize(s.name)}" (Product organization → Tags).`,
    };
  }
  return null;
}

const YES = /^(yes|true|1|y)$/i;
/** Does the data fit a non-metafield destination? */
export function destinationWarning(s: ColumnStats, destination: Destination, targetField: string | null, config: Record<string, string> | null): string | null {
  if (s.nonEmpty === 0) return null;
  if (destination === "tag") {
    if ((config?.tagMode ?? "flag") === "flag") {
      const yesNo = s.type === "boolean" || s.samples.every((v) => YES.test(v) || /^(no|false|0|n)$/i.test(v));
      if (!yesNo) return 'Values are not Yes/No. Use "one tag per value" instead, or every non-empty value will be ignored.';
      // the samples hold every distinct value when there are this few
      if (s.distinctExact && s.distinct <= s.samples.length && !s.samples.some((v) => YES.test(v))) {
        return "No row in this file has this set to Yes, so the tag would never be added.";
      }
      return null;
    }
    if (s.distinct > 250) return `This would create about ${s.distinct.toLocaleString("en-US")} different tags.`;
    if (s.maxLength > 255) return "Some values are longer than 255 characters, the limit for a tag.";
    return null;
  }
  if (destination === "field") {
    const numeric = (s.type === "integer" || s.type === "decimal") && s.typeShare >= 0.9;
    if ((targetField === "variant.cost" || targetField === "variant.price" || targetField === "variant.compareAtPrice" || targetField === "variant.weight" || targetField === "inventory.quantity") && !numeric) {
      return `Values are not all numbers (mostly ${s.type}).`;
    }
    if (targetField === "product.category") return "Values must be matched to Shopify's category taxonomy before import.";
    return null;
  }
  if (destination === "option" && s.distinct > 100) return `${s.distinct.toLocaleString("en-US")} different values is a lot for one option.`;
  return null;
}

export interface TypeRecommendation {
  type: string;
  confidence: Confidence;
  reason: string;
}

const RE_HEX = /^#[0-9a-f]{6}$/i;
const RE_HTTP = /^https?:\/\//i;
const RE_TIME = /\d{1,2}:\d{2}/;
/** names that end in an identifier word: gtin, ean, upc, style_code, supplier_id ... */
const RE_IDENTIFIER = /(^|[^a-z])(gtin|ean|upc|isbn|asin|mpn|sku|barcode|code|id|number|no)$/;
const pct = (n: number) => `${Math.round(n * 100)}%`;

const textType = (s: ColumnStats) => (s.multiline || s.maxLength > 255 ? "multi_line_text_field" : "single_line_text_field");

/** Recommends a Shopify metafield type from what the values actually look like. */
export function recommendType(s: ColumnStats): TypeRecommendation {
  if (s.nonEmpty === 0) {
    return { type: "single_line_text_field", confidence: "low", reason: "No values to inspect; defaulting to text." };
  }
  const strong = s.typeShare >= 0.9;
  const confidence: Confidence = strong ? "high" : "medium";

  if (s.samples.length > 0 && s.samples.every((v) => RE_HEX.test(v))) {
    return { type: "color", confidence: "medium", reason: "Sample values are hex colours." };
  }
  if (s.pipeShare >= 0.05 && (s.type === "text" || s.type === "keyvalue")) {
    return {
      type: "list.single_line_text_field",
      confidence: "medium",
      reason: `${pct(s.pipeShare)} of values hold several entries separated by "|".`,
    };
  }

  if (RE_IDENTIFIER.test(s.name.toLowerCase()) && (s.type === "integer" || s.type === "text")) {
    return {
      type: "single_line_text_field",
      confidence: "high",
      reason: "Looks like an identifier (code or barcode): kept as text so leading zeros and formatting survive.",
    };
  }

  if (strong) {
    switch (s.type) {
      case "boolean":
        return { type: "boolean", confidence, reason: "Values are a yes/no flag." };
      case "integer":
        if ((s.numericMax ?? 0) > Number.MAX_SAFE_INTEGER) break;
        return { type: "number_integer", confidence, reason: `${pct(s.typeShare)} of values are whole numbers.` };
      case "decimal":
        return { type: "number_decimal", confidence, reason: `${pct(s.typeShare)} of values are numbers.` };
      case "date": {
        const hasTime = s.samples.some((v) => RE_TIME.test(v));
        return {
          type: hasTime ? "date_time" : "date",
          confidence: "medium",
          reason: `Values look like dates${hasTime ? " with a time" : ""}. They must be in ISO 8601 format when imported.`,
        };
      }
      case "url":
        if (s.samples.every((v) => RE_HTTP.test(v))) return { type: "url", confidence, reason: "Values are absolute URLs." };
        return { type: "single_line_text_field", confidence: "medium", reason: "Values are file paths, not absolute URLs, so they are kept as text." };
      case "json":
        return { type: "json", confidence, reason: "Values are valid JSON." };
      case "html":
        return {
          type: "multi_line_text_field",
          confidence: "medium",
          reason: "Values contain HTML. Stored as multi-line text; rich text would need conversion.",
        };
    }
  }

  const type = textType(s);
  const mixed = !strong && s.type !== "text" ? ` Mixed values (${pct(s.typeShare)} look like ${s.type}).` : "";
  return {
    type,
    confidence: mixed ? "medium" : "high",
    reason: `${type === "multi_line_text_field" ? "Long or multi-line text" : "Short text"} (up to ${s.maxLength} characters).${mixed}`,
  };
}

/**
 * Does the data fit a chosen type? Returns a warning when it visibly does not.
 * Types whose values need restructuring (measurements, money, references) get a note instead.
 */
export function typeWarning(s: ColumnStats, typeId: string): string | null {
  const type = TYPE_BY_ID.get(typeId);
  if (!type || s.nonEmpty === 0) return null;
  const base = typeId.replace(/^list\./, "");
  const numeric = (s.type === "integer" || s.type === "decimal") && s.typeShare >= 0.9;

  switch (base) {
    case "number_integer":
      return s.type === "integer" && s.typeShare >= 0.9 ? null : `Values are not all whole numbers (mostly ${s.type}).`;
    case "number_decimal":
      return numeric ? null : `Values are not all numbers (mostly ${s.type}).`;
    case "boolean":
      return s.type === "boolean" ? null : `Values are not a yes/no flag (mostly ${s.type}).`;
    case "date":
    case "date_time":
      return s.type === "date" && s.typeShare >= 0.9 ? null : `Values do not look like dates (mostly ${s.type}).`;
    case "url":
      return s.type === "url" && s.samples.every((v) => RE_HTTP.test(v)) ? null : "Values are not absolute http(s) URLs.";
    case "json":
      return s.type === "json" && s.typeShare >= 0.9 ? null : "Values are not valid JSON.";
    case "color":
      return s.samples.every((v) => RE_HEX.test(v)) ? null : "Values are not single hex colours like #A1B2C3.";
    case "single_line_text_field":
      return s.multiline && !typeId.startsWith("list.") ? "Some values contain line breaks, which single-line text does not allow." : null;
    case "rich_text_field":
      return "Rich text needs Shopify's rich-text JSON; plain text or HTML must be converted first.";
    case "money":
    case "rating":
    case "weight":
    case "dimension":
    case "volume":
      return `${type.label} values need a number plus a unit/scale; these will have to be built from the source value.`;
    default:
      return type.category === "reference" ? "Reference values must point at records that exist in Shopify; they are resolved at import time." : null;
  }
}
