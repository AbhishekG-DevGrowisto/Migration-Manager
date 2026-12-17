/**
 * Catalog of the places a source column can go. Modelled on Shopify's product CSV /
 * Admin API product + variant + media inputs. "structure" fields are not Shopify
 * fields at all: they describe how the source organises its data (parent/child rows,
 * packed key=value lists, sale prices) and are consumed by later transformation steps.
 */

export const FIELD_LEVELS = ["product", "seo", "variant", "inventory", "option", "media", "structure"] as const;
export type FieldLevel = (typeof FIELD_LEVELS)[number];

export const LEVEL_LABELS: Record<FieldLevel, string> = {
  product: "Product",
  seo: "SEO",
  variant: "Variant",
  inventory: "Inventory",
  option: "Options (variant axes)",
  media: "Media",
  structure: "Source structure (needs transformation)",
};

export type FieldValueType = "text" | "html" | "number" | "boolean" | "url" | "list" | "date" | "enum" | "structured";

export interface ShopifyField {
  id: string;
  label: string;
  level: FieldLevel;
  valueType: FieldValueType;
  description: string;
  /** several source columns may feed this field (e.g. tags, extra images) */
  multi?: boolean;
  /** an import cannot be built without it */
  required?: boolean;
}

const f = (
  id: string,
  label: string,
  level: FieldLevel,
  valueType: FieldValueType,
  description: string,
  extra: Partial<Pick<ShopifyField, "multi" | "required">> = {},
): ShopifyField => ({ id, label, level, valueType, description, ...extra });

export const SHOPIFY_FIELDS: ShopifyField[] = [
  f("product.title", "Title", "product", "text", "Product title shown in the store.", { required: true }),
  f("product.handle", "Handle (URL slug)", "product", "text", "Unique URL handle. Also groups several rows into one product."),
  f("product.descriptionHtml", "Description (HTML)", "product", "html", "Main product description."),
  f("product.vendor", "Vendor", "product", "text", "Brand or manufacturer."),
  f("product.productType", "Product type", "product", "text", "Free-text merchandising type."),
  f("product.category", "Product category (taxonomy)", "product", "text", "Shopify standard product taxonomy category."),
  f("product.collections", "Collections (from category paths)", "product", "list", "Category names/paths that become collection membership."),
  f("product.tags", "Tags", "product", "list", "Comma separated tags.", { multi: true }),
  f("product.status", "Status (active/draft/archived)", "product", "enum", "Whether the product is live."),
  f("product.published", "Published on Online Store", "product", "boolean", "Sales channel publication flag."),
  f("product.giftCard", "Is gift card", "product", "boolean", "Marks the product as a gift card."),

  f("seo.title", "SEO title", "seo", "text", "Search engine page title."),
  f("seo.description", "SEO description", "seo", "text", "Search engine meta description."),

  f("variant.sku", "Variant SKU", "variant", "text", "Stock keeping unit.", { required: true }),
  f("variant.price", "Variant price", "variant", "number", "Selling price."),
  f("variant.compareAtPrice", "Compare-at price", "variant", "number", "Original price shown struck through."),
  f("variant.cost", "Cost per item", "variant", "number", "Unit cost."),
  f("variant.barcode", "Barcode (GTIN/EAN/UPC)", "variant", "text", "Barcode."),
  f("variant.weight", "Weight", "variant", "number", "Shipping weight."),
  f("variant.weightUnit", "Weight unit", "variant", "enum", "kg, g, lb or oz."),
  f("variant.countryOfOrigin", "Country/region of origin", "variant", "text", "Where the item was made (Shipping section). Stored as a country code."),
  f("variant.hsCode", "HS (tariff) code", "variant", "text", "Harmonized System code for customs."),
  f("variant.requiresShipping", "Requires shipping", "variant", "boolean", "Physical product flag."),
  f("variant.taxable", "Charge tax", "variant", "boolean", "Whether tax is charged."),
  f("variant.inventoryPolicy", "Continue selling when out of stock", "variant", "enum", "deny or continue."),
  f("variant.image", "Variant image", "variant", "url", "Image shown for this variant."),

  f("inventory.quantity", "Inventory quantity", "inventory", "number", "Units on hand."),
  f("inventory.tracked", "Track inventory", "inventory", "boolean", "Whether Shopify tracks stock."),

  f("option.1.name", "Option 1 name", "option", "text", "Name of the first variant axis (e.g. Size)."),
  f("option.1.value", "Option 1 value", "option", "text", "Value of the first axis (e.g. M)."),
  f("option.2.name", "Option 2 name", "option", "text", "Name of the second variant axis."),
  f("option.2.value", "Option 2 value", "option", "text", "Value of the second axis."),
  f("option.3.name", "Option 3 name", "option", "text", "Name of the third variant axis."),
  f("option.3.value", "Option 3 value", "option", "text", "Value of the third axis."),

  f("media.src", "Main image URL", "media", "url", "Primary product image."),
  f("media.additional", "Additional images", "media", "list", "More image URLs (often comma or pipe separated).", { multi: true }),
  f("media.alt", "Image alt text", "media", "text", "Alt text for the image."),

  f("structure.productType", "Source product type (simple / configurable / bundle...)", "structure", "enum", "Tells parent products from child variants."),
  f("structure.visibility", "Source visibility", "structure", "enum", "Child items are often 'not visible individually'."),
  f("structure.storeView", "Store view / language code", "structure", "text", "Rows with a value are per-store-view overrides, not separate products."),
  f("structure.parentSku", "Parent SKU / ID", "structure", "text", "Links a variation row to its parent product."),
  f("structure.variations", "Variation definitions", "structure", "structured", "Packed list describing a parent's variants (e.g. sku=..,size=..|sku=..)."),
  f("structure.attributesKeyValue", "Packed attributes (key=value list)", "structure", "structured", "Custom attributes packed as key=value pairs."),
  f("structure.associatedSkus", "Associated SKUs (grouped products)", "structure", "list", "SKUs that make up a grouped product."),
  f("structure.relatedSkus", "Related / cross-sell / up-sell SKUs", "structure", "list", "Product recommendation links.", { multi: true }),
  f("structure.specialPrice", "Sale / special price", "structure", "number", "Discounted price; later becomes price with the original as compare-at."),
  f("structure.specialPriceFrom", "Sale price start date", "structure", "date", "When the sale price starts."),
  f("structure.specialPriceTo", "Sale price end date", "structure", "date", "When the sale price ends."),
];

export const FIELD_BY_ID = new Map(SHOPIFY_FIELDS.map((x) => [x.id, x]));

/**
 * Standard fields a single packed attribute may feed (tags and options have their
 * own destinations; media and source-structure fields make no sense for one attribute).
 */
export const ATTRIBUTE_FIELDS = SHOPIFY_FIELDS.filter(
  (x) => ["product", "seo", "variant", "inventory"].includes(x.level) && x.id !== "product.tags",
);
export const ATTRIBUTE_FIELD_IDS = new Set(ATTRIBUTE_FIELDS.map((x) => x.id));

export const TARGET_TYPES =["shopify", "metafield", "ignore", "unassigned"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];
