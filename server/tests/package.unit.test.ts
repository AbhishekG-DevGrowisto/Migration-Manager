import { describe, expect, it } from "vitest";
import {
  absolutize, clean, convertMetafield, magentoMediaBase, repairMojibake, slugify, splitList, splitUrls, toBool, toCountryCode, toInventoryPolicy, toIsoDate, toMoney,
  toStatus, toTaxable, toWeightUnit,
} from "../src/package-generator/convert.js";
import { buildDrafts, type BuildConfig } from "../src/package-generator/transform.js";
import { csvCell } from "../src/package-generator/outputs.js";
import { findNearDuplicates } from "../src/validation/rules.js";

describe("converters", () => {
  it("money: strips symbols and separators, keeps two decimals, rejects text", () => {
    expect(toMoney("$1,234.5")).toBe("1234.50");
    expect(toMoney("12,5")).toBe("12.50");
    expect(toMoney("USD 9")).toBe("9.00");
    expect(toMoney("-4")).toBe("-4.00");
    expect(toMoney("1.2345")).toBe("1.2345");
    expect(toMoney("")).toBeUndefined();
    expect(toMoney("abc")).toBeNull();
    expect(toMoney("1.2.3")).toBeNull();
  });

  it("booleans, statuses, policies and units: empty is undefined, unknown is null", () => {
    expect(toBool("Yes")).toBe(true);
    expect(toBool("0")).toBe(false);
    expect(toBool("maybe")).toBeNull();
    expect(toBool("")).toBeUndefined();
    expect(toStatus("Enabled")).toBe("ACTIVE");
    expect(toStatus("0")).toBe("DRAFT");
    expect(toStatus("weird")).toBeNull();
    expect(toInventoryPolicy("2")).toBe("CONTINUE");
    expect(toInventoryPolicy("deny")).toBe("DENY");
    expect(toWeightUnit("LBS")).toBe("POUNDS");
    expect(toWeightUnit("stone")).toBeNull();
  });

  it("dates: ISO, US slash dates and date-times; impossible dates are rejected", () => {
    expect(toIsoDate("2026-03-04", false)).toBe("2026-03-04");
    expect(toIsoDate("3/4/2026", false)).toBe("2026-03-04");
    expect(toIsoDate("25/12/2026", false)).toBe("2026-12-25"); // 25 can only be a day
    expect(toIsoDate("2026-03-04 10:30:00", true)).toBe("2026-03-04T10:30:00Z");
    expect(toIsoDate("2026-13-45", false)).toBeNull();
    expect(toIsoDate("soon", false)).toBeNull();
  });

  it("lists and URLs: commas inside a URL are not separators", () => {
    expect(splitList("a|b|a")).toEqual(["a", "b"]);
    expect(splitList("a; b")).toEqual(["a", "b"]);
    expect(splitList("a,b", [","])).toEqual(["a", "b"]);
    expect(splitUrls("https://x.test/a.jpg,https://x.test/b.jpg")).toEqual(["https://x.test/a.jpg", "https://x.test/b.jpg"]);
    expect(splitUrls("/a/b.jpg|/c.jpg")).toEqual(["/a/b.jpg", "/c.jpg"]);
    expect(splitUrls("https://x.test/img?size=1,2")).toEqual(["https://x.test/img?size=1,2"]);
  });

  it("image paths and handles", () => {
    expect(absolutize("/a/b.jpg", "https://cdn.test/media/")).toBe("https://cdn.test/media/a/b.jpg");
    expect(absolutize("//cdn.test/b.jpg", null)).toBe("https://cdn.test/b.jpg");
    expect(absolutize("https://x.test/b.jpg", "https://cdn.test")).toBe("https://x.test/b.jpg");
    expect(absolutize("/a.jpg", null)).toBe("/a.jpg");
    expect(slugify("Men's Café Shirt (Blue)!")).toBe("mens-cafe-shirt-blue");
    expect(slugify("***")).toBe("");
  });

  it("metafield values follow the type", () => {
    expect(convertMetafield("boolean", "Yes")).toEqual({ value: "true" });
    expect(convertMetafield("boolean", "x").value).toBeNull();
    expect(convertMetafield("number_integer", "12")).toEqual({ value: "12" });
    expect(convertMetafield("number_integer", "1.5").value).toBeNull();
    expect(convertMetafield("date", "3/4/2026")).toEqual({ value: "2026-03-04" });
    expect(convertMetafield("url", "/relative").value).toBeNull();
    expect(convertMetafield("color", "#abcdef")).toEqual({ value: "#ABCDEF" });
    expect(convertMetafield("json", "{broken").value).toBeNull();
    expect(convertMetafield("single_line_text_field", "a\nb").value).toBeNull();
    expect(convertMetafield("list.single_line_text_field", "Golf|Training")).toEqual({ value: '["Golf","Training"]' });
    expect(convertMetafield("list.number_integer", "1|x").value).toBeNull();
    expect(convertMetafield("weight", "5 kg")).toEqual({ value: '{"value":5,"unit":"kg"}' });
    expect(convertMetafield("weight", "5 parsecs").value).toBeNull();
    expect(convertMetafield("product_reference", "x").problem).toMatch(/Shopify ids/);
    expect(JSON.parse(convertMetafield("rich_text_field", "<p>Hi <b>there</b></p>").value!).children[0].children[0].value).toBe("Hi there");
  });

  it("CSV cells quote only when needed", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(0)).toBe("0");
  });
});

describe("Magento export quirks", () => {
  it("repairs text whose UTF-8 bytes were read as Windows-1252, once or twice", () => {
    expect(repairMojibake("MacBook ProÃ‚Â® or similar")).toBe("MacBook Pro® or similar");
    expect(repairMojibake("sleeveÃ¢â‚¬â€\u009dholds up")).toBe("sleeve—holds up"); // em dash, double-encoded (U+009D is invisible)
    expect(repairMojibake("Café and naïve")).toBe("Café and naïve"); // already correct
    expect(repairMojibake("plain text")).toBe("plain text");
    expect(repairMojibake("Ã¿ not valid utf8 Ā")).toBe("Ã¿ not valid utf8 Ā");
  });

  it("country names, tax classes and Magento's status codes", () => {
    expect(toCountryCode("Vietnam")).toBe("VN");
    expect(toCountryCode("united states")).toBe("US");
    expect(toCountryCode("in")).toBe("IN");
    expect(toCountryCode("Atlantis")).toBeNull();
    expect(toTaxable("Taxable Goods")).toBe(true);
    expect(toTaxable("None")).toBe(false);
    expect(toTaxable("Non-Taxable")).toBe(false);
    expect(toStatus("1")).toBe("ACTIVE");
    expect(toStatus("2")).toBe("DRAFT"); // Magento: 2 = Disabled
  });

  const rows = (list: Record<string, string>[]) => () => (async function* () { yield* list; })();
  const cfg = (mappings: [string, string][], extra: Partial<BuildConfig> = {}): BuildConfig => ({
    mappings: mappings.map(([column, field]) => ({ column, field, config: null })),
    defs: [], metaobjects: [], imageBaseUrl: null, now: Date.parse("2026-06-01T00:00:00Z"), ...extra,
  });

  it("every non-empty store-view code, including 'default', is a partial override row", async () => {
    const { products, stats } = await buildDrafts(
      rows([
        { sku: "A", sv: "", name: "Alpha", price: "10" },
        { sku: "A", sv: "default", name: "", price: "" },
        { sku: "A", sv: "en_US", name: "Alpha US", price: "11" },
      ]),
      cfg([["sku", "variant.sku"], ["sv", "structure.storeView"], ["name", "product.title"], ["price", "variant.price"]]),
    );
    expect(stats).toMatchObject({ skippedStoreView: 2, products: 1, variants: 1 });
    expect(products[0].variants[0].price).toBe("10.00");
  });

  const parentRows = (images: number) => {
    const attrs = (extra: string) => `filter_color=Grey,${extra}`;
    const kids = ["a", "b"].map((k) => `sku=C-${k},size=${k === "a" ? "S" : "M"},color=#111111,#222222`).join("|");
    const imgs = Array.from({ length: images }, (_, i) => `/i/${i}.jpg`).join(",");
    return [
      { sku: "P", type: "configurable", name: "Shirt", price: "10", attrs: "", vars: kids, img: "", more: "" },
      { sku: "C-a", type: "simple", name: "Shirt S", price: "10", attrs: attrs("size=S,color=#111111,#222222"), vars: "", img: "/i/main-a.jpg", more: imgs },
      { sku: "C-b", type: "simple", name: "Shirt M", price: "10", attrs: attrs("size=M,color=#111111,#222222"), vars: "", img: "/i/main-b.jpg", more: "" },
    ];
  };
  const parentCfg = () => cfg([["sku", "variant.sku"], ["type", "structure.productType"], ["name", "product.title"], ["price", "variant.price"], ["attrs", "structure.attributesKeyValue"], ["vars", "structure.variations"], ["img", "media.src"], ["more", "media.additional"]]);

  it("variation axes become options, and a readable value replaces a hex list only when it keeps variants distinct", async () => {
    const { products, stats } = await buildDrafts(rows(parentRows(0)), parentCfg());
    expect(stats.autoOptions).toEqual(["Size", "Color"]);
    expect(products).toHaveLength(1);
    // both variants share filter_color "Grey", so the readable name would hide the difference only if sizes matched;
    // sizes differ here, so every combination stays unique and "Grey" is used
    expect(products[0].optionNames).toEqual(["Size", "Color"]);
    expect(products[0].variants.map((v) => v.options)).toEqual([["S", "Grey"], ["M", "Grey"]]);

    const clash = parentRows(0);
    clash[2].attrs = clash[2].attrs.replace("size=M", "size=S"); // not used for options: axes come from the variations string
    const sameSize = (await buildDrafts(rows(clash.map((r) => ({ ...r, vars: r.vars.replace("size=M", "size=S") }))), parentCfg())).products[0];
    // the variants are identical either way; the readable value is no worse, and validation reports the duplicate
    expect(sameSize.variants.map((v) => v.options)).toEqual([["S", "Grey"], ["S", "Grey"]]);
    const shared = parentRows(0);
    shared[1].attrs = shared[1].attrs.replace("filter_color=Grey", "filter_color=Grey");
    // two colourways that share a filter colour: "Grey" would merge them, so the hex values are kept
    const twoTone = parentRows(0).map((r) => ({ ...r, vars: r.vars.replace("size=M,color=#111111,#222222", "size=S,color=#333333") }));
    twoTone[2].attrs = twoTone[2].attrs.replace("size=M", "size=S");
    const kept = (await buildDrafts(rows(twoTone), parentCfg())).products[0];
    expect(kept.variants.map((v) => v.options)).toEqual([["S", "#111111,#222222"], ["S", "#333333"]]);
  });

  it("caps images at 250, keeping variant images first, and records how many were left out", async () => {
    const data = parentRows(300);
    const cfgWithVariantImage = cfg([...parentCfg().mappings.map((m) => [m.column, m.field] as [string, string]), ["img", "variant.image"]]);
    const { products, stats } = await buildDrafts(rows(data), cfgWithVariantImage);
    const p = products[0];
    expect(p.media).toHaveLength(250);
    expect(p.mediaTruncated).toBe(300 + 2 - 250 + 0); // 300 extra + 2 variant images (+ the same path de-duplicated) - 250
    expect(p.variants.map((v) => v.image)).toEqual(["/i/main-a.jpg", "/i/main-b.jpg"]);
    expect(p.media.map((m) => m.src)).toEqual(expect.arrayContaining(["/i/main-a.jpg", "/i/main-b.jpg"]));
    expect(stats.images).toBe(250);
  });
});

describe("near-duplicate values", () => {
  it("finds typos and case/punctuation twins but not different words", () => {
    const pairs = findNearDuplicates(["Polyester Blend", "Polyster Blend", "Cotton", "cotton", "Cotton!", "size_guide_men", "size_guide_women", "Wool"]);
    const flat = pairs.map((p) => p.join(" / "));
    expect(flat).toContain("Polyester Blend / Polyster Blend");
    expect(flat).toContain("Cotton / cotton");
    expect(flat.some((p) => p.includes("size_guide"))).toBe(false);
    expect(flat.some((p) => p.includes("Wool"))).toBe(false);
  });

  it("caps the number of pairs", () => {
    const many = Array.from({ length: 40 }, (_, i) => `value${String.fromCharCode(97 + (i % 26))}${i < 26 ? "" : "x"}`);
    expect(findNearDuplicates(many, 5).length).toBeLessThanOrEqual(5);
  });
});

describe("builder edge cases", () => {
  const cfg = (mappings: [string, string][], extra: Partial<BuildConfig> = {}): BuildConfig => ({
    mappings: mappings.map(([column, field]) => ({ column, field, config: null })),
    defs: [], metaobjects: [], imageBaseUrl: null, now: Date.parse("2026-06-01T00:00:00Z"), ...extra,
  });
  const rows = (list: Record<string, string>[]) => () => (async function* () { yield* list; })();

  it("a child whose parent is missing becomes its own product and is flagged", async () => {
    const { products, stats } = await buildDrafts(
      rows([{ sku: "C-1", parent: "GONE", name: "Child", price: "5" }]),
      cfg([["sku", "variant.sku"], ["parent", "structure.parentSku"], ["name", "product.title"], ["price", "variant.price"]]),
    );
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({ title: "Child", orphan: true });
    expect(stats.orphanVariants).toBe(1);
  });

  it("generates unique handles and keeps explicit ones", async () => {
    const { products } = await buildDrafts(rows([{ name: "Same Name" }, { name: "Same Name" }, { name: "Other", h: "custom-handle" }]), cfg([["name", "product.title"], ["h", "product.handle"]]));
    expect(products.map((p) => [p.handle, p.handleGenerated])).toEqual([["same-name", true], ["same-name-2", true], ["custom-handle", false]]);
  });

  it("sale prices only apply inside their window and when lower", async () => {
    const m: [string, string][] = [["sku", "variant.sku"], ["name", "product.title"], ["price", "variant.price"], ["sale", "structure.specialPrice"], ["from", "structure.specialPriceFrom"], ["to", "structure.specialPriceTo"]];
    const { products, stats } = await buildDrafts(
      rows([
        { sku: "a", name: "A", price: "10", sale: "8", from: "", to: "" },
        { sku: "b", name: "B", price: "10", sale: "8", from: "", to: "2026-01-01" }, // ended
        { sku: "c", name: "C", price: "10", sale: "8", from: "2026-12-01", to: "" }, // not started
        { sku: "d", name: "D", price: "10", sale: "12", from: "", to: "" }, // not lower
        { sku: "e", name: "E", price: "10", sale: "x", from: "", to: "" }, // unreadable
      ]),
      cfg(m),
    );
    const price = (s: string) => products.find((p) => p.variants[0].sku === s)!.variants[0];
    expect(price("a")).toMatchObject({ price: "8.00", compareAtPrice: "10.00" });
    for (const s of ["b", "c", "d", "e"]) expect(price(s)).toMatchObject({ price: "10.00", compareAtPrice: null });
    expect(price("e").bad["structure.specialPrice"]).toBe("x");
    expect(stats).toMatchObject({ salePricesApplied: 1, salePricesSkipped: 3 });
  });

  it("keeps the raw text of values that do not convert", async () => {
    const { products } = await buildDrafts(rows([{ name: "A", price: "free", qty: "1.5", status: "weird" }]), cfg([["name", "product.title"], ["price", "variant.price"], ["qty", "inventory.quantity"], ["status", "product.status"]]));
    expect(products[0].variants[0].price).toBeNull();
    expect(products[0].variants[0].bad).toEqual({ "variant.price": "free", "inventory.quantity": "1.5" });
    expect(products[0].bad).toEqual({ "product.status": "weird" });
  });
});

describe("text cleaning for Shopify", () => {
  it("repairs single-encoded symbols such as a star, and leaves clean text alone", () => {
    expect(repairMojibake("Bags\u00e2\u0153\u00afFree")).toBe("Bags\u272fFree");
    expect(repairMojibake("A \u00e2\u20ac\u201d dash")).toBe("A \u2014 dash");
    expect(repairMojibake("Plain text, 100% fine")).toBe("Plain text, 100% fine");
  });
  it("treats spreadsheet error literals as empty", () => {
    expect(clean("#N/A")).toBe("");
    expect(clean(" #VALUE! ")).toBe("");
    expect(clean("#5E5855")).toBe("#5E5855");
  });
});
describe("Magento media address", () => {
  it("adds the standard media folder to a bare store address and keeps a full media address", () => {
    expect(magentoMediaBase("https://www.shop.com")).toBe("https://www.shop.com/media/catalog/product");
    expect(magentoMediaBase("https://www.shop.com/")).toBe("https://www.shop.com/media/catalog/product");
    expect(magentoMediaBase("https://cdn.shop.com/pub/media/catalog/product")).toBe("https://cdn.shop.com/pub/media/catalog/product");
    expect(magentoMediaBase(null)).toBeNull();
    expect(absolutize("/1/3/a.jpg", magentoMediaBase("https://www.shop.com"))).toBe("https://www.shop.com/media/catalog/product/1/3/a.jpg");
  });
});
