import fs from "node:fs/promises";
import { emitInBatches, ParseError, type ParsedData, type Row, type RowSink } from "./types.js";

const isRecord = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Accepts a JSON array of objects, or an object that contains one
 * (e.g. { "products": [...] }). Nested values are kept as-is.
 */
export async function parseJson(filePath: string, sink: RowSink): Promise<ParsedData> {
  const text = (await fs.readFile(filePath, "utf8")).replace(/^﻿/, "");
  if (!text.trim()) throw new ParseError("The file is empty.");

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new ParseError(`Invalid JSON: ${(err as Error).message}`);
  }

  const warnings: string[] = [];
  let list: unknown[] | undefined;
  if (Array.isArray(data)) {
    list = data;
  } else if (isRecord(data)) {
    const candidates = Object.entries(data).filter(
      ([, v]) => Array.isArray(v) && v.length > 0 && v.every(isRecord),
    ) as [string, Row[]][];
    if (candidates.length > 0) {
      candidates.sort((a, b) => b[1].length - a[1].length);
      list = candidates[0][1];
      if (candidates.length > 1) {
        warnings.push(`Multiple arrays found; using "${candidates[0][0]}" (${list.length} items).`);
      }
    }
  }
  if (!list) throw new ParseError('Expected a JSON array of objects, or an object containing one (e.g. {"products": [...]}).');
  if (list.length === 0) throw new ParseError("The JSON array is empty.");
  if (!list.every(isRecord)) throw new ParseError("Every item in the JSON array must be an object.");

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of list as Row[]) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  emitInBatches(list as Row[], sink);
  return { columns, rowCount: list.length, warnings };
}
