import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";
import { makeXlsx } from "./xlsx.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let pid: string;
const base = (fileId = "") => `/api/projects/${pid}/files/${fileId}`;

beforeAll(async () => {
  env = await createTestEnv();
  pid = (await request(env.app).post("/api/projects").send({ name: "Mapping tests" })).body.data.id;
});
afterAll(() => env.cleanup());

const upload = (content: Buffer | string, filename: string, projectId = pid) =>
  request(env.app).post(`/api/projects/${projectId}/files`).attach("file", Buffer.from(content), { filename });

const csv = () => {
  const lines = ["sku,name,price,short_description,color_attr,empty_col"];
  for (let i = 1; i <= 30; i++) lines.push(`SKU${i},Shirt ${i},${10 + i}.00,Nice ${i},${["Red", "Blue", "Green"][i % 3]},`);
  return lines.join("\n");
};

describe("catalog", () => {
  it("lists levels and fields", async () => {
    const res = await request(env.app).get("/api/shopify-fields");
    expect(res.status).toBe(200);
    expect(res.body.data.fields.find((f: { id: string }) => f.id === "product.title")).toMatchObject({ required: true, level: "product" });
    expect(res.body.data.levels.map((l: { id: string }) => l.id)).toContain("structure");
  });
});

describe("mapping workflow", () => {
  let fileId: string;
  const get = () => request(env.app).get(base(`${fileId}/mapping`));
  const col = (body: { columns: { name: string }[] }, name: string) => body.columns.find((c) => c.name === name) as never as {
    name: string; type: string; fillRate: number; mapping: { targetType: string; targetField: string | null; status: string; confidence: string; reason: string; config: Record<string, string> | null };
  };

  it("analyses the file and suggests mappings without approving anything", async () => {
    fileId = (await upload(csv(), "products.csv")).body.data.id;
    const res = await get();
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.analysis.rowCount).toBe(30);
    expect(d.columns).toHaveLength(6);
    expect(col(d, "sku").mapping).toMatchObject({ targetType: "shopify", targetField: "variant.sku", status: "SUGGESTED", confidence: "high" });
    expect(col(d, "name").mapping).toMatchObject({ targetField: "product.title" });
    expect(col(d, "price")).toMatchObject({ type: "decimal" });
    expect(col(d, "price").mapping).toMatchObject({ targetField: "variant.price" });
    expect(col(d, "empty_col").mapping).toMatchObject({ targetType: "ignore", confidence: "high" });
    expect(col(d, "short_description").mapping.targetType).toBe("unassigned");
    expect(col(d, "color_attr").mapping.targetType).toBe("unassigned"); // never auto-metafield
    expect(d.summary).toMatchObject({ total: 6, approved: 0, needsReview: 6, metafield: 0 });
    expect(d.profile.platform).toBe("unknown");
    expect(d.issues.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(["UNREVIEWED", "UNASSIGNED_WITH_DATA"]));
    expect(d.issues.map((i: { code: string }) => i.code)).not.toContain("NO_TITLE");
  });

  it("caches the analysis next to the rows and moves the project to the mapping step", async () => {
    expect(fs.existsSync(path.join(env.paths.processedDir(pid, fileId), "analysis.json"))).toBe(true);
    const project = await request(env.app).get(`/api/projects/${pid}`);
    expect(project.body.data.currentStep).toBe("MAPPING");
  });

  it("is stable across reads (suggestions are created once)", async () => {
    const a = (await get()).body.data;
    const b = (await get()).body.data;
    expect(b.summary).toEqual(a.summary);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: fileId } })).toBe(6);
  });

  it("records the user's choice as approved", async () => {
    const res = await request(env.app).put(base(`${fileId}/mapping/column`)).send({ column: "color_attr", targetType: "metafield" });
    expect(res.status).toBe(200);
    expect(col(res.body.data, "color_attr").mapping).toMatchObject({ targetType: "metafield", status: "APPROVED", targetField: null });

    const opt = await request(env.app).put(base(`${fileId}/mapping/column`)).send({
      column: "short_description", targetType: "shopify", targetField: "product.vendor", config: { note: "x" },
    });
    expect(col(opt.body.data, "short_description").mapping).toMatchObject({ targetField: "product.vendor", status: "APPROVED", config: { note: "x" } });
  });

  it("rejects invalid decisions", async () => {
    const put = (body: object) => request(env.app).put(base(`${fileId}/mapping/column`)).send(body);
    expect((await put({ column: "sku", targetType: "shopify", targetField: "nope.field" })).status).toBe(400);
    expect((await put({ column: "sku", targetType: "shopify" })).status).toBe(400);
    expect((await put({ column: "sku", targetType: "ignore", targetField: "product.title" })).status).toBe(400);
    expect((await put({ column: "sku", targetType: "bogus" })).status).toBe(400);
    expect((await put({ column: "does_not_exist", targetType: "ignore" })).status).toBe(404);
  });

  it("approves only high-confidence suggestions in bulk and never approves unassigned columns", async () => {
    const res = await request(env.app).post(base(`${fileId}/mapping/approve`)).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.approved).toBeGreaterThanOrEqual(3); // sku, name, price, empty_col
    const m = res.body.data.mapping;
    expect(col(m, "sku").mapping.status).toBe("APPROVED");
    expect(col(m, "empty_col").mapping.status).toBe("APPROVED");
    // short_description / color_attr were decided by the user above; nothing is left unassigned+approved by accident
    const again = await request(env.app).post(base(`${fileId}/mapping/approve`)).send({});
    expect(again.body.data.approved).toBe(0);
  });

  it("approving a single column as it is keeps the suggestion's reason and confidence", async () => {
    await request(env.app).post(base(`${fileId}/mapping/reset`));
    const before = col((await get()).body.data, "empty_col").mapping;
    const res = await request(env.app).post(base(`${fileId}/mapping/approve`)).send({ minConfidence: "low", columns: ["empty_col"] });
    expect(res.body.data.approved).toBe(1);
    const m = res.body.data.mapping;
    expect(col(m, "empty_col").mapping).toMatchObject({ status: "APPROVED", reason: before.reason, confidence: before.confidence });
    expect(col(m, "sku").mapping.status).toBe("SUGGESTED"); // only the named column
    await request(env.app).post(base(`${fileId}/mapping/approve`)).send({});
  });

  it("flags a missing title once the title column is ignored", async () => {
    const res = await request(env.app).put(base(`${fileId}/mapping/column`)).send({ column: "name", targetType: "ignore" });
    expect(res.body.data.issues.some((i: { code: string }) => i.code === "NO_TITLE")).toBe(true);
    await request(env.app).put(base(`${fileId}/mapping/column`)).send({ column: "name", targetType: "shopify", targetField: "product.title" });
  });

  it("warns when two columns feed one single-use field", async () => {
    const res = await request(env.app).put(base(`${fileId}/mapping/column`)).send({ column: "price", targetType: "shopify", targetField: "product.title" });
    const dup = res.body.data.issues.find((i: { code: string }) => i.code === "DUPLICATE_TARGET");
    expect(dup.columns.sort()).toEqual(["name", "price"]);
    await request(env.app).put(base(`${fileId}/mapping/column`)).send({ column: "price", targetType: "shopify", targetField: "variant.price" });
  });

  it("reset throws away decisions and regenerates suggestions", async () => {
    const res = await request(env.app).post(base(`${fileId}/mapping/reset`));
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({ approved: 0, needsReview: 6, metafield: 0 });
    expect(col(res.body.data, "color_attr").mapping.targetType).toBe("unassigned");
  });

  it("recomputes a damaged or stale analysis cache by itself and on refresh", async () => {
    const cache = path.join(env.paths.processedDir(pid, fileId), "analysis.json");
    fs.writeFileSync(cache, "{not json");
    expect((await get()).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(cache, "utf8")).rowCount).toBe(30);
    const refreshed = await request(env.app).post(base(`${fileId}/analysis/refresh`));
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.analysis.rowCount).toBe(30);
  });

  it("recomputes an analysis cached by an older version of the analyser", async () => {
    const cache = path.join(env.paths.processedDir(pid, fileId), "analysis.json");
    const old = JSON.parse(fs.readFileSync(cache, "utf8"));
    old.version = 1;
    for (const c of old.columns) delete c.distinctExact;
    fs.writeFileSync(cache, JSON.stringify(old));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data.columns[0]).toHaveProperty("distinctExact");
    expect(JSON.parse(fs.readFileSync(cache, "utf8")).version).toBeGreaterThanOrEqual(2);
  });

  it("404s for unknown files and 409s for files that failed to parse", async () => {
    expect((await request(env.app).get(base("clzzzzzzzzzzzzzzzzzzzzzzz/mapping"))).status).toBe(404);
    const bad = await upload("{broken", "bad.json");
    expect(bad.body.data.status).toBe("FAILED");
    expect((await request(env.app).get(base(`${bad.body.data.id}/mapping`))).status).toBe(409);
    expect((await request(env.app).get(base("..%2Fx/mapping"))).status).toBe(400);
  });
});

describe("mapping follows the file when it is re-parsed", () => {
  it("keeps decisions for columns that still exist, drops stale ones, suggests for new ones", async () => {
    const buf = makeXlsx([
      { name: "Products", rows: [["SKU", "Title", "Legacy"], ["A", "Shirt", "x"], ["B", "Hat", "y"]] },
      { name: "Variants", rows: [["SKU", "Size", "Price"], ["A", "S", 10], ["B", "M", 12]] },
    ]);
    const up = await upload(buf, "book.xlsx");
    const id = up.body.data.id;
    const map = () => request(env.app).get(base(`${id}/mapping`));

    const first = await map();
    expect(first.body.data.columns.map((c: { name: string }) => c.name)).toEqual(["SKU", "Title", "Legacy"]);
    await request(env.app).put(base(`${id}/mapping/column`)).send({ column: "SKU", targetType: "shopify", targetField: "variant.barcode" });

    const re = await request(env.app).post(base(`${id}/reparse`)).send({ sheet: "Variants" });
    expect(re.status).toBe(200);
    expect(fs.existsSync(path.join(env.paths.processedDir(pid, id), "analysis.json"))).toBe(false); // invalidated

    const second = (await map()).body.data;
    expect(second.columns.map((c: { name: string }) => c.name)).toEqual(["SKU", "Size", "Price"]);
    const sku = second.columns.find((c: { name: string }) => c.name === "SKU").mapping;
    expect(sku).toMatchObject({ targetField: "variant.barcode", status: "APPROVED" }); // user's choice survived
    expect(second.columns.find((c: { name: string }) => c.name === "Price").mapping).toMatchObject({ targetField: "variant.price", status: "SUGGESTED" });
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: id, sourceColumn: "Legacy" } })).toBe(0);
  });
});

describe("edge cases", () => {
  it("survives several simultaneous first reads of the same file", async () => {
    const up = await upload("sku,name,price,extra\nA,Shirt,10,x\nB,Hat,12,y\n", "parallel-map.csv");
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => request(env.app).get(base(`${up.body.data.id}/mapping`))));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: up.body.data.id } })).toBe(4);
  });

  it("handles a header-only file (no rows) without crashing", async () => {
    const up = await upload("sku,name,price\n", "header-only.csv");
    expect(up.body.data).toMatchObject({ status: "PARSED", rowCount: 0 });
    const res = await request(env.app).get(base(`${up.body.data.id}/mapping`));
    expect(res.status).toBe(200);
    expect(res.body.data.analysis.rowCount).toBe(0);
    expect(res.body.data.columns).toHaveLength(3);
    expect(res.body.data.columns.every((c: { mapping: { targetType: string } }) => c.mapping.targetType === "ignore")).toBe(true);
    expect(res.body.data.issues.map((i: { code: string }) => i.code)).toContain("NO_TITLE");
  });

  it("keeps odd column names intact (spaces, symbols, unicode, a __proto__-like name)", async () => {
    const up = await upload('Body (HTML),Prix €,naïve col,constructor\n"<p>x</p>",5,a,b\n"<p>y</p>",6,c,d\n', "odd.csv");
    const res = await request(env.app).get(base(`${up.body.data.id}/mapping`));
    expect(res.body.data.columns.map((c: { name: string }) => c.name)).toEqual(["Body (HTML)", "Prix €", "naïve col", "constructor"]);
    const put = await request(env.app).put(base(`${up.body.data.id}/mapping/column`)).send({ column: "Prix €", targetType: "shopify", targetField: "variant.cost" });
    expect(put.status).toBe(200);
    const prix = put.body.data.columns.find((c: { name: string }) => c.name === "Prix €");
    expect(prix.mapping).toMatchObject({ targetField: "variant.cost", status: "APPROVED" });
  });
});

describe("cleanup", () => {
  it("deleting a file removes its mappings; deleting a project removes everything", async () => {
    const p = await request(env.app).post("/api/projects").send({ name: "Cleanup" });
    const projectId = p.body.data.id;
    const up = await upload("sku,name\nA,B\n", "x.csv", projectId);
    await request(env.app).get(`/api/projects/${projectId}/files/${up.body.data.id}/mapping`);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: up.body.data.id } })).toBe(2);

    const up2 = await upload("sku,title\nA,B\n", "y.csv", projectId);
    await request(env.app).get(`/api/projects/${projectId}/files/${up2.body.data.id}/mapping`);

    await request(env.app).delete(`/api/projects/${projectId}/files/${up.body.data.id}`);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: up.body.data.id } })).toBe(0);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: up2.body.data.id } })).toBe(2);

    expect((await request(env.app).delete(`/api/projects/${projectId}`)).status).toBe(204);
    expect(await env.prisma.fieldMapping.count({ where: { sourceFileId: up2.body.data.id } })).toBe(0);
  });
});
