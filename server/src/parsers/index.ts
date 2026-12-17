import fs from "node:fs/promises";
import path from "node:path";
import { parseCsv } from "./csv.js";
import { parseExcel } from "./excel.js";
import { parseJson } from "./json.js";
import { ParseError, type ParsedData, type RowSink, type SourceFormat } from "./types.js";

export * from "./types.js";

export interface FileKind {
  format: SourceFormat;
  delimiter?: string;
}

const EXTENSIONS: Record<string, FileKind> = {
  ".csv": { format: "csv" },
  ".tsv": { format: "csv", delimiter: "\t" },
  ".xlsx": { format: "xlsx" },
  ".json": { format: "json" },
};

export const SUPPORTED_EXTENSIONS = Object.keys(EXTENSIONS);

export function detectKind(fileName: string): FileKind | null {
  return EXTENSIONS[path.extname(fileName).toLowerCase()] ?? null;
}

/** Cheap content check so a renamed binary is not parsed as text (or vice versa). */
export async function sniff(filePath: string, kind: FileKind): Promise<void> {
  const fh = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);
    if (bytesRead === 0) throw new ParseError("The file is empty.");
    const isZip = head[0] === 0x50 && head[1] === 0x4b; // "PK"
    if (kind.format === "xlsx" && !isZip) throw new ParseError("This is not a valid .xlsx file.");
    if (kind.format !== "xlsx" && (isZip || head.includes(0))) {
      throw new ParseError(`This does not look like a text ${kind.format.toUpperCase()} file.`);
    }
  } finally {
    await fh.close();
  }
}

/** Parses a file, delivering rows to `sink` in batches; returns the metadata. */
export async function parseSource(
  filePath: string,
  kind: FileKind,
  sink: RowSink,
  opts: { sheet?: string } = {},
): Promise<ParsedData> {
  await sniff(filePath, kind);
  switch (kind.format) {
    case "csv":
      return parseCsv(filePath, sink, kind.delimiter);
    case "xlsx":
      return parseExcel(filePath, sink, opts.sheet);
    case "json":
      return parseJson(filePath, sink);
  }
}
