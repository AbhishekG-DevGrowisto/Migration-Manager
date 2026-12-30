import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Writable } from "node:stream";
import { Zip, ZipDeflate } from "fflate";
import { projectDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  csvHeaderLine, importableMedia, matrixifyHeaderLine, matrixifyMetafieldColumns, metafieldColumns, productMatrixifyRows, metaobjectDefinitions, metaobjectEntries, productCsvRows, productJson, type MetafieldDefOut,
} from "../package-generator/outputs.js";
import { ensureDrafts, readDrafts } from "./build.service.js";
import { MAX_NATIVE_CSV_VARIANTS } from "../validation/rules.js";
import { getValidation, runValidation } from "./validation.service.js";

/** Names a download request may ask for. Anything else is refused, so no path ever comes from the client. */
export const PACKAGE_FILES: Record<string, string> = {
  "products-matrixify.csv": "RECOMMENDED. Matrixify import file (https://matrixify.app): products, variants (up to 2,048 per product), tags, SEO, collections, country of origin, HS code and typed metafields, with no definitions to create first.",
  "products.csv": "Shopify product CSV with the standard columns only (products, variants, options, images, tags, SEO). Import this from Products > Import in the Shopify admin.",
  "products-with-metafields.csv": "The same CSV plus one column per metafield. Create the metafield definitions in Shopify first, otherwise use products.csv.",
  "products.jsonl": "Complete products, one JSON object per line, with everything the CSV cannot hold (metaobject links, collections, country of origin...). Read by the import engine.",
  "metafield-definitions.json": "Metafield definitions to create before importing products.",
  "metaobject-definitions.json": "Metaobject definitions (types and fields) to create before the entries.",
  "metaobject-entries.jsonl": "Metaobject entries, one per line, to create before importing products.",
  "collections.json": "Collections implied by the source categories, with the product handles that belong in each.",
  "validation-report.json": "The validation result this package was built from.",
  "manifest.json": "What is in the package, with counts and import order.",
  "README.txt": "How to use the package.",
};

const exportsDir = (projectId: string, fileId: string) => path.join(projectDir(projectId), "exports", fileId);
const packageDir = (projectId: string, fileId: string, packageId: string) => path.join(exportsDir(projectId, fileId), packageId);

/** Shopify's product import accepts files up to 15 MB, so a larger CSV is split between products. */
const CSV_PART_LIMIT = 14 * 1024 * 1024;
const CSV_PART_RE = /^products(-with-metafields)?-part-\d{1,3}\.csv$/;
const csvPartDescription = (name: string) =>
  `${name.includes("with-metafields") ? "Part of the CSV with metafield columns" : "Part of the Shopify product CSV"}. Import the parts one after another; each stays under Shopify's 15 MB limit.`;

const isPackageFile = (name: string) => Object.prototype.hasOwnProperty.call(PACKAGE_FILES, name) || CSV_PART_RE.test(name);
const describeFile = (name: string) => PACKAGE_FILES[name] ?? csvPartDescription(name);
/** Files of the package that exist in `dir`, in a stable order. */
const packageFileNames = (dir: string) =>
  fsSync.readdirSync(dir).filter(isPackageFile).sort((a, b) => Object.keys(PACKAGE_FILES).indexOf(a) - Object.keys(PACKAGE_FILES).indexOf(b) || a.localeCompare(b, "en", { numeric: true }));

/**
 * Writes a product CSV, starting a new file when the next product would pass the size limit (products are never split,
 * and every part repeats the header). One part keeps the plain name; several become `<base>-part-N.csv`.
 */
async function writeCsvParts(dir: string, base: string, header: string, products: AsyncIterable<string[]>) {
  const parts: string[] = [];
  let out: fsSync.WriteStream | null = null;
  let size = 0;
  let finished: Promise<void> = Promise.resolve();
  const close = async () => {
    if (!out) return;
    out.end();
    await finished;
    out = null;
  };
  const write = async (s: string) => {
    if (!out!.write(s)) await new Promise<void>((r) => out!.once("drain", r));
    size += Buffer.byteLength(s);
  };
  for await (const rows of products) {
    const text = rows.map((l) => `${l}\n`).join("");
    if (!out || size + Buffer.byteLength(text) > CSV_PART_LIMIT) {
      await close();
      const name = `${base}-part-${parts.length + 1}.csv`;
      parts.push(name);
      out = fsSync.createWriteStream(path.join(dir, name), { encoding: "utf8" });
      const stream = out;
      finished = new Promise<void>((resolve, reject) => { stream.on("finish", resolve); stream.on("error", reject); });
      size = 0;
      await write(`${header}\n`);
    }
    await write(text);
  }
  await close();
  if (parts.length === 1) await fs.rename(path.join(dir, parts[0]), path.join(dir, `${base}.csv`));
  return parts.length === 1 ? [`${base}.csv`] : parts;
}

async function writeLines(file: string, lines: AsyncIterable<string> | Iterable<string>) {
  const out = fsSync.createWriteStream(file, { encoding: "utf8" });
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", resolve);
    out.on("error", reject);
  });
  for await (const line of lines) {
    if (!out.write(`${line}\n`)) await new Promise<void>((r) => out.once("drain", r));
  }
  out.end();
  await done;
}

export async function generatePackage(projectId: string, fileId: string) {
  let status = await getValidation(projectId, fileId);
  // Nothing has to be fixed first: what Shopify would reject is left out. Validate on the spot so the package matches the current decisions.
  if (!status.run || status.run.stale) status = await runValidation(projectId, fileId);
  if (!status.run || status.run.products === 0) {
    throw new HttpError(409, "No product could be built that Shopify would accept. Check that a Title and a Price column are mapped (field mapping), then try again.");
  }

  const { ctx, meta } = await ensureDrafts(projectId, fileId);
  const packageId = (await prisma.importPackage.create({
    data: { projectId, sourceFileId: fileId, signature: ctx.signature, counts: "{}", files: "[]" },
  })).id;
  const dir = packageDir(projectId, fileId, packageId);
  await fs.mkdir(dir, { recursive: true });

  try {
    // metafield definitions: approved metafields, minus those absorbed into a metaobject, with references retyped
    const absorbed = new Set(ctx.cfg.metaobjects.flatMap((m) => m.absorbed));
    const refByLabel = new Map(ctx.cfg.metaobjects.map((m) => [m.keySource, m]));
    const mfDefs: MetafieldDefOut[] = ctx.setup.approvedDefs
      .filter((d) => d.destination === "metafield" && !absorbed.has(d.sourceKey || d.sourceColumn))
      .map((d) => {
        const mo = refByLabel.get(d.sourceKey || d.sourceColumn);
        return {
          ownerType: d.ownerType as "PRODUCT" | "VARIANT",
          namespace: d.namespace, key: d.key, name: d.name, description: d.description,
          type: mo ? (mo.list ? "list.metaobject_reference" : "metaobject_reference") : d.type,
          ...(mo ? { validations: { metaobjectType: mo.type } } : {}),
        };
      });
    const extra = metafieldColumns(mfDefs);

    const collections = new Map<string, string[]>();
    let images = 0;
    async function* jsonLines() {
      for await (const p of readDrafts(projectId, fileId)) {
        images += importableMedia(p).length;
        for (const c of p.collections) collections.set(c, [...(collections.get(c) ?? []), p.handle]);
        yield JSON.stringify(productJson(p));
      }
    }
    // Shopify's own CSV import stops at 100 variants per product; those products are only in the Matrixify file
    let nativeCsvLeftOut = 0;
    const csvProducts = async function* (cols: typeof extra) {
      for await (const p of readDrafts(projectId, fileId)) {
        if (p.variants.length > MAX_NATIVE_CSV_VARIANTS) { nativeCsvLeftOut++; continue; }
        yield productCsvRows(p, cols);
      }
    };
    const mfMatrixify = matrixifyMetafieldColumns(mfDefs);
    await writeLines(path.join(dir, "products-matrixify.csv"), (async function* () {
      yield matrixifyHeaderLine(mfMatrixify);
      for await (const p of readDrafts(projectId, fileId)) for (const l of productMatrixifyRows(p, mfMatrixify)) yield l;
    })());
    await writeLines(path.join(dir, "products.jsonl"), jsonLines());
    // Shopify rejects metafield columns whose definition does not exist yet, so the safe file has none
    await writeCsvParts(dir, "products", csvHeaderLine([]), csvProducts([]));
    if (extra.length > 0) await writeCsvParts(dir, "products-with-metafields", csvHeaderLine(extra), csvProducts(extra));

    const { entries, dropped } = metaobjectEntries(ctx.metaobjectSpecs);
    await writeLines(path.join(dir, "metaobject-entries.jsonl"), entries.map((e) => JSON.stringify(e)));
    await fs.writeFile(path.join(dir, "metaobject-definitions.json"), JSON.stringify(metaobjectDefinitions(ctx.metaobjectSpecs), null, 2));
    await fs.writeFile(path.join(dir, "metafield-definitions.json"), JSON.stringify(mfDefs, null, 2));
    await fs.writeFile(
      path.join(dir, "collections.json"),
      JSON.stringify([...collections].map(([title, products]) => ({ title, products })), null, 2),
    );
    await fs.writeFile(path.join(dir, "validation-report.json"), JSON.stringify(status.run, null, 2));

    const counts = {
      products: meta.stats.products, variants: meta.stats.variants, images,
      metafieldDefinitions: mfDefs.length, metaobjectTypes: ctx.metaobjectSpecs.length, metaobjectEntries: entries.length,
      collections: collections.size,
    };
    const csvOmitted = mfDefs.filter((d) => d.type.endsWith("metaobject_reference")).map((d) => `${d.namespace}.${d.key}`);
    const manifest = {
      generatedAt: new Date().toISOString(),
      source: { file: ctx.file.originalName, rows: ctx.file.rowCount, sha256: ctx.file.sha256 },
      counts,
      importOrder: ["metaobject-definitions.json", "metafield-definitions.json", "metaobject-entries.jsonl", "products.jsonl or products.csv", "collections.json"],
      notes: {
        csvOmits: "The CSV files cannot hold metaobject links, collections, country of origin or HS codes (use products.jsonl), and products.csv has no metafield columns.",
        imagesLeftOut: "Images that are not full http(s) URLs are not written.",
        productsOnlyInMatrixifyFile: nativeCsvLeftOut,
        metaobjectReferenceMetafields: csvOmitted,
        metaobjectEntryValuesDropped: dropped,
        weightUnitAssumed: "Weights without a unit are written as kilograms.",
        status: "A product without a source status is ACTIVE, or DRAFT when the source marks it unpublished.",
        imageBaseUrl: ctx.file.imageBaseUrl,
      },
      leftOut: { products: meta.stats.skipped?.total ?? 0, variants: meta.stats.skipped?.variantsDropped ?? 0, note: "Products and variants Shopify would reject were left out; see validation-report.json." },
      validation: { errors: status.run.errors, warnings: status.run.warnings, infos: status.run.infos },
    };
    await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    await fs.writeFile(
      path.join(dir, "README.txt"),
      [
        "Shopify Migration Manager - import package",
        `Left out because Shopify would reject them: ${meta.stats.skipped?.total ?? 0} product(s), ${meta.stats.skipped?.variantsDropped ?? 0} variant(s). See validation-report.json.`,
        `Built from: ${ctx.file.originalName}`,
        `Contents: ${counts.products} products, ${counts.variants} variants, ${counts.images} images, ${counts.metafieldDefinitions} metafield definitions, ${counts.metaobjectTypes} metaobject types (${counts.metaobjectEntries} entries).`,
        "",
        "Import order:",
        "  1. metaobject-definitions.json, then metafield-definitions.json (create these first).",
        "  2. metaobject-entries.jsonl.",
        "  3. Products, recommended: products-matrixify.csv with the Matrixify app (Import > upload the file). It needs no definitions first,",
        "     keeps collections, metafields, country of origin and HS code, and accepts up to 2,048 variants per product.",
        "     Products, without an app: products.csv through Products > Import in the Shopify admin (standard fields only, up to 100 variants).",
        "     products-with-metafields.csv adds metafield columns; use it only after creating the metafield definitions.",
        "     products.jsonl holds everything, including metaobject links and collections.",
        ctx.file.imageBaseUrl
          ? `  Images: Magento image paths were completed with ${ctx.cfg.imageBaseUrl}; Matrixify/Shopify download them from there, so that site must be online.`
          : "  Images: none written. The source has only short image paths (/1/3/photo.jpg); set the image base URL (your Magento store address) on the Validation page and build the package again.",
        "  Product Category is left empty: Shopify only accepts its own taxonomy names. Set it in the admin.",
        "  4. collections.json lists the collections implied by the source categories.",
        "",
        "Nothing in this package has been sent to Shopify.",
      ].join("\n"),
    );

    const files = await Promise.all(
      packageFileNames(dir).map(async (name) => ({ name, size: (await fs.stat(path.join(dir, name))).size, description: describeFile(name) })),
    );
    await prisma.importPackage.update({
      where: { id: packageId },
      data: { counts: JSON.stringify(counts), files: JSON.stringify(files), warnings: status.run.warnings },
    });

    // only the latest package of a file is kept
    const old = await prisma.importPackage.findMany({ where: { sourceFileId: fileId, NOT: { id: packageId } } });
    await Promise.all(old.map((o) => fs.rm(packageDir(projectId, fileId, o.id), { recursive: true, force: true })));
    await prisma.importPackage.deleteMany({ where: { sourceFileId: fileId, NOT: { id: packageId } } });

    await prisma.project.updateMany({
      where: { id: projectId, currentStep: { in: ["UPLOAD", "ANALYSIS", "MAPPING", "METAFIELDS", "METAOBJECTS", "VALIDATION", "PREVIEW"] } },
      data: { currentStep: "PACKAGE" },
    });
    await prisma.project.updateMany({ where: { id: projectId, status: { not: "EXPORTED" } }, data: { status: "EXPORTED" } });
  } catch (err) {
    await prisma.importPackage.deleteMany({ where: { id: packageId } });
    await fs.rm(dir, { recursive: true, force: true });
    throw err;
  }
  return getPackage(projectId, fileId);
}

export async function getPackage(projectId: string, fileId: string) {
  if (!(await prisma.sourceFile.findFirst({ where: { id: fileId, projectId }, select: { id: true } }))) throw new HttpError(404, "File not found");
  const row = await prisma.importPackage.findFirst({ where: { sourceFileId: fileId, projectId }, orderBy: { createdAt: "desc" } });
  if (!row) return { package: null };
  const status = await getValidation(projectId, fileId);
  return {
    package: {
      id: row.id,
      createdAt: row.createdAt,
      counts: JSON.parse(row.counts) as Record<string, number>,
      files: JSON.parse(row.files) as { name: string; size: number; description: string }[],
      warnings: row.warnings,
      // decisions or data changed since the package was built
      stale: !status.run || status.run.stale || (await currentSignatureChanged(projectId, fileId, row.signature)),
    },
  };
}

async function currentSignatureChanged(projectId: string, fileId: string, signature: string) {
  const { ctx } = await ensureDrafts(projectId, fileId);
  return ctx.signature !== signature;
}

async function latest(projectId: string, fileId: string) {
  const row = await prisma.importPackage.findFirst({ where: { sourceFileId: fileId, projectId }, orderBy: { createdAt: "desc" } });
  if (!row) throw new HttpError(404, "No package has been generated for this file yet");
  return { row, dir: packageDir(projectId, fileId, row.id) };
}

export async function packageFilePath(projectId: string, fileId: string, name: string) {
  if (!isPackageFile(name)) throw new HttpError(404, "Unknown package file");
  const { dir } = await latest(projectId, fileId);
  const file = path.join(dir, name);
  if (!fsSync.existsSync(file)) throw new HttpError(404, "Package file is missing; generate the package again");
  return file;
}

/** Streams every package file into one zip without holding the files in memory. */
export async function streamZip(projectId: string, fileId: string, out: Writable) {
  const { dir } = await latest(projectId, fileId);
  await new Promise<void>((resolve, reject) => {
    const zip = new Zip((err, chunk, final) => {
      if (err) return reject(err);
      out.write(chunk);
      if (final) {
        out.end();
        resolve();
      }
    });
    (async () => {
      for (const name of packageFileNames(dir)) {
        const entry = new ZipDeflate(name, { level: 6 });
        zip.add(entry);
        for await (const chunk of fsSync.createReadStream(path.join(dir, name))) entry.push(chunk as Uint8Array, false);
        entry.push(new Uint8Array(0), true);
      }
      zip.end();
    })().catch(reject);
  });
}

export function removePackages(projectId: string, fileId: string) {
  return fs.rm(exportsDir(projectId, fileId), { recursive: true, force: true });
}
