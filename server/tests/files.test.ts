import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";
import { makeXlsx } from "./xlsx.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let pid: string;
const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const url = (suffix = "") => `/api/projects/${pid}/files${suffix}`;

const upload = (content: Buffer | string, filename: string, projectId = pid) =>
  request(env.app).post(`/api/projects/${projectId}/files`).attach("file", Buffer.from(content), { filename });

beforeAll(async () => {
  env = await createTestEnv();
  const res = await request(env.app).post("/api/projects").send({ name: "Upload tests" });
  pid = res.body.data.id;
});
afterAll(() => env.cleanup());

describe("upload + parse + preview", () => {
  const csv = "﻿SKU,Title\r\n00123,\"Shirt, blue\"\r\nA2,Hat\r\n";
  let csvId: string;

  it("stores the untouched original, parses, and moves the project out of DRAFT", async () => {
    const res = await upload(csv, "products.csv");
    expect(res.status).toBe(201);
    const f = res.body.data;
    csvId = f.id;
    expect(f).toMatchObject({ format: "csv", status: "PARSED", rowCount: 2, columns: ["SKU", "Title"], originalName: "products.csv" });
    expect(f.sha256).toBe(sha(csv));

    const stored = path.join(env.paths.originalDir(pid), `${f.id}.csv`);
    expect(sha(fs.readFileSync(stored))).toBe(sha(csv)); // byte-identical, BOM included
    expect(fs.existsSync(path.join(env.paths.processedDir(pid, f.id), "rows.ndjson"))).toBe(true);

    const project = await request(env.app).get(`/api/projects/${pid}`);
    expect(project.body.data.status).toBe("IN_PROGRESS");
    expect(project.body.data.currentStep).toBe("UPLOAD");
  });

  it("previews rows with values preserved as strings", async () => {
    const res = await request(env.app).get(url(`/${csvId}/preview`));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 2, offset: 0, columns: ["SKU", "Title"] });
    expect(res.body.data.rows[0]).toEqual({ SKU: "00123", Title: "Shirt, blue" });
  });

  it("paginates and validates paging params", async () => {
    const page = await request(env.app).get(url(`/${csvId}/preview?offset=1&limit=1`));
    expect(page.body.data.rows).toEqual([{ SKU: "A2", Title: "Hat" }]);
    const beyond = await request(env.app).get(url(`/${csvId}/preview?offset=50`));
    expect(beyond.body.data.rows).toEqual([]);
    expect((await request(env.app).get(url(`/${csvId}/preview?limit=500`))).status).toBe(400);
    expect((await request(env.app).get(url(`/${csvId}/preview?offset=-1`))).status).toBe(400);
  });

  it("lists and gets files", async () => {
    expect((await request(env.app).get(url())).body.data.map((f: { id: string }) => f.id)).toContain(csvId);
    expect((await request(env.app).get(url(`/${csvId}`))).body.data.id).toBe(csvId);
  });

  it("rejects the same bytes twice (409) and cleans up the duplicate", async () => {
    const before = fs.readdirSync(env.paths.originalDir(pid)).length;
    const res = await upload(csv, "copy.csv");
    expect(res.status).toBe(409);
    expect(fs.readdirSync(env.paths.originalDir(pid)).length).toBe(before);
  });

  it("parses JSON (wrapped) and TSV", async () => {
    const j = await upload(JSON.stringify({ products: [{ id: 1, tags: ["a"] }, { id: 2 }] }), "p.json");
    expect(j.body.data).toMatchObject({ format: "json", rowCount: 2, columns: ["id", "tags"] });
    const t = await upload("a\tb\n1\t2\n", "p.tsv");
    expect(t.body.data).toMatchObject({ format: "csv", rowCount: 1, columns: ["a", "b"] });
  });

  it("parses Excel, lists sheets and re-parses another sheet from the original", async () => {
    const buf = makeXlsx([
      { name: "Products", rows: [["SKU"], ["A"], ["B"]] },
      { name: "Variants", rows: [["Size"], ["S"]] },
    ]);
    const up = await upload(buf, "book.xlsx");
    expect(up.body.data).toMatchObject({ format: "xlsx", rowCount: 2, sheets: ["Products", "Variants"], selectedSheet: "Products" });

    const re = await request(env.app).post(url(`/${up.body.data.id}/reparse`)).send({ sheet: "Variants" });
    expect(re.status).toBe(200);
    expect(re.body.data).toMatchObject({ rowCount: 1, columns: ["Size"], selectedSheet: "Variants" });
    const pv = await request(env.app).get(url(`/${up.body.data.id}/preview`));
    expect(pv.body.data.rows).toEqual([{ Size: "S" }]);
    // original untouched
    expect(sha(fs.readFileSync(path.join(env.paths.originalDir(pid), `${up.body.data.id}.xlsx`)))).toBe(up.body.data.sha256);

    expect((await request(env.app).post(url(`/${up.body.data.id}/reparse`)).send({ sheet: "Nope" })).status).toBe(422);
    // a failed re-parse must not destroy the data that is already there
    const still = await request(env.app).get(url(`/${up.body.data.id}/preview`));
    expect(still.body.data.rows).toEqual([{ Size: "S" }]);
    expect(fs.readdirSync(env.paths.processedDir(pid, up.body.data.id))).toEqual(["rows.ndjson"]);
    expect((await request(env.app).post(url(`/${up.body.data.id}/reparse`)).send({})).status).toBe(400);
    expect((await request(env.app).post(url(`/${csvId}/reparse`)).send({ sheet: "x" })).status).toBe(400);
  });
});

describe("bad input", () => {
  it("records unparseable files as FAILED (keeps original, no preview)", async () => {
    const res = await upload("{not json", "broken.json");
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("FAILED");
    expect(res.body.data.parseError).toMatch(/Invalid JSON/);
    expect((await request(env.app).get(url(`/${res.body.data.id}/preview`))).status).toBe(409);
    expect(fs.existsSync(path.join(env.paths.originalDir(pid), `${res.body.data.id}.json`))).toBe(true);
  });

  it("marks an empty file FAILED and a renamed binary FAILED", async () => {
    expect((await upload("", "empty.csv")).body.data.status).toBe("FAILED");
    const zip = Buffer.from([0x50, 0x4b, 3, 4, 1, 2, 3]);
    expect((await upload(zip, "fake.csv")).body.data.parseError).toMatch(/text CSV/);
  });

  it("rejects unsupported types: .xls (with hint), .txt, no extension", async () => {
    const xls = await upload("x", "old.xls");
    expect(xls.status).toBe(415);
    expect(xls.body.error.message).toMatch(/xlsx/);
    expect((await upload("x", "notes.txt")).status).toBe(415);
    expect((await upload("x", "noext")).status).toBe(415);
  });

  it("rejects a request with no file (400)", async () => {
    const res = await request(env.app).post(url()).field("note", "hi");
    expect(res.status).toBe(400);
  });

  it("rejects files over the hard cap (413, multer)", async () => {
    const res = await upload(Buffer.alloc(3 * 1024 * 1024, 97), "huge.csv");
    expect(res.status).toBe(413);
    expect(res.body.error.message).toMatch(/2 MB/);
  });

  it("applies smaller caps to formats that must be loaded fully into memory", async () => {
    const json = await upload(Buffer.alloc(1.2 * 1024 * 1024, 32), "big.json"); // cap 1 MB
    expect(json.status).toBe(413);
    expect(json.body.error.message).toMatch(/JSON files are limited to 1 MB/);
    const xlsx = await upload(Buffer.alloc(600 * 1024, 80), "big.xlsx"); // cap 0.5 MB
    expect(xlsx.status).toBe(413);
    expect(xlsx.body.error.message).toMatch(/XLSX/);
    // CSV of the same size is fine: it is streamed
    const csv = "a,b\n" + "1,2\n".repeat(150_000); // ~600 KB
    const ok = await upload(csv, "big-ok.csv");
    expect(ok.status).toBe(201);
    expect(ok.body.data.rowCount).toBe(150_000);
  });

  it("leaves no stray files behind after any rejected upload", async () => {
    const p = await request(env.app).post("/api/projects").send({ name: "Clean rejects" });
    const id = p.body.data.id;
    await upload("x", "a.txt", id); // 415
    await upload("x", "a.xls", id); // 415
    await request(env.app).post(`/api/projects/${id}/files`).field("note", "x"); // 400
    await upload(Buffer.alloc(3 * 1024 * 1024, 97), "huge.csv", id); // 413
    await upload(Buffer.alloc(600 * 1024, 80), "big.xlsx", id); // 413 (per-format cap)
    await upload("a\n1\n", "ok.csv", id); // 201
    await upload("a\n1\n", "same.csv", id); // 409
    expect(fs.readdirSync(env.paths.originalDir(id))).toHaveLength(1);
    expect(fs.readdirSync(path.join(env.paths.projectDir(id), "processed"))).toHaveLength(1);
  });

  it("concurrent uploads of identical content give one 201 and the rest 409, never a 500", async () => {
    const p = await request(env.app).post("/api/projects").send({ name: "Race" });
    const id = p.body.data.id;
    const results = await Promise.all([1, 2, 3, 4].map((n) => upload("k\n1\n", `r${n}.csv`, id)));
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([201, 409, 409, 409]);
    expect(fs.readdirSync(env.paths.originalDir(id))).toHaveLength(1);
    expect(await env.prisma.sourceFile.count({ where: { projectId: id } })).toBe(1);
  });

  it("never lets the uploaded name influence the stored path", async () => {
    const res = await upload("a,b\n1,2\n", "..\\..\\evil.csv");
    expect(res.status).toBe(201);
    expect(res.body.data.originalName).toBe("evil.csv");
    const stored = fs.readdirSync(env.paths.originalDir(pid));
    expect(stored).toContain(`${res.body.data.id}.csv`);
    expect(fs.existsSync(path.join(env.paths.projectDir(pid), "..", "evil.csv"))).toBe(false);
  });

  it("404 for unknown project / file, 400 for malformed ids, no stray files", async () => {
    expect((await upload("a\n1\n", "x.csv", "clzzzzzzzzzzzzzzzzzzzzzzz")).status).toBe(404);
    expect(fs.existsSync(env.paths.projectDir("clzzzzzzzzzzzzzzzzzzzzzzz"))).toBe(false);
    expect((await request(env.app).get(url("/clzzzzzzzzzzzzzzzzzzzzzzz"))).status).toBe(404);
    expect((await request(env.app).get(url("/..%2F..%2Fx/preview"))).status).toBe(400);
    expect((await request(env.app).get("/api/projects/clzzzzzzzzzzzzzzzzzzzzzzz/files")).status).toBe(404);
  });

  it("does not expose another project's file", async () => {
    const other = await request(env.app).post("/api/projects").send({ name: "Other project" });
    const mine = await upload("k\n1\n", "mine.csv");
    const res = await request(env.app).get(`/api/projects/${other.body.data.id}/files/${mine.body.data.id}`);
    expect(res.status).toBe(404);
  });

  it("blocks uploads to an archived project", async () => {
    const p = await request(env.app).post("/api/projects").send({ name: "Archived one" });
    await request(env.app).patch(`/api/projects/${p.body.data.id}`).send({ archived: true });
    const res = await upload("a\n1\n", "x.csv", p.body.data.id);
    expect(res.status).toBe(409);
    expect(fs.readdirSync(env.paths.originalDir(p.body.data.id))).toEqual([]);
  });
});

describe("deleting", () => {
  it("deleting a file removes its row, original and processed data", async () => {
    const up = await upload("z\n9\n", "del.csv");
    const id = up.body.data.id;
    expect((await request(env.app).delete(url(`/${id}`))).status).toBe(204);
    expect(fs.existsSync(path.join(env.paths.originalDir(pid), `${id}.csv`))).toBe(false);
    expect(fs.existsSync(env.paths.processedDir(pid, id))).toBe(false);
    expect((await request(env.app).get(url(`/${id}`))).status).toBe(404);
    expect((await request(env.app).delete(url(`/${id}`))).status).toBe(404);
    // the same bytes can be uploaded again after deletion
    expect((await upload("z\n9\n", "del.csv")).status).toBe(201);
  });

  it("deleting a project removes its file rows and folder", async () => {
    const p = await request(env.app).post("/api/projects").send({ name: "Doomed" });
    await upload("q\n1\n", "q.csv", p.body.data.id);
    expect(await env.prisma.sourceFile.count({ where: { projectId: p.body.data.id } })).toBe(1);
    expect((await request(env.app).delete(`/api/projects/${p.body.data.id}`)).status).toBe(204);
    expect(await env.prisma.sourceFile.count({ where: { projectId: p.body.data.id } })).toBe(0);
    expect(fs.existsSync(env.paths.projectDir(p.body.data.id))).toBe(false);
  });
});
