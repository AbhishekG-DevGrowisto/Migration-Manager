import { describe, expect, it } from "vitest";
import { analyzeRows, KeyedAnalyzer, type ColumnStats } from "../src/mapping/analyze.js";
import { parsePacked, variationAxes } from "../src/metafields/packed.js";
import { ATTRIBUTE_FIELD_IDS } from "../src/mapping/shopifyFields.js";
import { destinationWarning, humanize, recommendDestination, recommendType, slugKey, typeWarning, uniqueKey } from "../src/metafields/recommend.js";
import { KEY_RE, METAFIELD_TYPES, NAMESPACE_RE, RESERVED_NAMESPACE_RE, TYPE_BY_ID } from "../src/metafields/types.js";

async function stats(values: string[], name = "col"): Promise<ColumnStats> {
  async function* gen() {
    for (const v of values) yield { [name]: v };
  }
  return (await analyzeRows([name], gen())).columns[0];
}
const obj = (s: string) => Object.fromEntries(parsePacked(s));

describe("parsePacked", () => {
  it("splits simple pairs", () => {
    expect(parsePacked("a=1,b=two,c=")).toEqual([["a", "1"], ["b", "two"], ["c", ""]]);
  });

  it("keeps unquoted commas inside values (a comma only ends a value before the next key=)", () => {
    const o = obj("bestseller=No,color=#B8B0A0,#B8B0A0,dna=<ul><li>Smooth, stretchy woven fabric</li><li> Flat-front, 4-pocket</li></ul>,gender=Men");
    expect(o).toEqual({
      bestseller: "No",
      color: "#B8B0A0,#B8B0A0",
      dna: "<ul><li>Smooth, stretchy woven fabric</li><li> Flat-front, 4-pocket</li></ul>",
      gender: "Men",
    });
  });

  it("keeps '=' and ' | ' inside values", () => {
    const o = obj("name=Golf Pant - Khaki Base | 34/32,formula=a = b + c,size=34/32");
    expect(o).toEqual({ name: "Golf Pant - Khaki Base | 34/32", formula: "a = b + c", size: "34/32" });
  });

  it("understands quoted values with escaped quotes", () => {
    expect(obj('a="x, y=z",b="say ""hi""",c=3')).toEqual({ a: "x, y=z", b: 'say "hi"', c: "3" });
  });

  it("handles empty input, junk and odd keys without throwing", () => {
    expect(parsePacked("")).toEqual([]);
    expect(parsePacked("no pairs here")).toEqual([]);
    expect(parsePacked("=5,ok=1")).toEqual([["ok", "1"]]);
    expect(parsePacked("  a=1,b=2 ")).toEqual([["a", "1"], ["b", "2"]]);
    // strict on purpose: ", word=" inside prose must not start a new pair
    expect(parsePacked("note=Great fit, size = large,b=2")).toEqual([["note", "Great fit, size = large"], ["b", "2"]]);
    expect(obj("9bad=1")).toEqual({});
  });

  it("is fast on a very long value", () => {
    const long = `a=${"<li>text, more text</li>".repeat(20_000)},b=1`;
    const started = Date.now();
    const o = obj(long);
    expect(o.b).toBe("1");
    expect(o.a.length).toBeGreaterThan(400_000);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe("variationAxes", () => {
  it("collects the attribute codes of a packed variations column, ignoring sku", () => {
    const v = "sku=1372292-176-OSFM,size=One Size,color=#5E5855,#CECBC2,#CECBC2|sku=1372292-001-OSFM,size=One Size,color=#282B2F,#282B2F,#51575A";
    expect([...variationAxes(v)].sort()).toEqual(["color", "size"]);
  });
  it("does not split on a pipe inside a value", () => {
    expect([...variationAxes("sku=A,label=Red | Blue,size=M|sku=B,label=x,size=L")].sort()).toEqual(["label", "size"]);
  });
  it("accumulates into an existing set and tolerates empties", () => {
    const set = new Set(["material"]);
    variationAxes("", set);
    variationAxes("sku=A,size=M", set);
    expect([...set].sort()).toEqual(["material", "size"]);
  });
});

describe("KeyedAnalyzer", () => {
  it("computes per-key statistics and fill rates relative to all rows", () => {
    const a = new KeyedAnalyzer();
    for (let i = 0; i < 100; i++) {
      a.add(parsePacked(`gender=${i % 2 ? "Men" : "Women"},cost=${1000 + i}.000000${i < 10 ? ",rare=x" : ""},tags=a|b|c`));
    }
    const by = Object.fromEntries(a.finish(200).map((c) => [c.name, c]));
    expect(by.gender).toMatchObject({ nonEmpty: 100, fillRate: 0.5, distinct: 2, type: "text" });
    expect(by.cost).toMatchObject({ type: "decimal", numericMin: 1000 });
    expect(by.rare).toMatchObject({ nonEmpty: 10, fillRate: 0.05 });
    expect(by.tags.pipeShare).toBe(1);
    expect(a.truncated).toBe(false);
  });

  it("stops creating keys past the cap and says so", () => {
    const a = new KeyedAnalyzer(3);
    a.add([["a", "1"], ["b", "1"], ["c", "1"], ["d", "1"]]);
    a.add([["a", "2"], ["e", "1"]]);
    expect(a.finish(2).map((c) => c.name)).toEqual(["a", "b", "c"]);
    expect(a.truncated).toBe(true);
  });
});

describe("slugKey / humanize / uniqueKey", () => {
  it("builds valid Shopify keys", () => {
    expect(slugKey("Country of Manufacture")).toBe("country_of_manufacture");
    expect(slugKey("  Prix (€) – été  ")).toBe("prix_ete");
    expect(slugKey("x")).toBe("x_field");
    expect(slugKey("***")).toBe("field");
    expect(slugKey("a".repeat(100))).toHaveLength(64);
    for (const n of ["Country of Manufacture", "x", "***", "été", "a".repeat(100), "__a__"]) expect(slugKey(n)).toMatch(KEY_RE);
  });
  it("humanizes names", () => {
    expect(humanize("country_of_manufacture")).toBe("Country of manufacture");
    expect(humanize("fit-care")).toBe("Fit care");
    expect(humanize("")).toBe("Field");
  });
  it("finds a free key within the 64-character limit", () => {
    expect(uniqueKey("color", new Set())).toBe("color");
    expect(uniqueKey("color", new Set(["color", "color_2"]))).toBe("color_3");
    const long = "a".repeat(64);
    const u = uniqueKey(long, new Set([long]));
    expect(u).toHaveLength(64);
    expect(u.endsWith("_2")).toBe(true);
  });
});

describe("type catalog", () => {
  it("offers list variants only where Shopify has them", () => {
    expect(TYPE_BY_ID.has("list.single_line_text_field")).toBe(true);
    expect(TYPE_BY_ID.has("list.number_integer")).toBe(true);
    expect(TYPE_BY_ID.has("list.boolean")).toBe(false);
    expect(TYPE_BY_ID.has("list.json")).toBe(false);
    expect(TYPE_BY_ID.has("list.multi_line_text_field")).toBe(false);
    expect(new Set(METAFIELD_TYPES.map((t) => t.id)).size).toBe(METAFIELD_TYPES.length);
  });
  it("validates namespaces and keys", () => {
    expect(NAMESPACE_RE.test("custom")).toBe(true);
    expect(NAMESPACE_RE.test("ab")).toBe(false);
    expect(NAMESPACE_RE.test("my space")).toBe(false);
    expect(KEY_RE.test("a")).toBe(false);
    expect(KEY_RE.test("fit_care-2")).toBe(true);
    expect(KEY_RE.test("a".repeat(65))).toBe(false);
    expect(RESERVED_NAMESPACE_RE.test("shopify")).toBe(true);
    expect(RESERVED_NAMESPACE_RE.test("app--123")).toBe(true);
    expect(RESERVED_NAMESPACE_RE.test("custom")).toBe(false);
  });
});

describe("recommendType", () => {
  const rec = async (values: string[]) => recommendType(await stats(values));
  const many = (f: (i: number) => string, n = 40) => Array.from({ length: n }, (_, i) => f(i));

  it.each([
    ["yes/no flags", many((i) => (i % 2 ? "Yes" : "No")), "boolean"],
    ["whole numbers", many((i) => String(i * 3)), "number_integer"],
    ["decimals", many((i) => `${i}.500000`), "number_decimal"],
    ["dates", many((i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")}`), "date"],
    ["dates with time", many((i) => `2026-01-10 10:${String(i % 60).padStart(2, "0")}:00`), "date_time"],
    ["absolute URLs", many((i) => `https://x.com/p/${i}`), "url"],
    ["image paths", many((i) => `/a/b/${i}.jpg`), "single_line_text_field"],
    ["JSON", many((i) => `{"a":${i}}`), "json"],
    ["HTML", many((i) => `<ul><li>Item ${i}</li></ul>`), "multi_line_text_field"],
    ["short text", many((i) => `Polyester ${i}`), "single_line_text_field"],
    ["long text", many((i) => `${"word ".repeat(80)}${i}`), "multi_line_text_field"],
    ["text with line breaks", many((i) => `line one\nline ${i}`), "multi_line_text_field"],
    ["pipe lists", many((i) => `Running|Training|Golf${i}`), "list.single_line_text_field"],
    ["hex colours", many((i) => `#${(0x100000 + i).toString(16)}`), "color"],
    ["leading-zero codes", many((i) => String(i).padStart(8, "0")), "single_line_text_field"],
  ])("%s -> %s", async (_label, values, expected) => {
    const r = await rec(values);
    expect(r.type).toBe(expected);
    expect(TYPE_BY_ID.has(r.type)).toBe(true);
    expect(r.reason.length).toBeGreaterThan(5);
  });

  it("falls back to text for mixed values and says why", async () => {
    const r = await rec(many((i) => (i % 10 < 7 ? String(i) : `n/a ${i}`)));
    expect(r.type).toBe("single_line_text_field");
    expect(r.confidence).toBe("medium");
    expect(r.reason).toMatch(/Mixed values/);
  });

  it("does not treat a title with ' | ' as a list", async () => {
    expect((await rec(many((i) => `Golf Pant - Khaki | 34/${i}`))).type).toBe("single_line_text_field");
  });

  it("does not treat colour lists as a single colour", async () => {
    expect((await rec(many((i) => `#B8B0A0,#B8B0${String(i).padStart(2, "0")}`))).type).toBe("single_line_text_field");
  });

  it("keeps identifiers (gtin, style_code, supplier_id) as text even when they are all digits", async () => {
    const digits = many((i) => String(195253900000 + i));
    for (const name of ["gtin", "style_code", "Supplier ID", "ean"]) {
      const r = recommendType(await stats(digits, name));
      expect(r, name).toMatchObject({ type: "single_line_text_field", confidence: "high" });
      expect(r.reason).toMatch(/identifier/);
    }
    // an ordinary numeric name is still a number, and "grid" / "casino" do not count as "...id" / "...no"
    for (const name of ["stock_level", "grid", "casino"]) expect(recommendType(await stats(digits, name)).type, name).toBe("number_integer");
  });

  it("handles a column with no values", async () => {
    expect(await rec(["", ""])).toMatchObject({ type: "single_line_text_field", confidence: "low" });
  });
});

describe("recommendDestination: where an attribute belongs in the product admin", () => {
  const many = (f: (i: number) => string, n = 40) => Array.from({ length: n }, (_, i) => f(i));
  const yesNo = many((i) => (i % 3 ? "No" : "Yes"));
  const dest = async (name: string, values: string[], axis = false) => recommendDestination(await stats(values, name), axis);

  it.each(["bestseller", "new", "newest", "sale", "featured", "eco_collection", "erin_recommends", "performance_fabric"])(
    "Yes/No badge flag %s -> product tag (high)",
    async (name) => {
      const r = await dest(name, yesNo);
      expect(r).toMatchObject({ destination: "tag", confidence: "high", config: { tagMode: "flag" } });
      expect(r!.config!.tag).toBe(humanize(name));
    },
  );

  it("other Yes/No flags -> tag with medium confidence", async () => {
    expect(await dest("waterproof", yesNo)).toMatchObject({ destination: "tag", confidence: "medium", config: { tag: "Waterproof" } });
  });

  it.each(["rma_allowed", "xml_sitemap_exclude", "is_visible", "google_feed_enabled"])(
    "old-store setting %s is not a tag: low-confidence metafield",
    async (name) => {
      const r = await dest(name, yesNo);
      expect(r).toMatchObject({ destination: "metafield", confidence: "low" });
      expect(r!.reason).toMatch(/setting of the old store/);
    },
  );

  it("sends standard data to its standard field", async () => {
    const digits = many((i) => String(195253900000 + i));
    expect(await dest("gtin", digits)).toMatchObject({ destination: "field", targetField: "variant.barcode", confidence: "high" });
    expect(await dest("ean", digits)).toMatchObject({ targetField: "variant.barcode" });
    expect(await dest("cost", many((i) => `${i}.000000`))).toMatchObject({ targetField: "variant.cost", confidence: "high" });
    expect(await dest("cost", many((i) => `ask ${i}`))).toBeNull(); // not numeric: not a cost
    expect(await dest("brand", many((i) => `B${i % 3}`))).toMatchObject({ targetField: "product.vendor" });
    expect(await dest("product_type_filter", many((i) => `Type ${i % 4}`))).toMatchObject({ targetField: "product.productType" });
    expect(await dest("product_category", many((i) => `Cat ${i % 4}`))).toMatchObject({ targetField: "product.category", confidence: "medium" });
    expect(await dest("country_of_manufacture", many(() => "Vietnam"))).toMatchObject({ targetField: "variant.countryOfOrigin" });
    expect(await dest("hs_code", digits)).toMatchObject({ targetField: "variant.hsCode" });
  });

  it("variant axes -> option; test data flagged; everything else has no standard home", async () => {
    expect(await dest("size", many((i) => ["S", "M"][i % 2]), true)).toMatchObject({ destination: "option", config: { optionName: "Size" }, confidence: "high" });
    expect(await dest("test_dropdown", many((i) => `v${i}`))).toMatchObject({ destination: "metafield", confidence: "low" });
    for (const name of ["dna", "fit_care", "gender", "material", "size_chart_guide", "wholesale_note"]) {
      expect(await dest(name, many((i) => `text ${i}`)), name).toBeNull();
    }
  });

  it("only field ids from the attribute catalog are ever recommended", async () => {
    for (const name of ["gtin", "cost", "brand", "product_type", "category", "country_of_origin", "hs_code"]) {
      const r = await dest(name, many((i) => String(i + 1)));
      if (r?.destination === "field") expect(ATTRIBUTE_FIELD_IDS.has(r.targetField!), name).toBe(true);
    }
    expect(ATTRIBUTE_FIELD_IDS.has("product.tags")).toBe(false);
    expect(ATTRIBUTE_FIELD_IDS.has("media.src")).toBe(false);
  });
});

describe("destinationWarning", () => {
  const many = (f: (i: number) => string, n = 40) => Array.from({ length: n }, (_, i) => f(i));
  it("checks that the data fits tags, fields and options", async () => {
    const yesNo = await stats(many((i) => (i % 2 ? "Yes" : "No")));
    const words = await stats(many((i) => `word ${i}`));
    const lots = await stats(many((i) => `v${i}`, 400));
    expect(destinationWarning(yesNo, "tag", null, { tagMode: "flag", tag: "X" })).toBeNull();
    expect(destinationWarning(words, "tag", null, { tagMode: "flag", tag: "X" })).toMatch(/not Yes\/No/);
    const allNo = await stats(many(() => "No"));
    expect(destinationWarning(allNo, "tag", null, { tagMode: "flag", tag: "X" })).toMatch(/would never be added/);
    expect(destinationWarning(await stats(many(() => "Yes")), "tag", null, { tagMode: "flag", tag: "X" })).toBeNull();
    expect(destinationWarning(words, "tag", null, { tagMode: "value" })).toBeNull();
    expect(destinationWarning(lots, "tag", null, { tagMode: "value" })).toMatch(/different tags/);
    expect(destinationWarning(words, "field", "variant.cost", null)).toMatch(/not all numbers/);
    expect(destinationWarning(words, "field", "product.vendor", null)).toBeNull();
    expect(destinationWarning(words, "field", "product.category", null)).toMatch(/taxonomy/);
    expect(destinationWarning(lots, "option", null, { optionName: "X" })).toMatch(/a lot for one option/);
    expect(destinationWarning(words, "option", null, { optionName: "X" })).toBeNull();
  });
});

describe("typeWarning", () => {
  const many = (f: (i: number) => string) => Array.from({ length: 30 }, (_, i) => f(i));
  it("is silent when the data fits and warns when it does not", async () => {
    const ints = await stats(many((i) => String(i)));
    const text = await stats(many((i) => `word ${i}`));
    const urls = await stats(many((i) => `https://x.com/${i}`));
    expect(typeWarning(ints, "number_integer")).toBeNull();
    expect(typeWarning(ints, "number_decimal")).toBeNull();
    expect(typeWarning(ints, "single_line_text_field")).toBeNull();
    expect(typeWarning(text, "number_integer")).toMatch(/not all whole numbers/);
    expect(typeWarning(text, "boolean")).toMatch(/yes\/no/);
    expect(typeWarning(text, "date")).toMatch(/dates/);
    expect(typeWarning(text, "url")).toMatch(/URLs/);
    expect(typeWarning(urls, "url")).toBeNull();
    expect(typeWarning(text, "json")).toMatch(/JSON/);
    expect(typeWarning(text, "color")).toMatch(/hex/);
  });
  it("notes types that need conversion or references", async () => {
    const text = await stats(many((i) => `word ${i}`));
    expect(typeWarning(text, "rich_text_field")).toMatch(/converted/);
    expect(typeWarning(text, "weight")).toMatch(/unit/);
    expect(typeWarning(text, "list.product_reference")).toMatch(/exist in Shopify/);
    expect(typeWarning(await stats(many((i) => `a\nb${i}`)), "single_line_text_field")).toMatch(/line breaks/);
    expect(typeWarning(text, "not_a_type")).toBeNull();
  });
});
