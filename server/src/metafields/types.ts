/**
 * Shopify metafield types (Admin API "type" names). `list` marks types that also
 * exist as `list.<type>`. Reference types point at other Shopify resources, so
 * their values need ids that only exist after import; metaobject references are
 * configured in the metaobject step.
 */

export type MetafieldCategory = "text" | "number" | "date" | "boolean" | "measurement" | "other" | "reference";

export interface MetafieldType {
  id: string;
  label: string;
  category: MetafieldCategory;
  list: boolean;
  description: string;
}

const t = (id: string, label: string, category: MetafieldCategory, list: boolean, description: string): MetafieldType => ({
  id, label, category, list, description,
});

export const BASE_TYPES: MetafieldType[] = [
  t("single_line_text_field", "Single line text", "text", true, "Short text without line breaks."),
  t("multi_line_text_field", "Multi-line text", "text", false, "Longer text; line breaks allowed. HTML is stored as plain text."),
  t("rich_text_field", "Rich text", "text", false, "Formatted text in Shopify's rich-text JSON format (HTML must be converted)."),
  t("number_integer", "Integer", "number", true, "Whole number."),
  t("number_decimal", "Decimal", "number", true, "Number with decimals."),
  t("boolean", "True / false", "boolean", false, "Yes/no flag."),
  t("date", "Date", "date", true, "ISO 8601 date (YYYY-MM-DD)."),
  t("date_time", "Date and time", "date", true, "ISO 8601 date and time."),
  t("url", "URL", "other", true, "Absolute http(s) URL."),
  t("color", "Color", "other", true, "Hex colour such as #A1B2C3."),
  t("json", "JSON", "other", false, "Any valid JSON value."),
  t("money", "Money", "other", false, "Amount with a currency code."),
  t("rating", "Rating", "measurement", true, "Value on a fixed scale (needs min and max)."),
  t("weight", "Weight", "measurement", true, "Value with a unit (kg, g, lb, oz)."),
  t("dimension", "Dimension", "measurement", true, "Value with a unit (mm, cm, m, in, ft, yd)."),
  t("volume", "Volume", "measurement", true, "Value with a unit (ml, cl, l, m3, us_fl_oz...)."),
  t("product_reference", "Product reference", "reference", true, "Points at a product."),
  t("variant_reference", "Variant reference", "reference", true, "Points at a product variant."),
  t("collection_reference", "Collection reference", "reference", true, "Points at a collection."),
  t("file_reference", "File reference", "reference", true, "Points at an uploaded file or image."),
  t("page_reference", "Page reference", "reference", true, "Points at an online-store page."),
  t("metaobject_reference", "Metaobject reference", "reference", true, "Points at a metaobject entry (set up in the metaobject step)."),
];

export const METAFIELD_TYPES: MetafieldType[] = [
  ...BASE_TYPES,
  ...BASE_TYPES.filter((x) => x.list).map((x) => ({
    ...x,
    id: `list.${x.id}`,
    label: `List of: ${x.label}`,
    list: false,
    description: `Several values. ${x.description}`,
  })),
];

export const TYPE_BY_ID = new Map(METAFIELD_TYPES.map((x) => [x.id, x]));

export const OWNER_TYPES = ["PRODUCT", "VARIANT"] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];

export const DEFAULT_NAMESPACE = "custom";

/** Shopify: namespace 3-255 chars, key 2-64 chars; letters, digits, underscore, hyphen. */
export const NAMESPACE_RE = /^[A-Za-z0-9_-]{3,255}$/;
export const KEY_RE = /^[A-Za-z0-9_-]{2,64}$/;
/** Namespaces Shopify reserves for itself and for apps. */
export const RESERVED_NAMESPACE_RE = /^(shopify|app--|protected)/i;
