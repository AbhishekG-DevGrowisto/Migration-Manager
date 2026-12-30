import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { originalDir, processedDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import { HttpError } from "../middleware/errorHandler.js";
import { detectKind, parseSource, ParseError, type FileKind, type ParsedData, type Row } from "../parsers/index.js";
import { MB, maxBytesFor } from "../schemas/file.schema.js";
import type { SourceFile } from "../generated/prisma/client.js";
import { invalidateAnalysis } from "./analysis.service.js";
import { removePackages } from "./package.service.js";
import { getProject } from "./project.service.js";

const ROWS_FILE = "rows.ndjson";

/** 24 hex chars: also satisfies the id regex used to guard file paths. */
export const newFileId = () => crypto.randomBytes(12).toString("hex");

export function storedPath(projectId: string, file: Pick<SourceFile, "id" | "originalName">) {
  return path.join(originalDir(projectId), `${file.id}${path.extname(file.originalName).toLowerCase()}`);
}

export function toDto(f: SourceFile) {
  return {
    id: f.id,
    projectId: f.projectId,
    originalName: f.originalName,
    format: f.format,
    size: f.size,
    sha256: f.sha256,
    status: f.status,
    parseError: f.parseError,
    rowCount: f.rowCount,
    columns: JSON.parse(f.columns) as string[],
    sheets: f.sheets ? (JSON.parse(f.sheets) as string[]) : null,
    selectedSheet: f.selectedSheet,
    warnings: JSON.parse(f.warnings) as string[],
    createdAt: f.createdAt,
  };
}

/** Project must exist and be active before anything is written for it. */
export async function assertUploadable(projectId: string) {
  const project = await getProject(projectId);
  if (project.archivedAt) throw new HttpError(409, "This project is archived. Restore it to upload files.");
  return project;
}

export function cleanFileName(name: string) {
  // eslint-disable-next-line no-control-regex
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").trim();
  return (base || "file").slice(0, 200);
}

async function sha256Of(filePath: string) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fsSync.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Streams parsed rows to processed/<id>/rows.ndjson.tmp and only replaces rows.ndjson on
 * commit, so a failed (re)parse never destroys data that was already there.
 */
function openRowWriter(projectId: string, fileId: string) {
  const dir = processedDir(projectId, fileId);
  fsSync.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${ROWS_FILE}.tmp`);
  const fd = fsSync.openSync(tmp, "w");
  let open = true;
  const close = () => {
    if (open) fsSync.closeSync(fd);
    open = false;
  };
  return {
    sink: (rows: Row[]) => {
      if (rows.length) fsSync.writeSync(fd, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    },
    commit: () => {
      close();
      fsSync.renameSync(tmp, path.join(dir, ROWS_FILE));
    },
    abort: () => {
      try {
        close();
      } finally {
        fsSync.rmSync(tmp, { force: true });
      }
    },
  };
}

/** Parses into rows.ndjson; the rows never exist in memory as one array. */
async function parseToDisk(projectId: string, fileId: string, filePath: string, kind: FileKind, sheet?: string) {
  const writer = openRowWriter(projectId, fileId);
  try {
    const parsed = await parseSource(filePath, kind, writer.sink, { sheet });
    writer.commit();
    return parsed;
  } catch (err) {
    writer.abort();
    throw err;
  }
}

const parsedFields = (p: ParsedData) => ({
  status: "PARSED",
  parseError: null,
  rowCount: p.rowCount,
  columns: JSON.stringify(p.columns),
  sheets: p.sheets ? JSON.stringify(p.sheets) : null,
  selectedSheet: p.selectedSheet ?? null,
  warnings: JSON.stringify(p.warnings),
});

/**
 * Registers a file multer already saved to original/<id>.<ext>. The original is
 * hashed and parsed but never modified; parsed rows go to processed/<id>/.
 */
export async function registerUpload(
  projectId: string,
  fileId: string,
  upload: { originalname: string; size: number },
) {
  const originalName = cleanFileName(upload.originalname);
  const filePath = storedPath(projectId, { id: fileId, originalName });
  const discard = () => fs.rm(filePath, { force: true });

  try {
    const kind = detectKind(originalName);
    if (!kind) throw new HttpError(415, "Unsupported file type.");
    const limit = maxBytesFor(kind.format);
    if (upload.size > limit) {
      throw new HttpError(
        413,
        `${kind.format.toUpperCase()} files are limited to ${Math.round(limit / MB)} MB (this one is ${(upload.size / MB).toFixed(1)} MB).`,
      );
    }

    const sha256 = await sha256Of(filePath);
    const dup = await prisma.sourceFile.findUnique({ where: { projectId_sha256: { projectId, sha256 } } });
    if (dup) throw new HttpError(409, `This exact file was already uploaded as "${dup.originalName}".`);

    const base = { id: fileId, projectId, originalName, format: kind.format, size: upload.size, sha256 };
    let record: SourceFile;
    try {
      const parsed = await parseToDisk(projectId, fileId, filePath, kind);
      record = await prisma.sourceFile.create({ data: { ...base, ...parsedFields(parsed) } });
      // First successful upload moves the project out of DRAFT.
      await prisma.project.updateMany({ where: { id: projectId, status: "DRAFT" }, data: { status: "IN_PROGRESS" } });
    } catch (err) {
      if (!(err instanceof ParseError)) {
        await fs.rm(processedDir(projectId, fileId), { recursive: true, force: true });
        throw err;
      }
      // Keep the original so the user sees what failed; they can delete it.
      record = await prisma.sourceFile.create({ data: { ...base, status: "FAILED", parseError: err.message } });
    }
    return toDto(record);
  } catch (err) {
    await discard();
    // Two simultaneous uploads of the same bytes can both pass the pre-check; the unique index decides.
    if ((err as { code?: string }).code === "P2002") {
      await fs.rm(processedDir(projectId, fileId), { recursive: true, force: true });
      throw new HttpError(409, "This exact file was already uploaded to this project.");
    }
    throw err;
  }
}

async function findFile(projectId: string, fileId: string) {
  const file = await prisma.sourceFile.findFirst({ where: { id: fileId, projectId } });
  if (!file) throw new HttpError(404, "File not found");
  return file;
}

export async function listFiles(projectId: string) {
  await getProject(projectId);
  const files = await prisma.sourceFile.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } });
  return files.map(toDto);
}

export async function getFile(projectId: string, fileId: string) {
  return toDto(await findFile(projectId, fileId));
}

export async function previewFile(projectId: string, fileId: string, offset: number, limit: number) {
  const file = await findFile(projectId, fileId);
  if (file.status !== "PARSED") throw new HttpError(409, "This file could not be parsed, so there is nothing to preview.");

  const rows: Row[] = [];
  const stream = fsSync.createReadStream(path.join(processedDir(projectId, fileId), ROWS_FILE), { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let index = 0;
  for await (const line of rl) {
    if (!line) continue;
    if (index >= offset + limit) break;
    if (index >= offset) rows.push(JSON.parse(line) as Row);
    index++;
  }
  rl.close();
  stream.destroy();
  return { columns: JSON.parse(file.columns) as string[], rows, offset, limit, total: file.rowCount };
}

/** Excel only: re-parse a different sheet from the untouched original. */
export async function reparseSheet(projectId: string, fileId: string, sheet: string) {
  const file = await findFile(projectId, fileId);
  if (file.format !== "xlsx") throw new HttpError(400, "Only Excel files have multiple sheets.");
  const kind = detectKind(file.originalName)!;
  try {
    const parsed = await parseToDisk(projectId, fileId, storedPath(projectId, file), kind, sheet);
    await invalidateAnalysis(projectId, fileId); // different rows: statistics are stale (mappings re-sync by column name)
    return toDto(await prisma.sourceFile.update({ where: { id: fileId }, data: parsedFields(parsed) }));
  } catch (err) {
    if (err instanceof ParseError) throw new HttpError(422, err.message);
    throw err;
  }
}

export async function deleteFile(projectId: string, fileId: string) {
  const file = await findFile(projectId, fileId);
  await prisma.$transaction([
    prisma.validationRun.deleteMany({ where: { sourceFileId: fileId } }),
    prisma.importPackage.deleteMany({ where: { sourceFileId: fileId } }),
    prisma.metaobjectDefinition.deleteMany({ where: { sourceFileId: fileId } }),
    prisma.metafieldDefinition.deleteMany({ where: { sourceFileId: fileId } }),
    prisma.fieldMapping.deleteMany({ where: { sourceFileId: fileId } }),
    prisma.sourceFile.delete({ where: { id: fileId } }),
  ]);
  await fs.rm(storedPath(projectId, file), { force: true });
  await fs.rm(processedDir(projectId, fileId), { recursive: true, force: true });
  await removePackages(projectId, fileId);
}
