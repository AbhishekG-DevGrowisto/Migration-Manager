import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeXlsx } from "./xlsx.js";
import { normalizeHeaders } from "../src/parsers/grid.js";
import { detectKind, parseSource, ParseError, type Row } from "../src/parsers/index.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smm-parse-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(name: string, content: string | Buffer) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}
const parse = async (name: string, content: string | Buffer, sheet?: string) => {
  const p = write(name, content);
  const rows: Row[] = [];
  const meta = await parseSource(p, detectKind(name)!, (batch) => rows.push(...batch), { sheet });
  return { ...meta, rows };
};

describe("normalizeHeaders", () => {
  it("fills blanks and de-duplicates", () => {
    expect(normalizeHeaders(["SKU", " Title ", "", "SKU", "SKU"])).toEqual(["SKU", "Title", "Column 3", "SKU_2", "SKU_3"]);
  });
});

describe("detectKind", () => {
  it("maps extensions case-insensitively", () => {
    expect(detectKind("A.CSV")?.format).toBe("csv");
    expect(detectKind("a.tsv")?.delimiter).toBe("\t");
    expect(detectKind("a.xlsx")?.format).toBe("xlsx");
    expect(detectKind("a.json")?.format).toBe("json");
    expect(detectKind("a.xls")).toBeNull();
    expect(detectKind("a.exe")).toBeNull();
  });
});

describe("CSV", () => {
  it("handles BOM, quotes, embedded commas/newlines, blank rows, leading zeros", async () => {
    const csv = '﻿SKU,Title,Body\r\n00123,"Shirt, blue","line1\nline2"\r\n\r\n,,\r\nA2,Hat,"say ""hi"""\r\n';
    const r = await parse("a.csv", csv);
    expect(r.columns).toEqual(["SKU", "Title", "Body"]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toEqual({ SKU: "00123", Title: "Shirt, blue", Body: "line1\nline2" });
    expect(r.rows[1].Body).toBe('say "hi"');
  });

  it("keeps duplicate and blank headers distinct", async () => {
    const r = await parse("dup.csv", "Tag,Tag,\nx,y,z\n");
    expect(r.columns).toEqual(["Tag", "Tag_2", "Column 3"]);
    expect(r.rows[0]).toEqual({ Tag: "x", Tag_2: "y", "Column 3": "z" });
  });

  it("auto-detects semicolons and parses TSV", async () => {
    expect((await parse("semi.csv", "a;b\n1;2\n")).rows[0]).toEqual({ a: "1", b: "2" });
    expect((await parse("t.tsv", "a\tb\n1\t2\n")).rows[0]).toEqual({ a: "1", b: "2" });
  });

  it("warns about rows with the wrong field count", async () => {
    const r = await parse("short.csv", "a,b,c\n1,2\n3,4,5\n");
    expect(r.rows).toHaveLength(2);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("warns when the file is not valid UTF-8 (e.g. Windows-1252)", async () => {
    const r = await parse("cp1252.csv", Buffer.from([...Buffer.from("name\ncaf"), 0xe9, 0x0a])); // "café" in cp1252
    expect(r.warnings.some((w) => /UTF-8/.test(w))).toBe(true);
    expect((await parse("ok.csv", "name\ncafé\n")).warnings).toEqual([]);
  });

  it("streams a large file in bounded batches without accumulating rows", async () => {
    const lines = ["id,name,note"];
    for (let i = 0; i < 120_000; i++) lines.push(`${i},"Item ${i}","a, b"`);
    const p = write("big.csv", lines.join("\n"));
    const sizes: number[] = [];
    let seen = 0;
    const meta = await parseSource(p, detectKind("big.csv")!, (batch) => {
      sizes.push(batch.length);
      seen += batch.length;
    });
    expect(meta.rowCount).toBe(120_000);
    expect(seen).toBe(120_000);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(5000);
    expect(sizes.length).toBeGreaterThan(20);
  });

  it("keeps cells beyond the header width and ignores empty unnamed columns", async () => {
    const r = await parse("ragged.csv", "a,b,,\n1,2,,\n3,4,5,6\n7\n");
    expect(r.columns).toEqual(["a", "b", "Column 3", "Column 4"]);
    expect(r.rows[1]).toMatchObject({ a: "3", b: "4", "Column 3": "5", "Column 4": "6" });
    expect(r.rows[0]).toEqual({ a: "1", b: "2" });
    expect(r.rows[2]).toEqual({ a: "7", b: "" });
    const none = await parse("empty-cols.csv", "a,b,,\n1,2,,\n");
    expect(none.columns).toEqual(["a", "b"]);
  });

  it("rejects a malformed quoted field and a header-only file is allowed", async () => {
    await expect(parse("quote.csv", 'a,b\n1,"oops\n2,3\n')).rejects.toThrow(/Malformed CSV/);
    const h = await parse("header-only.csv", "a,b\n");
    expect(h.columns).toEqual(["a", "b"]);
    expect(h.rowCount).toBe(0);
  });

  it("rejects empty and header-less files", async () => {
    await expect(parse("empty.csv", "")).rejects.toBeInstanceOf(ParseError);
    await expect(parse("blank.csv", "\n\n  \n")).rejects.toBeInstanceOf(ParseError);
  });

  it("rejects a binary file with a .csv name", async () => {
    await expect(parse("bin.csv", Buffer.from([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(/text CSV/);
  });
});

describe("JSON", () => {
  it("parses an array and unions keys across rows, keeping nested values", async () => {
    const r = await parse("a.json", JSON.stringify([{ id: 1, tags: ["a"] }, { id: 2, extra: { x: 1 } }]));
    expect(r.columns).toEqual(["id", "tags", "extra"]);
    expect(r.rows[0].tags).toEqual(["a"]);
    expect(r.rows[1].extra).toEqual({ x: 1 });
  });

  it("unwraps an object holding one array", async () => {
    const r = await parse("w.json", JSON.stringify({ store: "x", products: [{ id: 1 }, { id: 2 }] }));
    expect(r.rows).toHaveLength(2);
    expect(r.warnings).toEqual([]);
  });

  it("warns when several arrays exist and picks the largest", async () => {
    const r = await parse("m.json", JSON.stringify({ a: [{ i: 1 }], b: [{ i: 1 }, { i: 2 }] }));
    expect(r.rows).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/"b"/);
  });

  it("rejects invalid JSON, empty arrays, scalars and non-object items", async () => {
    await expect(parse("bad.json", "{oops")).rejects.toThrow(/Invalid JSON/);
    await expect(parse("e.json", "[]")).rejects.toThrow(/empty/);
    await expect(parse("s.json", "42")).rejects.toBeInstanceOf(ParseError);
    await expect(parse("p.json", "[1,2]")).rejects.toThrow(/must be an object/);
  });
});

describe("Excel", () => {
  const book = async () =>
    makeXlsx([
      { name: "Empty", rows: [] },
      {
        name: "Products",
        rows: [
          ["SKU", "Title", "Price"],
          ["00123", "Shirt", 19.5],
          ["", "", ""],
          ["A2", "Hat", 5],
        ],
      },
      { name: "Other", rows: [["X"], ["y"]] },
    ]);

  it("skips an empty first sheet, lists sheets, drops blank rows", async () => {
    const r = await parse("a.xlsx", await book());
    expect(r.sheets).toEqual(["Empty", "Products", "Other"]);
    expect(r.selectedSheet).toBe("Products");
    expect(r.columns).toEqual(["SKU", "Title", "Price"]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ SKU: "00123", Title: "Shirt", Price: 19.5 });
  });

  it("parses a chosen sheet and errors on an unknown one", async () => {
    const buf = await book();
    expect((await parse("b.xlsx", buf, "Other")).rows[0]).toEqual({ X: "y" });
    await expect(parse("c.xlsx", buf, "Nope")).rejects.toThrow(/not found/);
  });

  it("rejects a non-zip file named .xlsx", async () => {
    await expect(parse("fake.xlsx", "just text")).rejects.toThrow(/not a valid .xlsx/);
  });
});
