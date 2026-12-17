import fs from "node:fs/promises";
import path from "node:path";
import { processedDir } from "../config/paths.js";
import { ANALYSIS_VERSION, KeyedAnalyzer, readNdjson, type ColumnStats } from "../mapping/analyze.js";
import { parsePacked, variationAxes } from "../metafields/packed.js";

const ATTRIBUTES_FILE = "attributes.json";
/** Bump when the packed-value parser changes. */
export const ATTRIBUTES_VERSION = 1;

export interface AttributeAnalysis {
  version: number;
  analysisVersion: number;
  column: string;
  variationsColumn: string | null;
  rowCount: number;
  rowsWithData: number;
  /** one entry per attribute key found inside the packed column */
  keys: ColumnStats[];
  /** attribute codes used as variant axes in the variations column */
  axes: string[];
  truncated: boolean;
  generatedAt: string;
  durationMs: number;
}

const inFlight = new Map<string, Promise<AttributeAnalysis>>();

/**
 * Expands a packed key=value column (and the variant axes of a packed variations
 * column) in one streaming pass. Cached next to the rows.
 */
export async function getAttributeAnalysis(
  projectId: string,
  fileId: string,
  rowCount: number,
  column: string,
  variationsColumn: string | null,
): Promise<AttributeAnalysis> {
  const dir = processedDir(projectId, fileId);
  const cachePath = path.join(dir, ATTRIBUTES_FILE);
  try {
    const c = JSON.parse(await fs.readFile(cachePath, "utf8")) as AttributeAnalysis;
    if (
      c.version === ATTRIBUTES_VERSION && c.analysisVersion === ANALYSIS_VERSION &&
      c.column === column && c.variationsColumn === variationsColumn && c.rowCount === rowCount
    ) {
      return c;
    }
  } catch {
    /* no usable cache */
  }

  const jobKey = `${fileId}\u0000${column}\u0000${variationsColumn ?? ""}`;
  const running = inFlight.get(jobKey);
  if (running) return running;

  const job = (async () => {
    const started = Date.now();
    const analyzer = new KeyedAnalyzer();
    const axes = new Set<string>();
    let rows = 0;
    let rowsWithData = 0;
    for await (const row of readNdjson(path.join(dir, "rows.ndjson"))) {
      rows++;
      const packed = row[column];
      if (typeof packed === "string" && packed.trim() !== "") {
        rowsWithData++;
        analyzer.add(parsePacked(packed));
      }
      if (variationsColumn) {
        const v = row[variationsColumn];
        if (typeof v === "string" && v !== "") variationAxes(v, axes);
      }
    }
    const result: AttributeAnalysis = {
      version: ATTRIBUTES_VERSION,
      analysisVersion: ANALYSIS_VERSION,
      column,
      variationsColumn,
      rowCount: rows,
      rowsWithData,
      keys: analyzer.finish(rows),
      axes: [...axes],
      truncated: analyzer.truncated,
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
    };
    const tmp = `${cachePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(result));
    await fs.rename(tmp, cachePath);
    return result;
  })().finally(() => inFlight.delete(jobKey));
  inFlight.set(jobKey, job);
  return job;
}

export async function invalidateAttributes(projectId: string, fileId: string) {
  await fs.rm(path.join(processedDir(projectId, fileId), ATTRIBUTES_FILE), { force: true });
}
