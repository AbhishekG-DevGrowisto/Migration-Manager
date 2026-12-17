import { describe, expect, it } from "vitest";
import { analyzeRows, classifyValue, hash32, type Analysis } from "../src/mapping/analyze.js";
import { buildProfile, checkMapping, type MappingState } from "../src/mapping/profile.js";
import { FIELD_BY_ID } from "../src/mapping/shopifyFields.js";
import { buildContext, detectPlatform, norm, suggestMappings, type Suggestion } from "../src/mapping/suggest.js";
import type { Row } from "../src/parsers/types.js";

async function analyze(columns: string[], rows: Row[]): Promise<Analysis> {
  async function* gen() {
    for (const r of rows) yield r;
  }
  return analyzeRows(columns, gen());
}

async function suggest(columns: string[], rows: Row[]) {
  const analysis = await analyze(columns, rows);
  const { platform, evidence } = detectPlatform(columns);
  const ctx = buildContext(analysis.columns, analysis.duplicateColumns, platform);
  const suggestions = suggestMappings(analysis.columns, ctx);
  const by = new Map<string, Suggestion>(suggestions.map((s) => [s.column, s]));
  return { analysis, platform, evidence, suggestions, by };
}

describe("classifyValue", () => {
  it.each([
    ["42", "integer"], ["-7", "integer"], ["19.99", "decimal"], ["1,234.50", "decimal"], ["true", "boolean"], ["No", "boolean"],
    ["2026-09-10 10:48:18", "date"], ["2026-09-10", "date"], ["10/09/2026", "date"],
    ["https://x.com/a.jpg", "url"], ["/a/b/c.jpg", "url"], ["<p>Hello</p>", "html"],
    ['{"a":1}', "json"], ["[1,2]", "json"], ["color=Red,size=M", "keyvalue"], ["Just words", "text"],
    ["00123", "text"], ["{not json", "text"],
  ])("%s -> %s", (value, expected) => {
    expect(classifyValue(value)).toBe(expected);
  });
});

describe("analyzeRows", () => {
  it("computes fill rate, type, samples, top values and numeric range", async () => {
    const rows: Row[] = [];
    for (let i = 0; i < 100; i++) rows.push({ id: String(i + 1), color: ["Red", "Blue"][i % 2], price: `${10 + i}.50`, note: i < 10 ? "x" : "" });
    const a = await analyze(["id", "color", "price", "note", "ghost"], rows);
    const by = Object.fromEntries(a.columns.map((c) => [c.name, c]));
    expect(a.rowCount).toBe(100);
    expect(by.id).toMatchObject({ type: "integer", unique: true, fillRate: 1, numericMin: 1, numericMax: 100 });
    expect(by.color.topValues).toEqual([{ value: "Red", count: 50 }, { value: "Blue", count: 50 }]);
    expect(by.color.distinct).toBe(2);
    expect(by.price).toMatchObject({ type: "decimal", numericMin: 10.5 });
    expect(by.note).toMatchObject({ nonEmpty: 10, fillRate: 0.1 });
    expect(by.ghost).toMatchObject({ type: "empty", nonEmpty: 0, samples: [] });
    expect(by.id.samples).toHaveLength(5);
  });

  it("keeps leading-zero identifiers as text and detects 0/1 flags as boolean", async () => {
    const a = await analyze(["sku", "flag"], Array.from({ length: 20 }, (_, i) => ({ sku: String(i).padStart(6, "0"), flag: String(i % 2) })));
    expect(a.columns[0].type).toBe("text");
    expect(a.columns[1].type).toBe("boolean");
  });

  it("estimates large distinct counts within a few percent without storing the values", async () => {
    const n = 30_000;
    const rows: Row[] = Array.from({ length: n }, (_, i) => ({ sku: `SKU-${i}`, grp: `g${i % 500}` }));
    const a = await analyze(["sku", "grp"], rows);
    const sku = a.columns[0];
    expect(Math.abs(sku.distinct - n) / n).toBeLessThan(0.05);
    expect(sku.unique).toBe(true);
    expect(sku.topValues).toBeNull();
    const grp = a.columns[1];
    expect(Math.abs(grp.distinct - 500) / 500).toBeLessThan(0.05);
    expect(grp.unique).toBe(false);
  });

  it("counts key-like columns exactly so a 2% duplicate rate is not called unique", async () => {
    const rows: Row[] = Array.from({ length: 5000 }, (_, i) => ({ sku: `S${i < 4900 ? i : i - 100}`, other: `S${i < 4900 ? i : i - 100}x` }));
    const a = await analyze(["sku", "other"], rows);
    expect(a.columns[0]).toMatchObject({ distinct: 4900, distinctExact: true, unique: false });
    expect(a.columns[1].distinctExact).toBe(false); // not key-like: estimated
    const clean = await analyze(["SKU"], Array.from({ length: 3000 }, (_, i) => ({ SKU: `S${i}` })));
    expect(clean.columns[0]).toMatchObject({ distinct: 3000, distinctExact: true, unique: true });
  });

  it("finds columns that are identical on every row", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ a: `img${i}.jpg`, b: `img${i}.jpg`, c: `img${i}.jpg`, d: `other${i}` }));
    const a = await analyze(["a", "b", "c", "d"], rows);
    expect(a.duplicateColumns).toEqual([["a", "b", "c"]]);
  });

  it("is stable: same hash for same input", () => {
    expect(hash32("hello")).toBe(hash32("hello"));
    expect(hash32("hello")).not.toBe(hash32("hellp"));
  });
});

describe("norm / detectPlatform", () => {
  it("normalises headers", () => {
    expect(norm("Body (HTML)")).toBe("body html");
    expect(norm("Variant_SKU")).toBe("variant sku");
    expect(norm("Option 1 Name")).toBe("option1 name");
    expect(norm("Attribute 1 value(s)")).toBe("attribute 1 values");
  });
  it("recognises the three platforms and falls back to unknown", () => {
    expect(detectPlatform(["sku", "attribute_set_code", "product_websites", "store_view_code"]).platform).toBe("magento");
    expect(detectPlatform(["Handle", "Title", "Variant SKU"]).platform).toBe("shopify");
    expect(detectPlatform(["Type", "SKU", "Name", "Regular price", "Sale price"]).platform).toBe("woocommerce");
    expect(detectPlatform(["a", "b"]).platform).toBe("unknown");
  });
});

// The real column names of a Magento 2 product export (names only; the values are synthetic).
const MAGENTO_COLUMNS = ["sku","store_view_code","attribute_set_code","product_type","categories","product_websites","name","description","short_description","weight","product_online","tax_class_name","visibility","price","special_price","special_price_from_date","special_price_to_date","url_key","meta_title","meta_keywords","meta_description","base_image","base_image_label","small_image","small_image_label","thumbnail_image","thumbnail_image_label","swatch_image","swatch_image_label","created_at","updated_at","new_from_date","new_to_date","display_product_options_in","map_price","msrp_price","map_enabled","gift_message_available","custom_design","custom_design_from","custom_design_to","custom_layout_update","page_layout","product_options_container","msrp_display_actual_price_type","country_of_manufacture","additional_attributes","qty","out_of_stock_qty","use_config_min_qty","is_qty_decimal","allow_backorders","use_config_backorders","min_cart_qty","use_config_min_sale_qty","max_cart_qty","use_config_max_sale_qty","is_in_stock","notify_on_stock_below","use_config_notify_stock_qty","manage_stock","use_config_manage_stock","use_config_qty_increments","qty_increments","use_config_enable_qty_inc","enable_qty_increments","is_decimal_divided","website_id","related_skus","related_position","crosssell_skus","crosssell_position","upsell_skus","upsell_position","additional_images","additional_image_labels","hide_from_product_page","custom_options","bundle_price_type","bundle_sku_type","bundle_price_view","bundle_weight_type","bundle_values","bundle_shipment_type","associated_skus","downloadable_links","downloadable_samples","configurable_variations","configurable_variation_labels"];

function magentoRows(): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < 40; i++) {
    const configurable = i % 5 === 0;
    const base: Row = Object.fromEntries(MAGENTO_COLUMNS.map((c) => [c, ""]));
    Object.assign(base, {
      sku: configurable ? `P${i}` : `P${i - (i % 5)}-${i % 5}`,
      attribute_set_code: "Default", product_websites: "base", product_type: configurable ? "configurable" : "simple",
      categories: "Default Category/Men/Tops", name: `Shirt ${i}`, description: "<p>Nice</p>", short_description: "Nice",
      weight: "0.5", product_online: "1", tax_class_name: "Taxable Goods", visibility: configurable ? "Catalog, Search" : "Not Visible Individually",
      price: `${20 + i}.00`, special_price: i % 4 === 0 ? "15.00" : "", url_key: `shirt-${i}`, meta_title: `Shirt ${i}`, meta_description: "Buy",
      base_image: `/s/h/shirt${i}.jpg`, base_image_label: `Shirt ${i}`, small_image: `/s/h/shirt${i}.jpg`, thumbnail_image: `/s/h/shirt${i}.jpg`,
      additional_images: `/s/h/a${i}.jpg,/s/h/b${i}.jpg`, created_at: "2026-01-01 10:00:00", country_of_manufacture: ["US", "IN", "CN"][i % 3],
      additional_attributes: "color=Red,size=M", qty: String(i * 3), is_in_stock: "1", manage_stock: "1", use_config_min_qty: "1",
      use_config_backorders: "1", allow_backorders: "0", website_id: "0", msrp_price: "30.00", related_skus: "P1,P2",
    });
    if (configurable) base.configurable_variations = `sku=P${i}-1,size=M|sku=P${i}-2,size=L`;
    rows.push(base);
  }
  return rows;
}

describe("suggestMappings: Magento 2 export", () => {
  it("maps core fields with high confidence and understands the structure columns", async () => {
    const { platform, by } = await suggest(MAGENTO_COLUMNS, magentoRows());
    expect(platform).toBe("magento");
    const expectMap = (col: string, field: string) => {
      expect(by.get(col), col).toMatchObject({ targetType: "shopify", targetField: field });
    };
    expectMap("sku", "variant.sku");
    expectMap("name", "product.title");
    expectMap("description", "product.descriptionHtml");
    expectMap("url_key", "product.handle");
    expectMap("price", "variant.price");
    expectMap("weight", "variant.weight");
    expectMap("categories", "product.collections");
    expectMap("meta_title", "seo.title");
    expectMap("meta_description", "seo.description");
    expectMap("base_image", "media.src");
    expectMap("base_image_label", "media.alt");
    expectMap("additional_images", "media.additional");
    expectMap("qty", "inventory.quantity");
    expectMap("product_online", "product.status");
    expectMap("tax_class_name", "variant.taxable");
    expectMap("allow_backorders", "variant.inventoryPolicy");
    // structure: the source's own organisation, kept for later transformation
    expectMap("product_type", "structure.productType");
    expectMap("visibility", "structure.visibility");
    expectMap("special_price", "structure.specialPrice");
    expectMap("additional_attributes", "structure.attributesKeyValue");
    expectMap("configurable_variations", "structure.variations");
    expectMap("related_skus", "structure.relatedSkus");
    expect(by.get("sku")?.confidence).toBe("high");
    expect(by.get("price")?.confidence).toBe("high");
  });

  it("ignores empty columns, config flags, system fields and alternate image roles, but only suggests it", async () => {
    const { by } = await suggest(MAGENTO_COLUMNS, magentoRows());
    for (const c of ["bundle_values", "downloadable_links", "custom_options"]) expect(by.get(c)?.targetType, c).toMatch(/ignore|unassigned/);
    expect(by.get("bundle_values")).toMatchObject({ targetType: "ignore", confidence: "high" }); // empty
    for (const c of ["use_config_min_qty", "use_config_backorders", "created_at", "website_id", "attribute_set_code", "product_websites", "is_in_stock"]) {
      expect(by.get(c), c).toMatchObject({ targetType: "ignore" });
    }
    expect(by.get("small_image")?.targetType).toBe("ignore");
    expect(by.get("thumbnail_image")?.targetType).toBe("ignore");
  });

  it("never turns unknown columns into metafields on its own", async () => {
    const { suggestions, by } = await suggest(MAGENTO_COLUMNS, magentoRows());
    expect(suggestions.filter((s) => s.targetType === "metafield")).toEqual([]);
    // country of manufacture has a standard home: Shipping -> Country/region of origin
    expect(by.get("country_of_manufacture")).toMatchObject({ targetType: "shopify", targetField: "variant.countryOfOrigin" });
    expect(by.get("short_description")).toMatchObject({ targetType: "unassigned" });
    expect(by.get("short_description")?.reason).toMatch(/no short description/i);
    expect(by.get("msrp_price")?.targetType).toBe("unassigned");
  });

  it("covers every column exactly once", async () => {
    const { suggestions } = await suggest(MAGENTO_COLUMNS, magentoRows());
    expect(suggestions.map((s) => s.column).sort()).toEqual([...MAGENTO_COLUMNS].sort());
  });

  it("only uses field ids that exist in the catalog", async () => {
    const { suggestions } = await suggest(MAGENTO_COLUMNS, magentoRows());
    for (const s of suggestions) if (s.targetType === "shopify") expect(FIELD_BY_ID.has(s.targetField!), s.column).toBe(true);
  });

  it("builds a profile that flags the parent/child structure and packed columns", async () => {
    const { analysis, suggestions, platform, evidence } = await suggest(MAGENTO_COLUMNS, magentoRows());
    const states: MappingState[] = suggestions.map((s) => ({ column: s.column, targetType: s.targetType, targetField: s.targetField, status: "SUGGESTED" }));
    const profile = buildProfile(analysis, states, platform, evidence);
    expect(profile.platform).toBe("magento");
    expect(profile.hasVariantStructure).toBe(true);
    expect(profile.productTypes?.map((t) => t.value).sort()).toEqual(["configurable", "simple"]);
    expect(profile.keyColumn?.column).toBe("url_key");
    expect(profile.signals.join(" ")).toMatch(/configurable_variations/);
    expect(profile.signals.join(" ")).toMatch(/additional_attributes/);
    const issues = checkMapping(analysis, states, profile);
    const codes = issues.map((i) => i.code);
    expect(codes).not.toContain("NO_TITLE");
    expect(codes).toContain("NEEDS_TRANSFORM");
    expect(codes).toContain("UNASSIGNED_WITH_DATA");
    expect(codes).toContain("UNREVIEWED");
  });
});

describe("suggestMappings: Shopify and WooCommerce exports", () => {
  const SHOPIFY = ["Handle", "Title", "Body (HTML)", "Vendor", "Product Category", "Type", "Tags", "Published", "Option1 Name", "Option1 Value", "Variant SKU", "Variant Grams", "Variant Inventory Tracker", "Variant Inventory Qty", "Variant Inventory Policy", "Variant Price", "Variant Compare At Price", "Variant Requires Shipping", "Variant Taxable", "Variant Barcode", "Image Src", "Image Position", "Image Alt Text", "Gift Card", "SEO Title", "SEO Description", "Variant Image", "Status"];

  it("maps Shopify's own CSV one-to-one", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => Object.fromEntries(SHOPIFY.map((c) => [c, c.includes("Price") || c.includes("Qty") || c.includes("Grams") ? String(i + 1) : c === "Published" || c.includes("Requires") || c.includes("Taxable") || c === "Gift Card" ? "TRUE" : c.includes("Image Src") || c === "Variant Image" ? `https://x.com/${i}.jpg` : `v${i}`])));
    const { platform, by } = await suggest(SHOPIFY, rows);
    expect(platform).toBe("shopify");
    const want: Record<string, string> = {
      Handle: "product.handle", Title: "product.title", "Body (HTML)": "product.descriptionHtml", Vendor: "product.vendor",
      "Product Category": "product.category", Type: "product.productType", Tags: "product.tags", Published: "product.published",
      "Option1 Name": "option.1.name", "Option1 Value": "option.1.value", "Variant SKU": "variant.sku", "Variant Grams": "variant.weight",
      "Variant Inventory Tracker": "inventory.tracked", "Variant Inventory Qty": "inventory.quantity", "Variant Inventory Policy": "variant.inventoryPolicy",
      "Variant Price": "variant.price", "Variant Compare At Price": "variant.compareAtPrice", "Variant Requires Shipping": "variant.requiresShipping",
      "Variant Taxable": "variant.taxable", "Variant Barcode": "variant.barcode", "Image Src": "media.src", "Image Alt Text": "media.alt",
      "Gift Card": "product.giftCard", "SEO Title": "seo.title", "SEO Description": "seo.description", "Variant Image": "variant.image", Status: "product.status",
    };
    for (const [col, field] of Object.entries(want)) expect(by.get(col), col).toMatchObject({ targetType: "shopify", targetField: field });
    expect(by.get("Variant Grams")?.config).toEqual({ unit: "g" });
  });

  it("maps a WooCommerce export, treating sale price as structure and 'Type' as the source type", async () => {
    const cols = ["ID", "Type", "SKU", "Name", "Published", "Short description", "Description", "Tax status", "In stock?", "Stock", "Backorders allowed?", "Weight (kg)", "Regular price", "Sale price", "Categories", "Tags", "Images", "Parent", "Attribute 1 name", "Attribute 1 value(s)"];
    const rows = Array.from({ length: 8 }, (_, i) => ({ ID: String(i + 1), Type: i % 2 ? "variation" : "variable", SKU: `S${i}`, Name: `N${i}`, Published: "1", "Short description": "s", Description: "<p>d</p>", "Tax status": "taxable", "In stock?": "1", Stock: String(i), "Backorders allowed?": "0", "Weight (kg)": "1.2", "Regular price": "10.00", "Sale price": i % 2 ? "8.00" : "", Categories: "A > B", Tags: "x, y", Images: `https://x.com/${i}.jpg, https://x.com/${i}b.jpg`, Parent: i % 2 ? `id:${i}` : "", "Attribute 1 name": "Size", "Attribute 1 value(s)": "S, M" }));
    const { platform, by } = await suggest(cols, rows);
    expect(platform).toBe("woocommerce");
    expect(by.get("Type")).toMatchObject({ targetField: "structure.productType" });
    expect(by.get("Regular price")).toMatchObject({ targetField: "variant.price" });
    expect(by.get("Sale price")).toMatchObject({ targetField: "structure.specialPrice" });
    expect(by.get("Parent")).toMatchObject({ targetField: "structure.parentSku" });
    expect(by.get("Attribute 1 name")).toMatchObject({ targetField: "option.1.name" });
    expect(by.get("Attribute 1 value(s)")).toMatchObject({ targetField: "option.1.value" });
    expect(by.get("Weight (kg)")).toMatchObject({ targetField: "variant.weight", config: { unit: "kg" } });
    expect(by.get("Images")).toMatchObject({ targetField: "media.additional" });
  });
});

describe("suggestMappings: content checks and conflicts", () => {
  it("downgrades a name match whose values do not fit the field", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ price: i % 2 ? "call us" : "ask", name: `n${i}` }));
    const { by } = await suggest(["price", "name"], rows);
    expect(by.get("price")).toMatchObject({ targetField: "variant.price", confidence: "low" });
    expect(by.get("price")?.reason).toMatch(/do not look numeric/);
  });

  it("lets only one column feed a single-use field", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ price: `${i}.00`, "Variant Price": `${i}.50`, name: `n${i}` }));
    const { suggestions } = await suggest(["price", "Variant Price", "name"], rows);
    const priced = suggestions.filter((s) => s.targetField === "variant.price");
    expect(priced).toHaveLength(1);
    const loser = suggestions.find((s) => s.targetType === "unassigned");
    expect(loser?.reason).toMatch(/better match/);
  });

  it("lets multi-use fields (tags, extra images) take several columns", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ tags: "a", tag: "b", name: `n${i}` + i }));
    const { suggestions } = await suggest(["tags", "tag", "name"], rows);
    expect(suggestions.filter((s) => s.targetField === "product.tags")).toHaveLength(2);
  });

  it("flags constant columns and exact duplicate columns as ignorable (never silently)", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ foo: "same", bar: `v${i}`, baz: `v${i}`, name: `n${i}` }));
    const { by } = await suggest(["foo", "bar", "baz", "name"], rows);
    expect(by.get("foo")).toMatchObject({ targetType: "ignore", confidence: "low" });
    expect(by.get("baz")).toMatchObject({ targetType: "ignore" });
    expect(by.get("baz")?.reason).toMatch(/Identical to "bar"/);
    expect(by.get("bar")?.targetType).toBe("unassigned");
  });

  it("offers variant-axis columns (size, color) as low-confidence option values", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ name: `n${i}`, Color: ["Red", "Blue", "Green"][i % 3], Size: ["S", "M"][i % 2] }));
    const { by } = await suggest(["name", "Color", "Size"], rows);
    expect(by.get("Color")).toMatchObject({ targetField: "option.1.value", confidence: "low" });
    expect(by.get("Size")).toMatchObject({ targetField: "option.2.value", confidence: "low" });
  });
});

describe("checkMapping", () => {
  it("errors when no title is mapped and warns about missing SKU / price", async () => {
    const { analysis, platform, evidence } = await suggest(["a", "b"], [{ a: "x1", b: "y1" }, { a: "x2", b: "y2" }]);
    const states: MappingState[] = [
      { column: "a", targetType: "unassigned", targetField: null, status: "SUGGESTED" },
      { column: "b", targetType: "ignore", targetField: null, status: "APPROVED" },
    ];
    const profile = buildProfile(analysis, states, platform, evidence);
    const codes = checkMapping(analysis, states, profile).map((i) => `${i.level}:${i.code}`);
    expect(codes).toEqual(expect.arrayContaining(["error:NO_TITLE", "warning:NO_SKU", "warning:NO_PRICE", "warning:UNASSIGNED_WITH_DATA", "info:UNREVIEWED"]));
  });

  it("warns when two columns are mapped to the same single-use field", async () => {
    const { analysis, platform, evidence } = await suggest(["p1", "p2", "t"], [{ p1: "1", p2: "2", t: "a" }, { p1: "3", p2: "4", t: "b" }]);
    const states: MappingState[] = [
      { column: "p1", targetType: "shopify", targetField: "variant.price", status: "APPROVED" },
      { column: "p2", targetType: "shopify", targetField: "variant.price", status: "APPROVED" },
      { column: "t", targetType: "shopify", targetField: "product.title", status: "APPROVED" },
    ];
    const issues = checkMapping(analysis, states, buildProfile(analysis, states, platform, evidence));
    expect(issues.find((i) => i.code === "DUPLICATE_TARGET")?.columns).toEqual(["p1", "p2"]);
    expect(issues.some((i) => i.code === "NO_TITLE")).toBe(false);
  });
});
