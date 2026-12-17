import { describe, expect, it } from "vitest";
import { analyzeRows } from "../src/mapping/analyze.js";
import { detectCandidates, jsonShape, type MoSource } from "../src/metaobjects/detect.js";
import { entryHandle, extractEntries, signatureOf } from "../src/metaobjects/extract.js";
import type { Row } from "../src/parsers/types.js";

async function* iter(rows: Row[]) {
  for (const r of rows) yield r;
}
/** Whole-column sources with real statistics. */
async function sourcesOf(rows: Row[]): Promise<MoSource[]> {
  const columns = Object.keys(rows[0]);
  const a = await analyzeRows(columns, iter(rows));
  return a.columns.map((stats) => ({ label: stats.name, kind: "column" as const, column: stats.name, key: "", stats }));
}
const make = (n: number, f: (i: number) => Row) => Array.from({ length: n }, (_, i) => f(i));

describe("jsonShape / entryHandle", () => {
  it("recognises records and arrays of records only", () => {
    expect(jsonShape('{"a":1}')).toBe("object");
    expect(jsonShape('[{"a":1},{"a":2}]')).toBe("array");
    expect(jsonShape("[1,2]")).toBeNull();
    expect(jsonShape("[]")).toBeNull();
    expect(jsonShape('"x"')).toBeNull();
    expect(jsonShape("{oops")).toBeNull();
  });
  it("builds URL-safe handles", () => {
    expect(entryHandle("Size Guide (Men)")).toBe("size-guide-men");
    expect(entryHandle("  Été & Co.  ")).toBe("ete-co");
    expect(entryHandle("***")).toBe("entry");
  });
});

describe("detectCandidates", () => {
  it("proposes a reused value list, with more confidence when the name denotes a thing", async () => {
    const rows = make(120, (i) => ({ size_chart_guide: `guide_${i % 4}`, gender: ["Men", "Women"][i % 2], note: `unique note ${i}`, sku: `S${i}` }));
    const c = detectCandidates(await sourcesOf(rows));
    const by = Object.fromEntries(c.map((x) => [x.detectionKey, x]));
    expect(by["values:size_chart_guide"]).toMatchObject({ kind: "values", type: "size_chart_guide", name: "Size chart guide", confidence: "medium", list: false, displayField: "name" });
    expect(by["values:gender"]).toMatchObject({ confidence: "low" });
    expect(by["values:gender"].reason).toMatch(/Only worth a metaobject/);
    expect(by["values:note"]).toBeUndefined(); // every row different: nothing to reuse
    expect(by["values:sku"]).toBeUndefined();
  });

  it("skips long text, numbers, test data and rarely reused values", async () => {
    const rows = make(100, (i) => ({
      long: `${"word ".repeat(40)}${i % 3}`, qty: String(i % 5), test_dropdown: `t${i % 3}`, barely: `v${i % 40}`, ok_material: `m${i % 5}`,
    }));
    const keys = detectCandidates(await sourcesOf(rows)).map((x) => x.detectionKey);
    expect(keys).toEqual(["values:ok_material"]);
  });

  it("skips image and file references", async () => {
    const rows = make(80, (i) => ({ a_content_image: i % 2 ? "no_selection" : "/u/a/card.png", banner: ["/m/a.jpg", "https://x.test/b.png"][i % 2], care: ["Wash cold", "Dry clean"][i % 2] }));
    expect(detectCandidates(await sourcesOf(rows)).map((x) => x.detectionKey)).toEqual(["values:care"]);
  });

  it("marks pipe-separated values as a list reference", async () => {
    const rows = make(60, (i) => ({ sport: i % 2 ? "Golf|Training" : "Running|Training" }));
    expect(detectCandidates(await sourcesOf(rows))[0]).toMatchObject({ kind: "values", list: true });
  });

  it("proposes JSON records, single or list", async () => {
    const rows = make(30, (i) => ({ swatches: JSON.stringify([{ code: `c${i % 3}`, hex: "#FF0000" }]), spec: JSON.stringify({ w: i % 2 }), nums: "[1,2]" }));
    const c = detectCandidates(await sourcesOf(rows));
    expect(c.find((x) => x.detectionKey === "json:swatches")).toMatchObject({ kind: "json", list: true });
    expect(c.find((x) => x.detectionKey === "json:spec")).toMatchObject({ kind: "json", list: false });
    expect(c.find((x) => x.detectionKey === "json:nums")).toBeUndefined();
  });

  it("groups attributes that share a prefix, picks the key member and names the fields", async () => {
    const rows = make(90, (i) => ({ brand_name: `Brand ${i % 3}`, brand_logo: `/logos/${i % 3}.png`, brand_country: ["US", "IN", "DE"][i % 3], gender: ["Men", "Women"][i % 2] }));
    const g = detectCandidates(await sourcesOf(rows)).find((x) => x.kind === "group")!;
    expect(g).toMatchObject({ type: "brand", name: "Brand", keySource: "brand_name", displayField: "name", confidence: "high" });
    expect(g.fields.map((f) => [f.key, f.from])).toEqual([["name", "brand_name"], ["logo", "brand_logo"], ["country", "brand_country"]]);
    expect(g.sources.sort()).toEqual(["brand_country", "brand_logo", "brand_name"]);
  });

  it("does not group on generic prefixes (product_, size_, color_...)", async () => {
    const rows = make(60, (i) => ({ product_category: `c${i % 3}`, product_type_filter: `t${i % 3}`, size_chart: `s${i % 2}`, size_range: `r${i % 2}` }));
    expect(detectCandidates(await sourcesOf(rows)).some((x) => x.kind === "group")).toBe(false);
  });

  it("gives every candidate a distinct key and a stable signature", async () => {
    const rows = make(60, (i) => ({ material: `m${i % 3}`, fit: `f${i % 2}` }));
    const c = detectCandidates(await sourcesOf(rows));
    expect(new Set(c.map((x) => x.detectionKey)).size).toBe(c.length);
    expect(signatureOf(c)).toBe(signatureOf(detectCandidates(await sourcesOf(rows))));
    expect(signatureOf(c)).not.toBe(signatureOf(c.slice(1)));
  });
});

describe("extractEntries", () => {
  it("collects distinct values with counts, splitting lists", async () => {
    const rows = make(60, (i) => ({ sport: i % 2 ? "Golf|Training" : "Running|Training", guide: i < 50 ? `g${i % 2}` : "" }));
    const sources = await sourcesOf(rows);
    const cands = detectCandidates(sources);
    const x = await extractEntries(iter(rows), sources, cands);
    const sport = x.candidates["values:sport"];
    expect(sport).toMatchObject({ entryCount: 3, referencingRows: 60, consistency: null, truncated: false });
    expect(sport.entries[0]).toMatchObject({ handle: "training", display: "Training", count: 60, values: { value: "Training" } });
    expect(x.candidates["values:guide"]).toMatchObject({ entryCount: 2, referencingRows: 50 });
    expect(x.rowCount).toBe(60);
  });

  it("turns JSON records into entries, ignoring key order, and infers field types", async () => {
    const rows = make(40, (i) => ({
      swatches: i % 2
        ? JSON.stringify([{ code: "red", hex: "#FF0000", order: 1 }, { hex: "#00FF00", code: "green", order: 2 }])
        : JSON.stringify([{ order: 1, hex: "#FF0000", code: "red" }]),
    }));
    const sources = await sourcesOf(rows);
    const x = await extractEntries(iter(rows), sources, detectCandidates(sources));
    const d = x.candidates["json:swatches"];
    expect(d.entryCount).toBe(2);
    // field order follows the data; compare by key
    expect([...d.jsonFields!].sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: "code", name: "Code", type: "single_line_text_field", from: "code" },
      { key: "hex", name: "Hex", type: "color", from: "hex" },
      { key: "order", name: "Order", type: "number_integer", from: "order" },
    ]);
    expect(d.displayFrom).toBe("code");
    expect(d.entries.map((e) => [e.handle, e.count])).toEqual([["red", 40], ["green", 20]]);
  });

  it("measures whether a group's members really belong together", async () => {
    const consistent = make(90, (i) => ({ brand_name: `B${i % 3}`, brand_logo: i === 0 ? "" : `/l/${i % 3}.png` }));
    const s1 = await sourcesOf(consistent);
    const g1 = (await extractEntries(iter(consistent), s1, detectCandidates(s1))).candidates;
    const key1 = Object.keys(g1).find((k) => k.startsWith("group:"))!;
    expect(g1[key1]).toMatchObject({ entryCount: 3, consistency: 1 });
    // the empty logo on the first row was filled from a later row, not counted as a disagreement
    expect(g1[key1].entries.find((e) => e.display === "B0")!.values.brand_logo).toBe("/l/0.png");

    const mixed = make(90, (i) => ({ supplier_name: `S${i % 3}`, supplier_ref: `ref-${i}` }));
    const s2 = await sourcesOf(mixed);
    const g2 = (await extractEntries(iter(mixed), s2, detectCandidates(s2))).candidates;
    const key2 = Object.keys(g2).find((k) => k.startsWith("group:"))!;
    expect(g2[key2].consistency).toBeLessThan(0.1); // a different ref on every row: not one reusable supplier record
  });

  it("gives entries unique handles", async () => {
    const rows = make(60, (i) => ({ material: ["Poly-ester", "Poly ester", "poly_ester"][i % 3] }));
    const sources = await sourcesOf(rows);
    const d = (await extractEntries(iter(rows), sources, detectCandidates(sources))).candidates["values:material"];
    expect(d.entries.map((e) => e.handle).sort()).toEqual(["poly-ester", "poly-ester-2", "poly-ester-3"]);
  });
});
