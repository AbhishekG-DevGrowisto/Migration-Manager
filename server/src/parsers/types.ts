export const SOURCE_FORMATS = ["csv", "xlsx", "json"] as const;
export type SourceFormat = (typeof SOURCE_FORMATS)[number];

export type Row = Record<string, unknown>;

/** Parsers hand rows over in batches so large files never have to sit in memory as one array. */
export type RowSink = (rows: Row[]) => void;

export const SINK_BATCH_SIZE = 5000;

export interface ParsedData {
  columns: string[];
  rowCount: number;
  /** xlsx only: all sheet names and the one that was parsed */
  sheets?: string[];
  selectedSheet?: string;
  warnings: string[];
}

/** Thrown for files that cannot be parsed (bad content, empty, wrong structure). */
export class ParseError extends Error {}

/** Feeds an in-memory row list to a sink in batches. */
export function emitInBatches(rows: Row[], sink: RowSink) {
  for (let i = 0; i < rows.length; i += SINK_BATCH_SIZE) sink(rows.slice(i, i + SINK_BATCH_SIZE));
}
