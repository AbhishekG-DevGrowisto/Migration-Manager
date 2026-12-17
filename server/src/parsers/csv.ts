import fs from "node:fs/promises";
import Papa from "papaparse";
import { normalizeHeaders } from "./grid.js";
import { ParseError, SINK_BATCH_SIZE, type ParsedData, type Row, type RowSink } from "./types.js";

const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/**
 * CSV/TSV, parsed row by row so memory stays flat for very large files (only the
 * text itself is held, never the row objects). All values stay strings so SKUs like
 * "00123" are preserved. Columns with a blank header are kept only if they contain data.
 */
export async function parseCsv(filePath: string, sink: RowSink, delimiter?: string): Promise<ParsedData> {
  const text = (await fs.readFile(filePath, "utf8")).replace(/^﻿/, "");
  if (!text.trim()) throw new ParseError("The file is empty.");
  // U+FFFD means invalid UTF-8 bytes (typically a Windows-1252 export from Excel).
  const encodingWarning = text.includes("�")
    ? ["Some characters could not be decoded: the file is probably not UTF-8 (e.g. Windows-1252). Re-save it as UTF-8 and upload again."]
    : [];

  let header: string[] | null = null;
  let headerWidth = 0;
  let names: string[] = [];
  const hasData: boolean[] = [];
  let batch: Row[] = [];
  let rowCount = 0;
  let mismatched = 0;
  let quoteError: string | null = null;

  const blankHeader = (i: number) => i >= headerWidth || isBlank(header![i]);

  Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: "greedy",
    delimiter: delimiter ?? "",
    step: (results, parser) => {
      const quotes = results.errors.find((e) => e.type === "Quotes");
      if (quotes) {
        quoteError = `Malformed CSV (row ${(quotes.row ?? 0) + 1}): ${quotes.message}`;
        parser.abort();
        return;
      }
      const cells = results.data;
      if (!header) {
        header = cells;
        headerWidth = cells.length;
        names = normalizeHeaders(cells);
        return;
      }
      if (cells.length !== headerWidth) mismatched++;
      if (cells.length > names.length) {
        // Extra cells beyond the header become "Column N"; naming is prefix-stable.
        names = normalizeHeaders(Array.from({ length: cells.length }, (_, i) => header![i] ?? ""));
      }
      const row: Row = {};
      for (let i = 0; i < names.length; i++) {
        const v = cells[i] ?? "";
        if (!isBlank(v)) hasData[i] = true;
        if (blankHeader(i) && isBlank(v)) continue; // blank-header columns only carry real values
        row[names[i]] = v;
      }
      batch.push(row);
      rowCount++;
      if (batch.length >= SINK_BATCH_SIZE) {
        sink(batch);
        batch = [];
      }
    },
  });

  if (quoteError) throw new ParseError(quoteError);
  if (!header) throw new ParseError("The file contains no data.");
  if (batch.length > 0) sink(batch);

  const columns = names.filter((_, i) => !blankHeader(i) || hasData[i]);
  if (columns.length === 0) throw new ParseError("The file contains no columns.");

  const warnings = [...encodingWarning];
  if (mismatched > 0) warnings.push(`${mismatched} row(s) have a different number of fields than the header.`);
  return { columns, rowCount, warnings };
}
