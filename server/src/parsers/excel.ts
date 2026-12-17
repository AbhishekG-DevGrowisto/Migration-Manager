import readXlsxFile from "read-excel-file/node";
import { gridToRows } from "./grid.js";
import { emitInBatches, ParseError, type ParsedData, type RowSink } from "./types.js";

const cell = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

/** .xlsx: parses one sheet (default: first sheet that has data). Lists all sheet names. */
export async function parseExcel(filePath: string, sink: RowSink, sheet?: string): Promise<ParsedData> {
  let all: { sheet: string; data: unknown[][] }[];
  try {
    all = (await readXlsxFile(filePath)) as { sheet: string; data: unknown[][] }[];
  } catch (err) {
    throw new ParseError(`Could not read the Excel file: ${(err as Error).message}`);
  }
  if (all.length === 0) throw new ParseError("The workbook has no sheets.");

  const sheets = all.map((s) => s.sheet);
  let chosen = sheet ? all.find((s) => s.sheet === sheet) : all.find((s) => s.data.length > 0);
  if (sheet && !chosen) throw new ParseError(`Sheet "${sheet}" was not found.`);
  chosen ??= all[0];

  const grid = chosen.data.map((r) => r.map(cell));
  const { columns, rows } = gridToRows(grid);
  emitInBatches(rows, sink);
  const warnings = sheets.length > 1 ? [`Workbook has ${sheets.length} sheets; parsed "${chosen.sheet}".`] : [];
  return { columns, rowCount: rows.length, sheets, selectedSheet: chosen.sheet, warnings };
}
