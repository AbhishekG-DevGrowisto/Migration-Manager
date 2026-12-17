import { ParseError, type Row } from "./types.js";

const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Trim, fill blanks with "Column N" and de-duplicate ("name", "name_2", ...). */
export function normalizeHeaders(raw: unknown[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    const base = isBlank(h) ? `Column ${i + 1}` : String(h).trim();
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

/**
 * Turns a 2D grid (first non-empty row = header) into row objects.
 * Fully empty rows are skipped; columns with no header and no data are dropped.
 * Cell values are kept as given (no type coercion).
 */
export function gridToRows(grid: unknown[][]): { columns: string[]; rows: Row[] } {
  const headerIdx = grid.findIndex((r) => r.some((c) => !isBlank(c)));
  if (headerIdx === -1) throw new ParseError("The file contains no data.");

  const headerRow = grid[headerIdx];
  const body = grid.slice(headerIdx + 1).filter((r) => r.some((c) => !isBlank(c)));

  const width = Math.max(headerRow.length, ...body.map((r) => r.length));
  const keep: number[] = [];
  for (let i = 0; i < width; i++) {
    if (!isBlank(headerRow[i]) || body.some((r) => !isBlank(r[i]))) keep.push(i);
  }
  const columns = normalizeHeaders(keep.map((i) => headerRow[i]));
  const rows = body.map((r) => {
    const row: Row = {};
    keep.forEach((src, k) => {
      const v = r[src];
      row[columns[k]] = v === null || v === undefined ? "" : v;
    });
    return row;
  });
  if (columns.length === 0) throw new ParseError("The file contains no columns.");
  return { columns, rows };
}
