import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let pid: string;

beforeAll(async () => {
  env = await createTestEnv();
  pid = (await request(env.app).post("/api/projects").send({ name: "Metaobject tests" })).body.data.id;
});
afterAll(() => env.cleanup());

const upload = (content: string, filename: string, projectId = pid) =>
  request(env.app).post(`/api/projects/${projectId}/files`).attach("file", Buffer.from(content), { filename });
const url = (fileId: string, suffix = "", projectId = pid) => `/api/projects/${projectId}/files/${fileId}/metaobjects${suffix}`;
const mfUrl = (fileId: string, suffix = "") => `/api/projects/${pid}/files/${fileId}/metafields${suffix}`;

interface Field { key: string; name: string; type: string; from: string | null }
interface Mo {
  id: string; kind: string; type: string; name: string; displayField: string; fields: Field[]; list: boolean; status: string; confidence: string; reason: string;
  entryCount: number; referencingRows: number; consistency: number | null;
  sampleEntries: { handle: string; display: string; values: Record<string, unknown>; referencedBy: number }[];
  reference: { source: string; metafield: string; ownerType: string; referenceType: string; rows: number } | null;
  absorbedSources: string[]; conflict: string | null;
}
const byType = (body: { definitions: Mo[] }, type: string) => body.definitions.find((d) => d.type === type)!;

/** Magento-style export whose packed attributes contain every kind of metaobject candidate. */
function csv(rows = 60) {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = ["sku,attribute_set_code,product_websites,product_type,name,price,url_key,additional_attributes"];
  const brands = [["Acme", "/logos/acme.png", "US"], ["Bolt", "/logos/bolt.png", "DE"], ["Cora", "/logos/cora.png", "IN"]];
  for (let i = 1; i <= rows; i++) {
    const b = brands[i % 3];
    const swatches = i % 2 ? [{ code: "red", hex: "#FF0000" }, { code: "blue", hex: "#0000FF" }] : [{ code: "red", hex: "#FF0000" }];
    const attrs = [
      `bestseller=${i % 2 ? "Yes" : "No"}`,
      `designer_country=${b[2]}`, `designer_logo=${b[1]}`, `designer_name=${b[0]}`,
      `fabric_note=Note number ${i}`,
      `gender=${i % 2 ? "Men" : "Women"}`,
      `size_chart_guide=${i % 2 ? "size_guide_men" : "size_guide_women"}`,
      `sport=${i % 2 ? "Golf|Training" : "Running|Training"}`,
      `supplier_name=${["North", "South"][i % 2]}`, `supplier_ref=REF-${i}`,
      `swatches=${JSON.stringify(swatches)}`,
    ].join(",");
    lines.push([`SKU${i}`, "Default", "base", "simple", `Shirt ${i}`, `${10 + i}.00`, `shirt-${i}`, q(attrs)].join(","));
  }
  return lines.join("\n");
}

describe("detection on a Magento-style file", () => {
  let fileId: string;
  const get = () => request(env.app).get(url(fileId));

  it("finds groups, JSON records and reused value lists among the attributes kept as metafields", async () => {
    fileId = (await upload(csv(), "catalog.csv")).body.data.id;
    const res = await get();
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.definitions.map((x: Mo) => `${x.kind}:${x.type}`).sort()).toEqual([
      "group:designer", "json:swatches", "values:gender", "values:size_chart_guide", "values:sport", "values:supplier_name",
    ]);
    expect(d.summary).toMatchObject({ total: 6, approved: 0, suggested: 6, excluded: 0, entries: 0 });
    expect(d.definitions.every((x: Mo) => x.status === "SUGGESTED" && x.conflict === null)).toBe(true);
    expect(d.definitions[0].type).toBe("designer"); // most confident first
    expect(d.issues.map((i: { code: string }) => i.code)).toEqual(["UNREVIEWED"]);
  });

  it("builds a multi-field metaobject from a consistent attribute group", async () => {
    const brand = byType((await get()).body.data, "designer");
    expect(brand).toMatchObject({ kind: "group", name: "Designer", displayField: "name", confidence: "high", entryCount: 3, referencingRows: 60, consistency: 1, list: false });
    expect(brand.fields.map((f) => [f.key, f.from])).toEqual([["name", "designer_name"], ["country", "designer_country"], ["logo", "designer_logo"]]);
    expect(brand.reference).toEqual({ source: "designer_name", metafield: "custom.designer_name", ownerType: "PRODUCT", referenceType: "metaobject_reference", rows: 60 });
    expect(brand.absorbedSources.sort()).toEqual(["designer_country", "designer_logo"]);
    expect(brand.sampleEntries.find((e) => e.display === "Acme")).toMatchObject({ handle: "acme", referencedBy: 20, values: { name: "Acme", logo: "/logos/acme.png", country: "US" } });
  });

  it("drops a group whose members do not belong together, keeping the key as a plain value list", async () => {
    const d = (await get()).body.data;
    expect(d.definitions.some((x: Mo) => x.type === "supplier")).toBe(false); // supplier_ref differs on every row
    expect(byType(d, "supplier_name")).toMatchObject({ kind: "values", entryCount: 2 });
    expect(d.definitions.some((x: Mo) => x.type === "designer_name")).toBe(false); // covered by the brand group
  });

  it("builds fields from JSON records and references them as a list", async () => {
    const sw = byType((await get()).body.data, "swatches");
    expect(sw).toMatchObject({ kind: "json", list: true, entryCount: 2, displayField: "code" });
    expect(sw.fields).toEqual([
      { key: "code", name: "Code", type: "single_line_text_field", from: "code" },
      { key: "hex", name: "Hex", type: "color", from: "hex" },
    ]);
    expect(sw.reference?.referenceType).toBe("list.metaobject_reference");
    expect(sw.sampleEntries[0]).toMatchObject({ handle: "red", display: "red", referencedBy: 60, values: { code: "red", hex: "#FF0000" } });
  });

  it("treats reused value lists as optional, with the reason, and splits pipe lists", async () => {
    const d = (await get()).body.data;
    expect(byType(d, "size_chart_guide")).toMatchObject({ kind: "values", confidence: "medium", entryCount: 2, list: false });
    expect(byType(d, "size_chart_guide").reference?.metafield).toBe("custom.size_chart_guide");
    expect(byType(d, "gender")).toMatchObject({ confidence: "low" });
    expect(byType(d, "sport")).toMatchObject({ list: true, entryCount: 3 });
    expect(byType(d, "sport").sampleEntries[0]).toMatchObject({ display: "Training", referencedBy: 60 });
  });

  it("ignores attributes that are not metafields, unique values and tags", async () => {
    const types = (await get()).body.data.definitions.map((x: Mo) => x.type);
    for (const t of ["bestseller", "fabric_note", "supplier_ref"]) expect(types).not.toContain(t);
  });

  it("caches the extraction, moves the project step, and survives simultaneous reads", async () => {
    expect(fs.existsSync(path.join(env.paths.processedDir(pid, fileId), "metaobjects.json"))).toBe(true);
    expect((await request(env.app).get(`/api/projects/${pid}`)).body.data.currentStep).toBe("METAOBJECTS");
    const many = await Promise.all([1, 2, 3, 4].map(() => get()));
    expect(many.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await env.prisma.metaobjectDefinition.count({ where: { sourceFileId: fileId } })).toBe(6);
  });

  it("lists entries page by page", async () => {
    const brand = byType((await get()).body.data, "designer");
    const all = await request(env.app).get(url(fileId, `/${brand.id}/entries`));
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({ total: 3, available: 3, offset: 0, limit: 50 });
    expect(all.body.data.entries.map((e: { handle: string }) => e.handle).sort()).toEqual(["acme", "bolt", "cora"]);
    const page = await request(env.app).get(url(fileId, `/${brand.id}/entries?offset=2&limit=1`));
    expect(page.body.data.entries).toHaveLength(1);
    expect((await request(env.app).get(url(fileId, `/${brand.id}/entries?limit=500`))).status).toBe(400);
    expect((await request(env.app).get(url(fileId, "/clzzzzzzzzzzzzzzzzzzzzzzz/entries"))).status).toBe(404);
  });

  it("definition builder: rename, re-key fields, add an empty field; saving approves", async () => {
    const brand = byType((await get()).body.data, "designer");
    const res = await request(env.app).put(url(fileId, `/${brand.id}`)).send({
      type: "product_brand", name: "Product brand", displayField: "title",
      fields: [
        { key: "title", name: "Title", type: "single_line_text_field", from: "designer_name" },
        { key: "logo", name: "Logo", type: "single_line_text_field", from: "designer_logo" },
        { key: "story", name: "Brand story", type: "multi_line_text_field", from: null },
      ],
    });
    expect(res.status).toBe(200);
    const b = byType(res.body.data, "product_brand");
    expect(b).toMatchObject({ name: "Product brand", displayField: "title", status: "APPROVED", confidence: "high" });
    expect(b.fields.map((f) => f.key)).toEqual(["title", "logo", "story"]);
    expect(b.sampleEntries.find((e) => e.handle === "acme")!.values).toEqual({ title: "Acme", logo: "/logos/acme.png", story: null });
    expect(res.body.data.summary).toMatchObject({ approved: 1, entries: 3 });
    const entries = await request(env.app).get(url(fileId, `/${b.id}/entries`));
    expect(entries.body.data.fields.map((f: Field) => f.key)).toEqual(["title", "logo", "story"]);
  });

  it("rejects invalid definitions", async () => {
    const d = (await get()).body.data;
    const b = byType(d, "product_brand");
    const put = (body: object, id = b.id) => request(env.app).put(url(fileId, `/${id}`)).send(body);
    const f = (key: string, from: string | null, type = "single_line_text_field") => ({ key, name: key, type, from });
    expect((await put({ type: "Bad Type" })).status).toBe(400);
    expect((await put({ type: "ab" })).status).toBe(400);
    expect((await put({ name: "  " })).status).toBe(400);
    expect((await put({ fields: [] })).status).toBe(400);
    expect((await put({ fields: [f("title", "designer_name"), f("title", "designer_logo")] })).status).toBe(400); // duplicate key
    expect((await put({ fields: [f("title", "designer_name"), f("x1", "not_a_source")] })).status).toBe(400);
    expect((await put({ fields: [f("title", "designer_name"), f("again", "designer_name")] })).status).toBe(400); // same value twice
    expect((await put({ fields: [f("title", "designer_name", "nonsense")] })).status).toBe(400);
    expect((await put({ fields: [f("Title", "designer_name")] })).status).toBe(400); // upper case key
    expect((await put({ fields: [f("logo", "designer_logo")], displayField: "logo" })).status).toBe(400); // identifying field removed
    expect((await put({ displayField: "story" })).status).toBe(400); // an empty field cannot name the entry
    expect((await put({ displayField: "missing" })).status).toBe(400);
    expect((await put({ status: "DONE" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect((await put({ name: "x" }, "clzzzzzzzzzzzzzzzzzzzzzzz")).status).toBe(404);
    expect((await put({ name: "x" }, "..%2Fx")).status).toBe(400);
    expect(byType((await get()).body.data, "product_brand").fields.map((x) => x.key)).toEqual(["title", "logo", "story"]);
  });

  it("refuses a type another metaobject in the file already uses (409)", async () => {
    const d = (await get()).body.data;
    const res = await request(env.app).put(url(fileId, `/${byType(d, "gender").id}`)).send({ type: "product_brand" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/already used by "Product brand"/);
  });

  it("approve, exclude and restore through the status", async () => {
    const d = (await get()).body.data;
    const guide = byType(d, "size_chart_guide");
    const ap = await request(env.app).put(url(fileId, `/${guide.id}`)).send({ status: "APPROVED" });
    expect(byType(ap.body.data, "size_chart_guide")).toMatchObject({ status: "APPROVED", reason: guide.reason, confidence: guide.confidence });
    expect(ap.body.data.summary).toMatchObject({ approved: 2, entries: 5 });
    const ex = await request(env.app).put(url(fileId, `/${byType(d, "gender").id}`)).send({ status: "EXCLUDED" });
    expect(byType(ex.body.data, "gender")).toMatchObject({ status: "EXCLUDED", conflict: null });
    expect(ex.body.data.summary.excluded).toBe(1);
    const re = await request(env.app).put(url(fileId, `/${byType(d, "gender").id}`)).send({ status: "SUGGESTED" });
    expect(byType(re.body.data, "gender").status).toBe("SUGGESTED");
  });

  it("follows the attribute decisions: a source that stops being a metafield loses its metaobject", async () => {
    const mfs = (await request(env.app).get(mfUrl(fileId))).body.data.definitions as { id: string; source: { label: string } }[];
    const gender = mfs.find((m) => m.source.label === "gender")!;
    await request(env.app).put(mfUrl(fileId, `/${gender.id}`)).send({ destination: "tag", config: { tagMode: "value" } });
    let d = (await get()).body.data;
    expect(d.definitions.some((x: Mo) => x.type === "gender")).toBe(false);
    await request(env.app).put(mfUrl(fileId, `/${gender.id}`)).send({ status: "EXCLUDED" });
    await request(env.app).put(mfUrl(fileId, `/${gender.id}`)).send({ destination: "metafield", status: "SUGGESTED" });
    d = (await get()).body.data;
    expect(byType(d, "gender")).toMatchObject({ status: "SUGGESTED", kind: "values" });
    // decisions on the others were kept
    expect(byType(d, "product_brand").status).toBe("APPROVED");
    expect(byType(d, "size_chart_guide").status).toBe("APPROVED");
  });

  it("reset discards decisions and detects again", async () => {
    const res = await request(env.app).post(url(fileId, "/reset"));
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({ total: 6, approved: 0, suggested: 6 });
    expect(byType(res.body.data, "designer")).toMatchObject({ name: "Designer", displayField: "name" });
  });

  it("recomputes a broken cache", async () => {
    fs.writeFileSync(path.join(env.paths.processedDir(pid, fileId), "metaobjects.json"), "{broken");
    expect((await get()).body.data.summary.total).toBe(6);
  });
});

describe("files without candidates, errors and cleanup", () => {
  it("returns an empty list with a hint", async () => {
    const id = (await upload("sku,name,price\nA,Shirt,10\nB,Hat,12\n", "plain.csv")).body.data.id;
    const res = await request(env.app).get(url(id));
    expect(res.status).toBe(200);
    expect(res.body.data.definitions).toEqual([]);
    expect(res.body.data.issues.map((i: { code: string }) => i.code)).toEqual(["NO_CANDIDATES"]);
  });

  it("uses whole columns the user marked as metafields too", async () => {
    const lines = ["sku,name,price,care_guide"];
    for (let i = 0; i < 40; i++) lines.push(`S${i},Shirt ${i},10,${["wash-cold", "dry-clean"][i % 2]}`);
    const id = (await upload(lines.join("\n"), "cols.csv")).body.data.id;
    expect((await request(env.app).get(url(id))).body.data.definitions).toEqual([]); // not a metafield yet
    await request(env.app).put(`/api/projects/${pid}/files/${id}/mapping/column`).send({ column: "care_guide", targetType: "metafield" });
    const d = (await request(env.app).get(url(id))).body.data;
    expect(byType(d, "care_guide")).toMatchObject({ kind: "values", entryCount: 2, confidence: "medium" });
    expect(byType(d, "care_guide").reference).toMatchObject({ source: "care_guide", metafield: "custom.care_guide" });
  });

  it("404 / 409 / 400 for unknown, unparseable and malformed ids; other projects cannot read", async () => {
    expect((await request(env.app).get(url("clzzzzzzzzzzzzzzzzzzzzzzz"))).status).toBe(404);
    const bad = (await upload("{broken", "bad.json")).body.data.id;
    expect((await request(env.app).get(url(bad))).status).toBe(409);
    expect((await request(env.app).post(url(bad, "/reset"))).status).toBe(409);
    expect((await request(env.app).get(url("..%2Fx"))).status).toBe(400);
    const other = (await request(env.app).post("/api/projects").send({ name: "Other MO project" })).body.data.id;
    const mine = (await upload(csv(30).replace(/Shirt/g, "Cap"), "mine.csv")).body.data.id;
    expect((await request(env.app).get(url(mine, "", other))).status).toBe(404);
  });

  it("deleting a file or project removes its metaobject definitions", async () => {
    const p = (await request(env.app).post("/api/projects").send({ name: "MO cleanup" })).body.data.id;
    const f = (await upload(csv(30), "a.csv", p)).body.data.id;
    const g = (await upload(csv(30).replace(/Shirt/g, "Hat"), "b.csv", p)).body.data.id;
    await request(env.app).get(url(f, "", p));
    await request(env.app).get(url(g, "", p));
    expect(await env.prisma.metaobjectDefinition.count({ where: { sourceFileId: f } })).toBeGreaterThan(0);
    await request(env.app).delete(`/api/projects/${p}/files/${f}`);
    expect(await env.prisma.metaobjectDefinition.count({ where: { sourceFileId: f } })).toBe(0);
    expect(await env.prisma.metaobjectDefinition.count({ where: { projectId: p } })).toBeGreaterThan(0);
    expect((await request(env.app).delete(`/api/projects/${p}`)).status).toBe(204);
    expect(await env.prisma.metaobjectDefinition.count({ where: { projectId: p } })).toBe(0);
  });
});
