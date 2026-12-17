import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let pid: string;

beforeAll(async () => {
  env = await createTestEnv();
  pid = (await request(env.app).post("/api/projects").send({ name: "Metafield tests" })).body.data.id;
});
afterAll(() => env.cleanup());

const upload = (content: string, filename: string, projectId = pid) =>
  request(env.app).post(`/api/projects/${projectId}/files`).attach("file", Buffer.from(content), { filename });
const url = (fileId: string, suffix = "", projectId = pid) => `/api/projects/${projectId}/files/${fileId}/metafields${suffix}`;
const mapColumn = (fileId: string, body: object, projectId = pid) =>
  request(env.app).put(`/api/projects/${projectId}/files/${fileId}/mapping/column`).send(body);

interface Def {
  id: string; source: { kind: string; column: string; key: string; label: string };
  stats: { type: string; fillRate: number; nonEmpty: number; samples: string[] };
  destination: string; targetField: string | null; targetLabel: string | null; config: Record<string, string> | null;
  ownerType: string; namespace: string; key: string; name: string; type: string; status: string; confidence: string; reason: string;
  isVariantAxis: boolean; typeWarning: string | null; conflict: string | null; sharedWith: string | null;
}
const byLabel = (body: { definitions: Def[] }, label: string) => body.definitions.find((d) => d.source.label === label)!;

/** A small Magento-style export: packed attributes, packed variations, and a plain custom column. */
function magentoCsv(rows = 30) {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = ["sku,attribute_set_code,product_websites,product_type,name,price,url_key,country_of_manufacture,additional_attributes,configurable_variations"];
  for (let i = 1; i <= rows; i++) {
    const parent = i % 5 === 0;
    const attrs = [
      `bestseller=${i % 2 ? "Yes" : "No"}`,
      `color=#B8B0A0,#B8B0${String(i).padStart(2, "0")}`,
      `cost=${1000 + i}.000000`,
      `dna=<ul><li>Smooth, stretchy fabric ${i}</li><li> Flat-front, 4-pocket</li></ul>`,
      `gender=${i % 2 ? "Men" : "Women"}`,
      `gtin=${String(195253900000 + i)}`,
      `size=${["S", "M", "L"][i % 3]}`,
      `sport=${i % 2 ? "Golf|Training" : "Running|Training"}`,
      ...(i === 1 ? ["one_off=only here"] : []),
    ].join(",");
    lines.push([
      `SKU${i}`, "Default", "base", parent ? "configurable" : "simple", `Shirt ${i}`, `${10 + i}.00`, `shirt-${i}`,
      ["US", "IN", "CN"][i % 3], q(attrs), parent ? q(`sku=SKU${i}-1,size=M,color=#111111,#222222|sku=SKU${i}-2,size=L,color=#333333,#444444`) : "",
    ].join(","));
  }
  return lines.join("\n");
}

describe("catalog", () => {
  it("lists metafield types, owner types and the default namespace", async () => {
    const res = await request(env.app).get("/api/metafield-types");
    expect(res.status).toBe(200);
    expect(res.body.data.defaultNamespace).toBe("custom");
    expect(res.body.data.ownerTypes).toEqual(["PRODUCT", "VARIANT"]);
    expect(res.body.data.types.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining(["single_line_text_field", "list.single_line_text_field", "metaobject_reference"]));
  });
});

describe("recommendations from a Magento-style file", () => {
  let fileId: string;
  const get = () => request(env.app).get(url(fileId));

  it("expands the packed attribute column into one recommendation per key, approving nothing", async () => {
    fileId = (await upload(magentoCsv(), "catalog.csv")).body.data.id;
    const res = await get();
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.packed).toEqual([{ column: "additional_attributes", rowsWithData: 30, keyCount: 9, truncated: false }]);
    expect(d.variantAxes.sort()).toEqual(["color", "size"]);
    expect(d.definitions.map((x: Def) => x.source.label).sort()).toEqual(["bestseller", "color", "cost", "dna", "gender", "gtin", "one_off", "size", "sport"]);
    expect(d.summary).toMatchObject({ total: 9, approved: 0, suggested: 9, excluded: 0, conflicts: 0 });
    expect(d.definitions.every((x: Def) => x.status === "SUGGESTED" && x.namespace === "custom" && x.ownerType === "PRODUCT")).toBe(true);
    expect(d.issues.map((i: { code: string }) => i.code)).toContain("UNREVIEWED");
  });

  it("recommends a key, name and type from the values", async () => {
    const d = (await get()).body.data;
    expect(byLabel(d, "bestseller")).toMatchObject({ key: "bestseller", name: "Bestseller", type: "boolean" });
    expect(byLabel(d, "cost")).toMatchObject({ type: "number_decimal" });
    expect(byLabel(d, "dna")).toMatchObject({ type: "multi_line_text_field" });
    expect(byLabel(d, "dna").stats.samples[0]).toBe("<ul><li>Smooth, stretchy fabric 1</li><li> Flat-front, 4-pocket</li></ul>"); // commas kept
    expect(byLabel(d, "gender")).toMatchObject({ type: "single_line_text_field" });
    expect(byLabel(d, "gtin")).toMatchObject({ type: "single_line_text_field" }); // identifier, not a number
    expect(byLabel(d, "sport")).toMatchObject({ type: "list.single_line_text_field" });
    expect(byLabel(d, "color").stats.samples[0]).toBe("#B8B0A0,#B8B001");
  });

  it("sends each attribute to its place in the product admin: tags, standard fields, options, metafields", async () => {
    const d = (await get()).body.data;
    // Yes/No badge flag -> product tag
    expect(byLabel(d, "bestseller")).toMatchObject({ destination: "tag", config: { tagMode: "flag", tag: "Bestseller" }, confidence: "high" });
    expect(byLabel(d, "bestseller").reason).toMatch(/Tags/);
    // barcode and cost have standard fields
    expect(byLabel(d, "gtin")).toMatchObject({ destination: "field", targetField: "variant.barcode", targetLabel: "Barcode (GTIN/EAN/UPC)", confidence: "high" });
    expect(byLabel(d, "cost")).toMatchObject({ destination: "field", targetField: "variant.cost" });
    // the attributes the source builds variants from -> options
    expect(byLabel(d, "size")).toMatchObject({ isVariantAxis: true, destination: "option", config: { optionName: "Size" }, confidence: "high" });
    expect(byLabel(d, "color")).toMatchObject({ destination: "option", config: { optionName: "Color" } });
    // no standard home -> metafield candidates
    expect(byLabel(d, "dna")).toMatchObject({ destination: "metafield", targetField: null, config: null });
    expect(byLabel(d, "gender")).toMatchObject({ destination: "metafield", isVariantAxis: false, confidence: "medium" });
    expect(byLabel(d, "gender").reason).toMatch(/No standard Shopify field/);
    expect(byLabel(d, "one_off").confidence).toBe("medium"); // 1 of 30 rows = 3%, above the 1% floor
    expect(d.summary.byDestination).toEqual({ metafield: 4, tag: 1, field: 2, option: 2 });
    expect(d.definitions.every((x: Def) => x.conflict === null)).toBe(true);
  });

  it("caches the attribute analysis and moves the project to the metafields step", async () => {
    expect(fs.existsSync(path.join(env.paths.processedDir(pid, fileId), "attributes.json"))).toBe(true);
    expect((await request(env.app).get(`/api/projects/${pid}`)).body.data.currentStep).toBe("METAFIELDS");
    const again = (await get()).body.data;
    expect(again.summary.total).toBe(9);
    expect(await env.prisma.metafieldDefinition.count({ where: { sourceFileId: fileId } })).toBe(9);
  });

  it("adds a whole column once the user marks it as a metafield, and removes it when they change their mind", async () => {
    await mapColumn(fileId, { column: "country_of_manufacture", targetType: "metafield" });
    let d = (await get()).body.data;
    const c = byLabel(d, "country_of_manufacture");
    expect(c).toMatchObject({ key: "country_of_manufacture", name: "Country of manufacture", type: "single_line_text_field", status: "SUGGESTED" });
    expect(c.source).toMatchObject({ kind: "column", key: "" });
    expect(c.reason).toMatch(/You marked this column/);
    expect(d.definitions[0].source.label).toBe("country_of_manufacture"); // whole columns first

    await mapColumn(fileId, { column: "country_of_manufacture", targetType: "ignore" });
    d = (await get()).body.data;
    expect(byLabel(d, "country_of_manufacture")).toBeUndefined();
    await mapColumn(fileId, { column: "country_of_manufacture", targetType: "metafield" });
  });

  it("saves edits and approves the definition", async () => {
    const d = (await get()).body.data;
    const res = await request(env.app).put(url(fileId, `/${byLabel(d, "gender").id}`)).send({
      namespace: "specs", key: "target_gender", name: "Gender", ownerType: "VARIANT", description: "Who it is for",
    });
    expect(res.status).toBe(200);
    expect(byLabel(res.body.data, "gender")).toMatchObject({
      namespace: "specs", key: "target_gender", name: "Gender", ownerType: "VARIANT", status: "APPROVED", confidence: "high",
    });
  });

  it("approving without edits keeps the recommendation's reason and confidence", async () => {
    const before = byLabel((await get()).body.data, "cost");
    const res = await request(env.app).put(url(fileId, `/${before.id}`)).send({ status: "APPROVED" });
    expect(byLabel(res.body.data, "cost")).toMatchObject({ status: "APPROVED", reason: before.reason, confidence: before.confidence });
  });

  it("warns when the chosen type does not fit the values", async () => {
    const d = (await get()).body.data;
    const res = await request(env.app).put(url(fileId, `/${byLabel(d, "dna").id}`)).send({ type: "number_integer" });
    expect(byLabel(res.body.data, "dna").typeWarning).toMatch(/not all whole numbers/);
    expect(res.body.data.issues.map((i: { code: string }) => i.code)).toContain("TYPE_MISMATCH");
    await request(env.app).put(url(fileId, `/${byLabel(d, "dna").id}`)).send({ type: "multi_line_text_field" });
  });

  it("rejects invalid input", async () => {
    const id = byLabel((await get()).body.data, "bestseller").id;
    const put = (body: object) => request(env.app).put(url(fileId, `/${id}`)).send(body);
    expect((await put({ namespace: "ab" })).status).toBe(400);
    expect((await put({ namespace: "shopify" })).status).toBe(400);
    expect((await put({ namespace: "app--123--x" })).status).toBe(400);
    expect((await put({ namespace: "has space" })).status).toBe(400);
    expect((await put({ key: "a" })).status).toBe(400);
    expect((await put({ key: "bad key!" })).status).toBe(400);
    expect((await put({ key: "k".repeat(65) })).status).toBe(400);
    expect((await put({ type: "list.boolean" })).status).toBe(400);
    expect((await put({ type: "nonsense" })).status).toBe(400);
    expect((await put({ ownerType: "ORDER" })).status).toBe(400);
    expect((await put({ name: "  " })).status).toBe(400);
    expect((await put({ status: "DONE" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect((await request(env.app).put(url(fileId, "/clzzzzzzzzzzzzzzzzzzzzzzz")).send({ name: "x" })).status).toBe(404);
    expect((await request(env.app).put(url(fileId, "/..%2Fx")).send({ name: "x" })).status).toBe(400);
    expect(byLabel((await get()).body.data, "bestseller")).toMatchObject({ namespace: "custom", key: "bestseller", status: "SUGGESTED" });
  });

  it("refuses a key that another definition in the file already uses (409)", async () => {
    const d = (await get()).body.data;
    const res = await request(env.app).put(url(fileId, `/${byLabel(d, "sport").id}`)).send({ key: "dna" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/already used by "dna"/);
    // the same key under another owner or namespace is fine
    const ok = await request(env.app).put(url(fileId, `/${byLabel(d, "sport").id}`)).send({ key: "dna", namespace: "flags" });
    expect(ok.status).toBe(200);
    await request(env.app).put(url(fileId, `/${byLabel(d, "sport").id}`)).send({ key: "sport", namespace: "custom" });
    // a tag row never clashes on a metafield key it is not using
    expect((await request(env.app).put(url(fileId, `/${byLabel(d, "bestseller").id}`)).send({ key: "dna" })).status).toBe(200);
    await request(env.app).put(url(fileId, `/${byLabel(d, "bestseller").id}`)).send({ key: "bestseller", status: "SUGGESTED" });
  });

  it("changes a destination and validates what it needs", async () => {
    const d = (await get()).body.data;
    const put = (label: string, body: object) => request(env.app).put(url(fileId, `/${byLabel(d, label).id}`)).send(body);

    // one tag per value, with a prefix
    const tag = await put("one_off", { destination: "tag", config: { tagMode: "value", prefix: "Note" } });
    expect(tag.status).toBe(200);
    expect(byLabel(tag.body.data, "one_off")).toMatchObject({ destination: "tag", config: { tagMode: "value", prefix: "Note" }, status: "APPROVED", targetField: null });
    expect(byLabel(tag.body.data, "one_off").reason).toMatch(/product tag/);

    // a flag tag on values that are not Yes/No gets a warning
    const flag = await put("one_off", { destination: "tag", config: { tagMode: "flag", tag: "Special" } });
    expect(byLabel(flag.body.data, "one_off")).toMatchObject({ config: { tagMode: "flag", tag: "Special" } });
    expect(byLabel(flag.body.data, "one_off").typeWarning).toMatch(/not Yes\/No/);

    // switching destination without a config falls back to sensible defaults
    const opt = await put("one_off", { destination: "option" });
    expect(byLabel(opt.body.data, "one_off")).toMatchObject({ destination: "option", config: { optionName: "One off" } });
    const back = await put("one_off", { destination: "metafield" });
    expect(byLabel(back.body.data, "one_off")).toMatchObject({ destination: "metafield", config: null, targetField: null });

    expect((await put("one_off", { destination: "field" })).status).toBe(400); // no field chosen
    expect((await put("one_off", { destination: "field", targetField: "media.src" })).status).toBe(400); // not an attribute field
    expect((await put("one_off", { destination: "field", targetField: "product.tags" })).status).toBe(400); // tags have their own destination
    expect((await put("one_off", { destination: "tag", config: { tagMode: "flag", tag: "a, b" } })).status).toBe(400);
    expect((await put("one_off", { destination: "tag", config: { tagMode: "flag", tag: "x".repeat(256) } })).status).toBe(400);
    expect((await put("one_off", { destination: "nowhere" })).status).toBe(400);
    const vendor = await put("one_off", { destination: "field", targetField: "product.vendor" });
    expect(byLabel(vendor.body.data, "one_off")).toMatchObject({ destination: "field", targetField: "product.vendor", targetLabel: "Vendor", config: null });
    await put("one_off", { destination: "metafield", status: "SUGGESTED" });
  });

  it("lets only one source feed a single-value Shopify field", async () => {
    const d = (await get()).body.data;
    const put = (label: string, body: object) => request(env.app).put(url(fileId, `/${byLabel(d, label).id}`)).send(body);
    // gtin already feeds Barcode
    const twin = await put("dna", { destination: "field", targetField: "variant.barcode" });
    expect(twin.status).toBe(409);
    expect(twin.body.error.message).toMatch(/already filled from "gtin"/);
    // the price column already feeds Variant price
    const column = await put("dna", { destination: "field", targetField: "variant.price" });
    expect(column.status).toBe(409);
    expect(column.body.error.message).toMatch(/already filled from the column "price"/);
    expect(byLabel((await get()).body.data, "dna")).toMatchObject({ destination: "metafield", targetField: null }); // unchanged by the refused edits
  });

  it("flags more than three variant options", async () => {
    const d = (await get()).body.data;
    const put = (label: string, body: object) => request(env.app).put(url(fileId, `/${byLabel(d, label).id}`)).send(body);
    await put("dna", { destination: "option" });
    const res = await put("sport", { destination: "option" });
    expect(res.body.data.issues.find((i: { code: string }) => i.code === "TOO_MANY_OPTIONS").level).toBe("error");
    await put("dna", { destination: "metafield", status: "SUGGESTED" });
    const ok = await put("sport", { destination: "metafield", status: "SUGGESTED" });
    expect(ok.body.data.issues.some((i: { code: string }) => i.code === "TOO_MANY_OPTIONS")).toBe(false);
  });

  it("excluded definitions free their key and carry no warnings", async () => {
    const d = (await get()).body.data;
    const dna = byLabel(d, "dna");
    const ex = await request(env.app).put(url(fileId, `/${dna.id}`)).send({ status: "EXCLUDED" });
    expect(byLabel(ex.body.data, "dna")).toMatchObject({ status: "EXCLUDED", conflict: null, typeWarning: null });
    const reuse = await request(env.app).put(url(fileId, `/${byLabel(d, "sport").id}`)).send({ key: "dna" });
    expect(reuse.status).toBe(200);
    // restoring dna now clashes with sport, which took its key
    const back = await request(env.app).put(url(fileId, `/${dna.id}`)).send({ status: "APPROVED" });
    expect(back.status).toBe(409);
    await request(env.app).put(url(fileId, `/${byLabel(d, "sport").id}`)).send({ key: "sport" });
  });

  it("bulk approve / exclude / restore", async () => {
    const d = (await get()).body.data;
    const ids = ["sport", "dna", "one_off"].map((l) => byLabel(d, l).id);
    const ap = await request(env.app).post(url(fileId, "/bulk")).send({ action: "approve", ids });
    expect(ap.status).toBe(200);
    expect(ap.body.data).toMatchObject({ changed: 3, skipped: [] });
    expect(byLabel(ap.body.data.metafields, "sport").status).toBe("APPROVED");

    const ex = await request(env.app).post(url(fileId, "/bulk")).send({ action: "exclude", ids: [byLabel(d, "one_off").id] });
    expect(byLabel(ex.body.data.metafields, "one_off").status).toBe("EXCLUDED");
    const re = await request(env.app).post(url(fileId, "/bulk")).send({ action: "restore", ids: [byLabel(d, "one_off").id] });
    expect(byLabel(re.body.data.metafields, "one_off").status).toBe("SUGGESTED");

    expect((await request(env.app).post(url(fileId, "/bulk")).send({ action: "approve", ids: [] })).status).toBe(400);
    expect((await request(env.app).post(url(fileId, "/bulk")).send({ action: "delete", ids })).status).toBe(400);
    // ids from nowhere are ignored, not an error
    const none = await request(env.app).post(url(fileId, "/bulk")).send({ action: "approve", ids: ["clzzzzzzzzzzzzzzzzzzzzzzz"] });
    expect(none.body.data.changed).toBe(0);
  });

  it("notes when an attribute the source uses for variants is not kept as an option", async () => {
    const d = (await get()).body.data;
    const asOption = await request(env.app).put(url(fileId, `/${byLabel(d, "color").id}`)).send({ status: "APPROVED" });
    expect(asOption.body.data.issues.map((i: { code: string }) => i.code)).not.toContain("AXIS_NOT_OPTION");
    const res = await request(env.app).put(url(fileId, `/${byLabel(d, "color").id}`)).send({ destination: "metafield" });
    expect(res.body.data.issues.map((i: { code: string }) => i.code)).toContain("AXIS_NOT_OPTION");
  });

  it("reuses approved definitions in a second file of the same project, and enforces one type per key", async () => {
    const second = (await upload(magentoCsv(12).replace(/Shirt/g, "Hat"), "catalog-2.csv")).body.data.id;
    const d = (await request(env.app).get(url(second))).body.data;
    const gender = byLabel(d, "gender");
    expect(gender).toMatchObject({ namespace: "specs", key: "target_gender", ownerType: "VARIANT", status: "SUGGESTED", confidence: "high" });
    expect(gender.reason).toMatch(/Reuses the decision approved for "catalog.csv"/);
    expect(gender.sharedWith).toBe("catalog.csv");
    expect(byLabel(d, "bestseller")).toMatchObject({ destination: "tag", namespace: "custom", key: "bestseller" }); // not approved in file 1: fresh recommendation
    expect(byLabel(d, "color")).toMatchObject({ destination: "metafield" }); // approved as a metafield in file 1: that decision is reused
    expect(byLabel(d, "color").reason).toMatch(/Reuses the decision/);

    const clash = await request(env.app).put(url(second, `/${gender.id}`)).send({ type: "number_integer" });
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toMatch(/already approved for "catalog.csv" with type single_line_text_field/);
    const fine = await request(env.app).put(url(second, `/${gender.id}`)).send({ status: "APPROVED" });
    expect(fine.status).toBe(200);
    await request(env.app).delete(`/api/projects/${pid}/files/${second}`);
    expect(await env.prisma.metafieldDefinition.count({ where: { sourceFileId: second } })).toBe(0);
  });

  it("reset discards decisions and recommends again", async () => {
    const res = await request(env.app).post(url(fileId, "/reset"));
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({ total: 10, approved: 0, suggested: 10, excluded: 0 });
    expect(byLabel(res.body.data, "gender")).toMatchObject({ namespace: "custom", key: "gender", ownerType: "PRODUCT" });
  });

  it("drops attribute recommendations when the packed column is no longer mapped as packed attributes", async () => {
    await mapColumn(fileId, { column: "additional_attributes", targetType: "ignore" });
    const d = (await get()).body.data;
    expect(d.packed).toEqual([]);
    expect(d.definitions.map((x: Def) => x.source.label)).toEqual(["country_of_manufacture"]);
    await mapColumn(fileId, { column: "additional_attributes", targetType: "shopify", targetField: "structure.attributesKeyValue" });
    expect((await get()).body.data.summary.total).toBe(10);
  });

  it("recomputes a stale attribute cache", async () => {
    const cache = path.join(env.paths.processedDir(pid, fileId), "attributes.json");
    fs.writeFileSync(cache, JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), version: 0, keys: [] }));
    expect((await get()).body.data.summary.total).toBe(10);
    fs.writeFileSync(cache, "{broken");
    expect((await get()).body.data.packed[0].keyCount).toBe(9);
  });
});

describe("files without metafield sources, and errors", () => {
  it("returns an empty list with a hint for a plain file", async () => {
    const id = (await upload("sku,name,price\nA,Shirt,10\nB,Hat,12\n", "plain.csv")).body.data.id;
    const res = await request(env.app).get(url(id));
    expect(res.status).toBe(200);
    expect(res.body.data.definitions).toEqual([]);
    expect(res.body.data.issues.map((i: { code: string }) => i.code)).toEqual(["NO_CANDIDATES"]);
  });

  it("survives several simultaneous first reads of the same file (no duplicate rows, no 500)", async () => {
    const id = (await upload(magentoCsv(8).replace(/Shirt/g, "Cap"), "parallel.csv")).body.data.id;
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => request(env.app).get(url(id))));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.every((r) => r.body.data.summary.total === 9)).toBe(true);
    expect(await env.prisma.metafieldDefinition.count({ where: { sourceFileId: id } })).toBe(9);
  });

  it("gives two same-slug sources different keys", async () => {
    const id = (await upload("sku,name,Fit Care,fit_care\nA,Shirt,x,y\nB,Hat,z,w\n", "dupes.csv")).body.data.id;
    await mapColumn(id, { column: "Fit Care", targetType: "metafield" });
    await mapColumn(id, { column: "fit_care", targetType: "metafield" });
    const d = (await request(env.app).get(url(id))).body.data;
    expect(d.definitions.map((x: Def) => x.key)).toEqual(["fit_care", "fit_care_2"]);
    expect(d.summary.conflicts).toBe(0);
  });

  it("404 / 409 / 400 for unknown, unparseable and malformed ids", async () => {
    expect((await request(env.app).get(url("clzzzzzzzzzzzzzzzzzzzzzzz"))).status).toBe(404);
    const bad = (await upload("{broken", "bad.json")).body.data.id;
    expect((await request(env.app).get(url(bad))).status).toBe(409);
    expect((await request(env.app).get(url("..%2Fx"))).status).toBe(400);
    expect((await request(env.app).post(url(bad, "/reset"))).status).toBe(409);
  });

  it("does not expose another project's definitions", async () => {
    const other = (await request(env.app).post("/api/projects").send({ name: "Other MF project" })).body.data.id;
    const mine = (await upload(magentoCsv(6), "mine.csv")).body.data.id;
    const defs = (await request(env.app).get(url(mine))).body.data.definitions as Def[];
    expect((await request(env.app).get(url(mine, "", other))).status).toBe(404);
    expect((await request(env.app).put(url(mine, `/${defs[0].id}`, other)).send({ name: "x" })).status).toBe(404);
  });

  it("deleting a project removes its definitions", async () => {
    const p = (await request(env.app).post("/api/projects").send({ name: "MF cleanup" })).body.data.id;
    const f = (await upload(magentoCsv(6), "c.csv", p)).body.data.id;
    await request(env.app).get(url(f, "", p));
    expect(await env.prisma.metafieldDefinition.count({ where: { projectId: p } })).toBeGreaterThan(0);
    expect((await request(env.app).delete(`/api/projects/${p}`)).status).toBe(204);
    expect(await env.prisma.metafieldDefinition.count({ where: { projectId: p } })).toBe(0);
  });
});
