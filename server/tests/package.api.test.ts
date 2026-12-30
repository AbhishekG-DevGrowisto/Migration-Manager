import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv } from "./helpers.js";

let env: Awaited<ReturnType<typeof createTestEnv>>;
let pid: string;

beforeAll(async () => {
  env = await createTestEnv();
  pid = (await request(env.app).post("/api/projects").send({ name: "Package tests" })).body.data.id;
});
afterAll(() => env.cleanup());

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const HEAD = "sku,store_view_code,product_type,name,price,special_price,url_key,visibility,categories,base_image,additional_images,weight,qty,description,additional_attributes,configurable_variations";

/** Magento-style export: one configurable with three variants, a store-view override, a simple product and a grouped one. */
function magento() {
  const variations = "sku=TEE-S-RED,size=S,color=Red|sku=TEE-M-RED,size=M,color=Red|sku=TEE-S-BLUE,size=S,color=Blue";
  const rows = [
    ["TEE", "", "configurable", "Classic Tee", "20.00", "", "classic-tee", "Catalog, Search", "Default Category/Men,Default Category/Men/Tops", "/t/tee.jpg", "/t/tee-2.jpg|/t/tee-3.jpg", "", "", "<p>Soft cotton</p>", "brand_name=Acme,bestseller=Yes", variations],
    ["TEE-S-RED", "", "simple", "Classic Tee S Red", "20.00", "15.00", "classic-tee-s-red", "Not Visible Individually", "", "/t/tee-red.jpg", "", "0.3", "10", "", "size=S,color=Red", ""],
    ["TEE-M-RED", "", "simple", "Classic Tee M Red", "20.00", "", "classic-tee-m-red", "Not Visible Individually", "", "", "", "0.3", "5", "", "size=M,color=Red", ""],
    ["TEE-S-BLUE", "", "simple", "Classic Tee S Blue", "22.00", "", "classic-tee-s-blue", "Not Visible Individually", "", "", "", "0.3", "0", "", "size=S,color=Blue", ""],
    ["TEE", "fr", "configurable", "Tee FR", "20.00", "", "classic-tee", "", "", "", "", "", "", "", "", ""],
    ["HAT-1", "", "simple", "Sun Hat", "12.5", "", "sun-hat", "Catalog, Search", "Default Category/Accessories", "/h/hat.jpg", "", "0.1", "3", "<p>Shade</p>", "brand_name=Bolt", ""],
    ["GRP-1", "", "grouped", "Gift Set", "0", "", "gift-set", "Catalog, Search", "", "", "", "", "", "", "", ""],
  ];
  return [HEAD, ...rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? q(c) : c)).join(","))].join("\n");
}

const upload = (content: string, filename: string, projectId = pid) =>
  request(env.app).post(`/api/projects/${projectId}/files`).attach("file", Buffer.from(content), { filename });
const base = (fileId: string, suffix = "", projectId = pid) => `/api/projects/${projectId}/files/${fileId}${suffix}`;
const get = (fileId: string, suffix: string) => request(env.app).get(base(fileId, suffix));

interface Rule { code: string; level: string; count: number }
interface Product {
  handle: string; title: string; vendor: string | null; tags: string[]; optionNames: string[]; collections: string[];
  variants: { sku: string; price: string; compareAtPrice: string | null; options: string[]; inventoryQuantity: number | null }[];
  media: { src: string }[]; metafields: { key: string; type: string; value: string | null; ref?: { type: string; handles: string[] } }[];
}
const ruleCodes = (body: { data: { run: { rules: Rule[] } } }) => body.data.run.rules.map((r) => r.code);

/** approve every mapping suggestion and every metafield/attribute recommendation, as a user clicking "Approve all" would */
async function approveEverything(fileId: string) {
  await request(env.app).post(base(fileId, "/mapping/approve")).send({ minConfidence: "low" });
  const defs = (await get(fileId, "/metafields")).body.data.definitions as { id: string }[];
  if (defs.length > 0) await request(env.app).post(base(fileId, "/metafields/bulk")).send({ action: "approve", ids: defs.map((d) => d.id) });
}

describe("products built from a Magento-style export", () => {
  let fileId: string;
  const products = async (query = "") => (await get(fileId, `/products${query}`)).body.data as { items: Product[]; total: number; stats: Record<string, number> };

  it("builds products, variants and sale prices from the parent/child structure and skips store-view overrides", async () => {
    fileId = (await upload(magento(), "magento.csv")).body.data.id;
    const d = await products();
    expect(d.total).toBe(2);
    expect(d.stats).toMatchObject({ rowsRead: 7, skippedStoreView: 1, products: 2, variants: 4, salePricesApplied: 1 });
    expect(d.stats).toMatchObject({ skippedType: [{ type: "grouped", count: 1 }] });
    const tee = d.items.find((p) => p.handle === "classic-tee")!;
    expect(tee.variants.map((v) => v.sku)).toEqual(["TEE-S-RED", "TEE-M-RED", "TEE-S-BLUE"]);
    expect(tee.variants[0]).toMatchObject({ price: "15.00", compareAtPrice: "20.00", inventoryQuantity: 10 }); // the sale price becomes the price
    expect(tee.variants[1]).toMatchObject({ price: "20.00", compareAtPrice: null });
    expect(tee.collections).toEqual(["Men", "Men - Tops"]); // the Magento root is dropped, the path becomes a readable title
    expect(tee.media.map((m) => m.src)).toEqual(["/t/tee.jpg", "/t/tee-2.jpg", "/t/tee-3.jpg", "/t/tee-red.jpg"]);
  });

  it("filters and pages the preview", async () => {
    expect((await products("?q=hat")).items.map((p) => p.handle)).toEqual(["sun-hat"]);
    expect((await products("?q=TEE-M-RED")).items.map((p) => p.handle)).toEqual(["classic-tee"]); // by SKU
    expect((await products("?limit=1&offset=1")).items.map((p) => p.handle)).toEqual(["sun-hat"]);
    expect((await products("?q=nothing-matches")).total).toBe(0);
    expect((await get(fileId, "/products?limit=500")).status).toBe(400);
  });

  it("uses the source's variation axes as options, but not recommendations the user has not approved", async () => {
    const tee = (await products()).items.find((p) => p.handle === "classic-tee")!;
    expect(tee.optionNames).toEqual(["Size", "Color"]); // Shopify cannot hold variants without options
    expect(tee.variants.map((v) => v.options)).toEqual([["S", "Red"], ["M", "Red"], ["S", "Blue"]]);
    expect(tee.vendor).toBeNull(); // brand_name is only a suggestion
    const res = await request(env.app).post(base(fileId, "/validation/run"));
    expect(res.status).toBe(200);
    const codes = ruleCodes(res.body);
    expect(codes).toEqual(expect.arrayContaining(["OPTIONS_FROM_VARIATIONS", "IMAGE_URL_SKIPPED", "MAPPING_UNAPPROVED", "METAFIELD_UNREVIEWED"]));
    expect(codes).not.toContain("VARIANTS_WITHOUT_OPTIONS");
    expect(res.body.data.run).toMatchObject({ products: 2, variants: 4, stale: false });
    expect(res.body.data.run.errors).toBeGreaterThanOrEqual(1); // image paths are now notes, so only the unapproved decisions block
    // errors first
    expect(res.body.data.run.rules[0].level).toBe("error");
  });

  it("refuses to generate a package while there are errors, and before any validation", async () => {
    const blocked = await request(env.app).post(base(fileId, "/package"));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/error\(s\)/);
    const fresh = (await upload(magento().replace(/TEE/g, "SHIRT"), "fresh.csv")).body.data.id;
    const none = await request(env.app).post(base(fresh, "/package"));
    expect(none.status).toBe(409);
    expect(none.body.error.message).toMatch(/Run validation/);
  });

  it("lists the stored examples of a rule, with filters and paging", async () => {
    // relative image paths without a base URL are a note, not an error (Magento exports hold paths only)
    const res = await get(fileId, "/validation/issues?code=IMAGE_URL_SKIPPED");
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.items[0]).toMatchObject({ code: "IMAGE_URL_SKIPPED", level: "info", handle: "classic-tee" });
    expect(res.body.data.items[0].message).toMatch(/relative path/);
    expect(ruleCodes((await get(fileId, "/validation")).body)).not.toContain("IMAGE_URL_INVALID");
    const errors = await get(fileId, "/validation/issues?level=error");
    expect(errors.body.data.items.every((i: { level: string }) => i.level === "error")).toBe(true);
    expect((await get(fileId, "/validation/issues?limit=1")).body.data.items).toHaveLength(1);
    expect((await get(fileId, "/validation/issues?level=fatal")).status).toBe(400);
    expect((await get(fileId, "/validation/issues?code=bad-code")).status).toBe(400);
  });

  it("an image base URL turns relative paths into absolute ones, and is validated", async () => {
    expect((await request(env.app).put(base(fileId, "/settings")).send({ imageBaseUrl: "not a url" })).status).toBe(400);
    expect((await request(env.app).put(base(fileId, "/settings")).send({ imageBaseUrl: "ftp://x.test" })).status).toBe(400);
    expect((await request(env.app).put(base(fileId, "/settings")).send({})).status).toBe(400);
    const ok = await request(env.app).put(base(fileId, "/settings")).send({ imageBaseUrl: "https://cdn.example.com/media/" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.imageBaseUrl).toBe("https://cdn.example.com/media/");
    const tee = (await products()).items.find((p) => p.handle === "classic-tee")!;
    expect(tee.media[0].src).toBe("https://cdn.example.com/media/t/tee.jpg");
    // the previous validation no longer describes the data
    expect((await get(fileId, "/validation")).body.data.run.stale).toBe(true);
  });

  it("uses approved options, vendor and tags, and validates clean", async () => {
    await approveEverything(fileId);
    const d = await products();
    const tee = d.items.find((p) => p.handle === "classic-tee")!;
    expect(tee.optionNames).toEqual(["Size", "Color"]);
    expect(tee.variants.map((v) => v.options)).toEqual([["S", "Red"], ["M", "Red"], ["S", "Blue"]]);
    expect(tee.vendor).toBe("Acme");
    expect(tee.tags).toEqual(["Bestseller"]);
    const hat = d.items.find((p) => p.handle === "sun-hat")!;
    expect(hat.optionNames).toEqual([]);
    expect(hat.vendor).toBe("Bolt");
    expect(hat.tags).toEqual([]);

    const res = await request(env.app).post(base(fileId, "/validation/run"));
    expect(res.body.data.run).toMatchObject({ errors: 0, stale: false });
    expect(ruleCodes(res.body)).not.toContain("IMAGE_URL_INVALID");
    expect(ruleCodes(res.body)).not.toContain("IMAGE_URL_SKIPPED");
    expect(ruleCodes(res.body)).toContain("WEIGHT_NO_UNIT");
    expect((await request(env.app).get(`/api/projects/${pid}`)).body.data).toMatchObject({ currentStep: "VALIDATION", status: "READY" });
  });

  let packageId: string;
  it("generates the package: CSV, JSON lines, definitions, manifest", async () => {
    const res = await request(env.app).post(base(fileId, "/package"));
    expect(res.status).toBe(201);
    const pkg = res.body.data.package;
    packageId = pkg.id;
    expect(pkg).toMatchObject({ stale: false, counts: { products: 2, variants: 4, images: 5, metaobjectTypes: 0 } });
    expect(pkg.files.map((f: { name: string }) => f.name)).toEqual(
      expect.arrayContaining(["products.csv", "products.jsonl", "manifest.json", "metafield-definitions.json", "README.txt"]),
    );
    expect(pkg.files.every((f: { name: string; size: number }) => f.size > 0 || f.name.endsWith(".jsonl"))).toBe(true);
    expect((await request(env.app).get(`/api/projects/${pid}`)).body.data).toMatchObject({ currentStep: "PACKAGE", status: "EXPORTED" });

    const dir = path.join(env.root, "projects", pid, "exports", fileId, packageId);
    const csv = fs.readFileSync(path.join(dir, "products.csv"), "utf8").trim().split("\n");
    expect(csv[0]).toMatch(/^Handle,Title,Body \(HTML\),Vendor,/);
    expect(csv.length).toBe(1 + 4 + 1); // tee: 4 rows (3 variants, 4 images), hat: 1
    const teeRows = csv.filter((l) => l.startsWith("classic-tee,"));
    expect(teeRows).toHaveLength(4);
    expect(teeRows[0]).toContain("Classic Tee");
    expect(teeRows[0]).toContain("Size"); // option name on the first row only
    expect(teeRows[1].startsWith("classic-tee,,")).toBe(true); // later rows repeat the handle only
    expect(teeRows[0]).toContain("Bestseller");
    expect(teeRows[0]).toContain("https://cdn.example.com/media/t/tee.jpg");

    const lines = fs.readFileSync(path.join(dir, "products.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    const tee = lines.find((p) => p.handle === "classic-tee");
    expect(tee).toMatchObject({ status: "ACTIVE", vendor: "Acme", tags: ["Bestseller"], options: [{ name: "Size", values: ["S", "M"] }, { name: "Color", values: ["Red", "Blue"] }] });
    expect(tee.variants[0]).toMatchObject({ sku: "TEE-S-RED", price: "15.00", compareAtPrice: "20.00", weight: { value: 0.3, unit: "KILOGRAMS" }, optionValues: [{ optionName: "Size", name: "S" }, { optionName: "Color", name: "Red" }] });
    const hat = lines.find((p) => p.handle === "sun-hat");
    expect(hat.options).toEqual([{ name: "Title", values: ["Default Title"] }]); // single-variant products need the default option

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    expect(manifest.counts).toMatchObject({ products: 2, variants: 4, collections: 3 });
    expect(manifest.validation.errors).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "collections.json"), "utf8")).find((c: { title: string }) => c.title === "Men").products).toEqual(["classic-tee"]);
  });

  it("downloads single files and a zip, and refuses anything else", async () => {
    const one = await request(env.app).get(base(fileId, "/package/files/manifest.json"));
    expect(one.status).toBe(200);
    expect(one.headers["content-disposition"]).toMatch(/manifest\.json/);
    expect(JSON.parse(one.text).counts.products).toBe(2);
    expect((await request(env.app).get(base(fileId, "/package/files/secret.txt"))).status).toBe(404);
    expect((await request(env.app).get(base(fileId, "/package/files/..%2F..%2Fapp.db"))).status).toBe(400);

    const zip = await request(env.app).get(base(fileId, "/package/download")).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    expect(zip.headers["content-type"]).toBe("application/zip");
    const files = unzipSync(new Uint8Array(zip.body as Buffer));
    expect(Object.keys(files).sort()).toEqual([
      "README.txt", "collections.json", "manifest.json", "metafield-definitions.json", "metaobject-definitions.json",
      "metaobject-entries.jsonl", "products-matrixify.csv", "products.csv", "products.jsonl", "validation-report.json",
    ]);
    expect(Buffer.from(files["products.csv"]).toString("utf8").split("\n")[0]).toMatch(/^Handle,/);
    // Matrixify file: its own column names, one row per variant, typed metafield columns, product fields on the first row only
    const mx = Buffer.from(files["products-matrixify.csv"]).toString("utf8").trim().split("\n");
    expect(mx[0]).toMatch(/^Handle,Command,Title,Body HTML,Vendor,Type,Tags,Status,Published,Gift Card,/);
    const tee = mx.filter((l) => l.startsWith("classic-tee,"));
    expect(tee).toHaveLength(3);
    expect(tee[0]).toMatch(/^classic-tee,MERGE,Classic Tee,.*,(Active|Draft),/);
    expect(tee[1]).toMatch(/^classic-tee,,,/); // later variant rows carry no product fields
  });

  it("reports the package as stale when a decision changes, and requires validating again", async () => {
    expect((await get(fileId, "/package")).body.data.package.stale).toBe(false);
    const defs = (await get(fileId, "/metafields")).body.data.definitions as { id: string; source: { label: string } }[];
    const bestseller = defs.find((d) => d.source.label === "bestseller")!;
    await request(env.app).put(base(fileId, `/metafields/${bestseller.id}`)).send({ status: "EXCLUDED" });
    expect((await get(fileId, "/package")).body.data.package.stale).toBe(true);
    expect((await get(fileId, "/validation")).body.data.run.stale).toBe(true);
    const again = await request(env.app).post(base(fileId, "/package"));
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/Validate again/);
    expect((await products()).items.find((p) => p.handle === "classic-tee")!.tags).toEqual([]);
  });

  it("keeps only the latest package of a file", async () => {
    await request(env.app).post(base(fileId, "/validation/run"));
    const res = await request(env.app).post(base(fileId, "/package"));
    expect(res.status).toBe(201);
    expect(res.body.data.package.id).not.toBe(packageId);
    expect(await env.prisma.importPackage.count({ where: { sourceFileId: fileId } })).toBe(1);
    expect(fs.existsSync(path.join(env.root, "projects", pid, "exports", fileId, packageId))).toBe(false);
  });

  it("removes validation runs, packages and exported files with the file", async () => {
    expect(await env.prisma.validationRun.count({ where: { sourceFileId: fileId } })).toBe(1);
    await request(env.app).delete(base(fileId));
    expect(await env.prisma.validationRun.count({ where: { sourceFileId: fileId } })).toBe(0);
    expect(await env.prisma.importPackage.count({ where: { sourceFileId: fileId } })).toBe(0);
    expect(fs.existsSync(path.join(env.root, "projects", pid, "exports", fileId))).toBe(false);
  });
});

describe("Shopify-CSV layout, bad data and routing errors", () => {
  it("groups rows of one handle into variants and extra images", async () => {
    const csv = [
      "Handle,Title,Vendor,Option1 Name,Option1 Value,Variant SKU,Variant Price,Image Src",
      "mug,Mug,Acme,Color,Red,MUG-R,9.50,https://img.test/mug-red.jpg",
      "mug,,,,Blue,MUG-B,9.50,https://img.test/mug-blue.jpg",
      "mug,,,,,,,https://img.test/mug-3.jpg",
      "plate,Plate,Acme,,,PLT,12,https://img.test/plate.jpg",
    ].join("\n");
    const fileId = (await upload(csv, "shopify.csv")).body.data.id;
    await approveEverything(fileId);
    const d = (await get(fileId, "/products")).body.data as { items: Product[]; stats: Record<string, number> };
    expect(d.stats).toMatchObject({ products: 2, variants: 3, images: 4 });
    const mug = d.items.find((p) => p.handle === "mug")!;
    expect(mug.optionNames).toEqual(["Color"]);
    expect(mug.variants.map((v) => [v.sku, v.options])).toEqual([["MUG-R", ["Red"]], ["MUG-B", ["Blue"]]]);
    expect(mug.media.map((m) => m.src)).toHaveLength(3);
    const run = (await request(env.app).post(base(fileId, "/validation/run"))).body.data.run;
    expect(run.errors).toBe(0);
  });

  it("reports unusable values instead of dropping them silently", async () => {
    const csv = [
      "Handle,Title,Variant SKU,Variant Price,Option1 Name,Option1 Value,Image Src",
      "a,Alpha,A-1,abc,Size,S,https://img.test/a.jpg",
      "a,,A-2,10.00,Size,S,",
      "b,,B-1,5,,,",
      "c,Gamma,C-1,-4,,,not-a-url",
      "d,Delta,A-1,3,,,https://img.test/d.jpg",
    ].join("\n");
    const fileId = (await upload(csv, "bad.csv")).body.data.id;
    await approveEverything(fileId);
    const run = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    const codes = ruleCodes(run);
    for (const code of ["INVALID_PRICE", "DUPLICATE_VARIANT", "MISSING_TITLE", "NEGATIVE_PRICE", "IMAGE_URL_INVALID", "DUPLICATE_SKU"]) expect(codes).toContain(code);
    const issues = (await get(fileId, "/validation/issues?code=INVALID_PRICE")).body.data.items;
    expect(issues[0].message).toMatch(/"abc"/);
    expect((await request(env.app).post(base(fileId, "/package"))).status).toBe(409);
  });

  it("skip mode leaves out the products Shopify would reject and lets the package through", async () => {
    const csv = [
      "Handle,Title,Variant SKU,Variant Price,Option1 Name,Option1 Value,Image Src",
      "a,Alpha,A-1,abc,Size,S,https://img.test/a.jpg",
      "a,,A-2,10.00,Size,S,",
      "b,,B-1,5,,,",
      "c,Gamma,C-1,-4,,,/rel/path.jpg",
      "d,Delta,A-1,3,,,https://img.test/d.jpg",
    ].join("\n");
    const fileId = (await upload(csv, "test-mode.csv")).body.data.id;
    await approveEverything(fileId);
    const before = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    expect(before.data.run.errors).toBeGreaterThan(0);
    expect((await request(env.app).put(base(fileId, "/settings")).send({})).status).toBe(400);
    const on = await request(env.app).put(base(fileId, "/settings")).send({ testMode: true });
    expect(on.body.data).toMatchObject({ testMode: true });
    const run = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    expect(run.data.run.errors).toBe(0);
    expect(run.data.settings.testMode).toBe(true);
    expect(ruleCodes(run)).toEqual(expect.arrayContaining(["PRODUCT_SKIPPED", "VARIANTS_SKIPPED"]));
    // nothing is invented: only valid variants/products stay. "a" keeps its good variant, "b" has no title, "c" has no valid variant.
    const d = (await get(fileId, "/products")).body.data as { items: Product[] };
    expect(d.items.map((p) => p.handle)).toEqual(["a", "d"]);
    expect(d.items[0].variants.map((v) => v.sku)).toEqual(["A-2"]);
    const skipped = (await get(fileId, "/validation/issues?code=PRODUCT_SKIPPED")).body.data.items;
    expect(skipped.map((i: { handle: string }) => i.handle).sort()).toEqual(["b", "c"]);
    const pkg = await request(env.app).post(base(fileId, "/package"));
    expect(pkg.status).toBe(201);
    const readme = await request(env.app).get(`${base(fileId, "/package/files/README.txt")}`);
    expect(readme.text).toMatch(/VALIDATION WAS SKIPPED: 2 product/);
    const lines = (await request(env.app).get(`${base(fileId, "/package/files/products.csv")}`)).text.trim().split("\n");
    expect(lines).toHaveLength(3); // header + a + d
    expect(lines[0]).not.toMatch(/metafields\./);
    expect(lines[1]).toMatch(/^a,Alpha/);
    expect(lines[2]).toMatch(/^d,Delta/);
    // skip mode builds on the spot when nothing was validated yet
    await request(env.app).put(base(fileId, "/settings")).send({ imageBaseUrl: "https://cdn.example.com/m" });
    expect((await request(env.app).post(base(fileId, "/package"))).status).toBe(201);
    // off again: the same errors come back
    await request(env.app).put(base(fileId, "/settings")).send({ testMode: false });
    expect((await request(env.app).post(base(fileId, "/validation/run"))).body.data.run.errors).toBeGreaterThan(0);
  });

  it("404 / 409 / 400 for unknown, unparseable and malformed ids; other projects cannot read", async () => {
    const missing = "clzzzzzzzzzzzzzzzzzzzzzzz";
    for (const [method, suffix] of [["get", "/products"], ["get", "/validation"], ["post", "/validation/run"], ["post", "/package"], ["get", "/package"]] as const) {
      expect((await request(env.app)[method](base(missing, suffix))).status).toBe(404);
    }
    expect((await request(env.app).get(base("..%2Fx", "/products"))).status).toBe(400);
    const bad = (await upload("{broken", "broken.json")).body.data.id;
    expect((await request(env.app).get(base(bad, "/products"))).status).toBe(409);
    expect((await request(env.app).post(base(bad, "/validation/run"))).status).toBe(409);
    const other = (await request(env.app).post("/api/projects").send({ name: "Other package project" })).body.data.id;
    const mine = (await upload(magento().replace(/TEE/g, "CAP"), "mine.csv")).body.data.id;
    expect((await request(env.app).get(base(mine, "/products", other))).status).toBe(404);
    expect((await get(mine, "/package")).body.data.package).toBeNull();
    expect((await get(mine, "/package/download")).status).toBe(404);
    expect((await get(mine, "/validation/issues")).status).toBe(404);
    expect((await get(mine, "/validation")).body.data.run).toBeNull();
  });
});

describe("metaobjects in the package", () => {
  function brandCsv(rows = 30) {
    const lines = ["sku,attribute_set_code,product_websites,product_type,name,price,url_key,additional_attributes"];
    const brands = [["Acme", "/logos/acme.png", "US"], ["Bolt", "/logos/bolt.png", "DE"], ["Cora", "/logos/cora.png", "IN"]];
    for (let i = 1; i <= rows; i++) {
      const b = brands[i % 3];
      const attrs = [`designer_country=${b[2]}`, `designer_logo=${b[1]}`, `designer_name=${b[0]}`, `size_chart_guide=${i % 2 ? "size_guide_men" : "size_guide_women"}`].join(",");
      lines.push([`SKU${i}`, "Default", "base", "simple", `Shirt ${i}`, `${10 + i}.00`, `shirt-${i}`, q(attrs)].join(","));
    }
    return lines.join("\n");
  }

  it("links products to entries, writes definitions and entries, and blocks an unlinked metaobject", async () => {
    const fileId = (await upload(brandCsv(), "brands.csv")).body.data.id;
    await request(env.app).post(base(fileId, "/mapping/approve")).send({ minConfidence: "low" });
    const defs = (await get(fileId, "/metafields")).body.data.definitions as { id: string; source: { label: string } }[];
    const byLabel = (l: string) => defs.find((d) => d.source.label === l)!;
    const mos = (await get(fileId, "/metaobjects")).body.data.definitions as { id: string; type: string }[];
    const designer = mos.find((m) => m.type === "designer")!;

    // the metaobject is approved but the metafield that links to it is not
    await request(env.app).put(base(fileId, `/metaobjects/${designer.id}`)).send({ status: "APPROVED" });
    let run = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    expect(ruleCodes(run)).toContain("METAOBJECT_LINK_UNAPPROVED");
    expect(run.data.run.errors).toBeGreaterThan(0);

    await request(env.app).post(base(fileId, "/metafields/bulk")).send({ action: "approve", ids: ["designer_name", "designer_logo", "designer_country", "size_chart_guide"].map((l) => byLabel(l).id) });
    run = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    expect(ruleCodes(run)).not.toContain("METAOBJECT_LINK_UNAPPROVED");
    expect(run.data.run.errors).toBe(0);

    const first = (await get(fileId, "/products?q=SKU1&limit=1")).body.data.items[0] as Product;
    const brand = first.metafields.find((m) => m.key === "designer_name")!;
    expect(brand).toMatchObject({ type: "metaobject_reference", value: null, ref: { type: "designer", handles: ["bolt"] } });
    expect(first.metafields.some((m) => m.key === "designer_logo")).toBe(false); // absorbed into the metaobject
    expect(first.metafields.find((m) => m.key === "size_chart_guide")!.type).toBe("single_line_text_field"); // not approved as a metaobject: plain value

    const res = await request(env.app).post(base(fileId, "/package"));
    expect(res.status).toBe(201);
    expect(res.body.data.package.counts).toMatchObject({ metaobjectTypes: 1, metaobjectEntries: 3, metafieldDefinitions: 2 });
    const dir = path.join(env.root, "projects", pid, "exports", fileId, res.body.data.package.id);
    const mfDefs = JSON.parse(fs.readFileSync(path.join(dir, "metafield-definitions.json"), "utf8")) as { key: string; type: string; validations?: unknown }[];
    expect(mfDefs.find((d) => d.key === "designer_name")).toMatchObject({ type: "metaobject_reference", validations: { metaobjectType: "designer" } });
    expect(mfDefs.some((d) => d.key === "designer_logo")).toBe(false);
    const moDefs = JSON.parse(fs.readFileSync(path.join(dir, "metaobject-definitions.json"), "utf8")) as { type: string; displayNameKey: string; fields: { key: string }[] }[];
    expect(moDefs).toHaveLength(1);
    expect(moDefs[0]).toMatchObject({ type: "designer", displayNameKey: "name" });
    expect(moDefs[0].fields.map((f) => f.key).sort()).toEqual(["country", "logo", "name"]);
    const entries = fs.readFileSync(path.join(dir, "metaobject-entries.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(entries.map((e) => e.handle).sort()).toEqual(["acme", "bolt", "cora"]);
    expect(entries.find((e) => e.handle === "acme").fields).toEqual(expect.arrayContaining([{ key: "name", value: "Acme" }, { key: "country", value: "US" }]));
    const jsonl = fs.readFileSync(path.join(dir, "products.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(jsonl[0].metafields.find((m: { key: string }) => m.key === "designer_name").metaobjectRefs.type).toBe("designer");
    const csv = fs.readFileSync(path.join(dir, "products.csv"), "utf8").split("\n")[0];
    expect(csv).not.toContain("metafields."); // products.csv has no metafield columns: Shopify rejects columns without a definition
    const withMf = fs.readFileSync(path.join(dir, "products-with-metafields.csv"), "utf8").split("\n")[0];
    expect(withMf).not.toContain("designer_name"); // references cannot be written in the CSV
    expect(withMf).toContain("(product.metafields.custom.size_chart_guide)");
    const mxHeader = fs.readFileSync(path.join(dir, "products-matrixify.csv"), "utf8").split("\n")[0];
    expect(mxHeader).toContain("Metafield: custom.size_chart_guide [");
    expect(mxHeader).not.toContain("designer_name"); // metaobject references are not written either
    expect(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).notes.metaobjectReferenceMetafields).toEqual(["custom.designer_name"]);
  });

  it("warns about entries that look like the same value typed two ways", async () => {
    const lines = ["sku,attribute_set_code,product_websites,product_type,name,price,url_key,additional_attributes"];
    for (let i = 1; i <= 60; i++) {
      const material = ["Polyester Blend", "Polyster Blend", "Cotton"][i % 3];
      lines.push([`M${i}`, "Default", "base", "simple", `Top ${i}`, "10.00", `top-${i}`, q(`material=${material}`)].join(","));
    }
    const fileId = (await upload(lines.join("\n"), "materials.csv")).body.data.id;
    await request(env.app).post(base(fileId, "/mapping/approve")).send({ minConfidence: "low" });
    const defs = (await get(fileId, "/metafields")).body.data.definitions as { id: string }[];
    await request(env.app).post(base(fileId, "/metafields/bulk")).send({ action: "approve", ids: defs.map((d) => d.id) });
    const mo = (await get(fileId, "/metaobjects")).body.data.definitions.find((m: { type: string }) => m.type === "material");
    expect(mo).toBeTruthy();
    await request(env.app).put(base(fileId, `/metaobjects/${mo.id}`)).send({ status: "APPROVED" });
    const run = (await request(env.app).post(base(fileId, "/validation/run"))).body;
    expect(ruleCodes(run)).toContain("METAOBJECT_NEAR_DUPLICATES");
    const issue = (await get(fileId, "/validation/issues?code=METAOBJECT_NEAR_DUPLICATES")).body.data.items[0];
    expect(issue.message).toMatch(/Polyester Blend/);
    expect(issue.level).toBe("warning");
    expect(run.data.run.errors).toBe(0); // a warning does not block the package
  });
});
