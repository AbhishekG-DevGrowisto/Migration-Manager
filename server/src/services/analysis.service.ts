import fs from "node:fs/promises";
import path from "node:path";
import { processedDir } from "../config/paths.js";
import { prisma } from "../config/prisma.js";
import { ANALYSIS_VERSION, analyzeRows, readNdjson, type Analysis } from "../mapping/analyze.js";
import { HttpError } from "../middleware/errorHandler.js";

const ANALYSIS_FILE = "analysis.json";
const inFlight = new Map<string, Promise<Analysis>>();

async function parsedFile(projectId: string, fileId: string) {
  const file = await prisma.sourceFile.findFirst({ where: { id: fileId, projectId } });
  if (!file) throw new HttpError(404, "File not found");
  if (file.status !== "PARSED") throw new HttpError(409, "This file could not be parsed, so it cannot be analysed or mapped.");
  return file;
}

/** Column statistics for a parsed file. Cached next to the rows; recomputed when stale. */
export async function getAnalysis(projectId: string, fileId: string, refresh = false): Promise<Analysis> {
  const file = await parsedFile(projectId, fileId);
  const dir = processedDir(projectId, fileId);
  const cachePath = path.join(dir, ANALYSIS_FILE);

  if (!refresh) {
    try {
      const cached = JSON.parse(await fs.readFile(cachePath, "utf8")) as Analysis;
      const columns: string[] = JSON.parse(file.columns);
      const same = cached.version === ANALYSIS_VERSION && cached.rowCount === file.rowCount && cached.columns.length === columns.length && cached.columns.every((c, i) => c.name === columns[i]);
      if (same) return cached;
    } catch {
      /* no cache yet */
    }
  }

  const running = inFlight.get(fileId);
  if (running) return running;

  const job = (async () => {
    const columns: string[] = JSON.parse(file.columns);
    const analysis = await analyzeRows(columns, readNdjson(path.join(dir, "rows.ndjson")));
    const tmp = `${cachePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(analysis));
    await fs.rename(tmp, cachePath);
    return analysis;
  })().finally(() => inFlight.delete(fileId));
  inFlight.set(fileId, job);
  return job;
}

/** Called when the rows change (e.g. another Excel sheet was parsed). */
export async function invalidateAnalysis(projectId: string, fileId: string) {
  await fs.rm(path.join(processedDir(projectId, fileId), ANALYSIS_FILE), { force: true });
  await fs.rm(path.join(processedDir(projectId, fileId), "attributes.json"), { force: true });
  await fs.rm(path.join(processedDir(projectId, fileId), "metaobjects.json"), { force: true });
  await fs.rm(path.join(processedDir(projectId, fileId), "drafts.ndjson"), { force: true });
  await fs.rm(path.join(processedDir(projectId, fileId), "drafts.meta.json"), { force: true });
  await fs.rm(path.join(processedDir(projectId, fileId), "validation.ndjson"), { force: true });
}
