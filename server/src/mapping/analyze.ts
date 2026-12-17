import fsSync from "node:fs";
import readline from "node:readline";
import type { Row } from "../parsers/types.js";

export const VALUE_TYPES = ["integer", "decimal", "boolean", "date", "url", "html", "json", "keyvalue", "text"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];
export type ColumnType = ValueType | "empty";

export interface ColumnStats {
  name: string;
  nonEmpty: number;
  /** 0..1 */
  fillRate: number;
  /** exact for key-like columns (sku, handle...) and for <=100 values, otherwise HyperLogLog (~2% error) */
  distinct: number;
  distinctExact: boolean;
  /** every non-empty value occurs once (exact for key-like columns; within 2% otherwise) */
  unique: boolean;
  type: ColumnType;
  /** share of non-empty values that match `type` */
  typeShare: number;
  samples: string[];
  /** only when the column has at most 100 distinct values */
  topValues: { value: string; count: number }[] | null;
  minLength: number;
  maxLength: number;
  /** share of non-empty values that look like a|b|c lists (pipe with no surrounding spaces) */
  pipeShare: number;
  /** at least one value contains a line break */
  multiline: boolean;
  numericMin: number | null;
  numericMax: number | null;
}

/** Bump when the shape or meaning of the statistics changes: older cached analyses are recomputed. */
export const ANALYSIS_VERSION = 3;

export interface Analysis {
  version: number;
  rowCount: number;
  columns: ColumnStats[];
  /** groups of columns whose values are identical on every row */
  duplicateColumns: string[][];
  generatedAt: string;
  durationMs: number;
}

// ---------- value classification ----------

const RE_INT = /^-?\d+$/;
const RE_DEC = /^-?(\d+[.,]\d+|\d{1,3}(,\d{3})+(\.\d+)?)$/;
const RE_BOOL = /^(true|false|yes|no)$/i;
const RE_DATE = /^(\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}( \d{1,2}:\d{2}(:\d{2})?( ?[AaPp][Mm])?)?)$/;
const RE_URL = /^https?:\/\/\S+$/i;
const RE_IMAGE_PATH = /^\S+\.(jpe?g|png|gif|webp|svg|avif)(\?\S*)?$/i;
const RE_HTML = /<\/?[a-z][\s\S]*?>/i;
const RE_KV = /^[^=,|]+=[^,|]*(,[^=,|]+=[^,|]*)*$/;
/** "a|b" but not "Khaki | 34/32": multi-select exports do not put spaces around the pipe */
const RE_PIPE_LIST = /[^\s|]\|[^\s|]/;

export function classifyValue(raw: string): ValueType {
  const v = raw.trim();
  // leading zeros mean an identifier (SKU, barcode), not a number
  if (RE_INT.test(v)) return /^-?0\d/.test(v) ? "text" : "integer";
  if (RE_DEC.test(v)) return "decimal";
  if (RE_BOOL.test(v)) return "boolean";
  if (RE_DATE.test(v)) return "date";
  if (RE_URL.test(v) || RE_IMAGE_PATH.test(v)) return "url";
  if (RE_HTML.test(v)) return "html";
  const first = v[0];
  if ((first === "{" || first === "[") && v.length < 5000) {
    try {
      JSON.parse(v);
      return "json";
    } catch {
      /* fall through */
    }
  }
  if (v.includes("=") && RE_KV.test(v)) return "keyvalue";
  return "text";
}

// ---------- cheap hashing + HyperLogLog ----------

export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const HLL_P = 12;
const HLL_M = 1 << HLL_P;

class HyperLogLog {
  private regs = new Uint8Array(HLL_M);
  add(h: number) {
    const idx = h >>> (32 - HLL_P);
    const w = (h << HLL_P) >>> 0;
    const rank = w === 0 ? 32 - HLL_P + 1 : Math.clz32(w) + 1;
    if (rank > this.regs[idx]) this.regs[idx] = rank;
  }
  estimate(): number {
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < HLL_M; i++) {
      sum += 2 ** -this.regs[i];
      if (this.regs[i] === 0) zeros++;
    }
    const alpha = 0.7213 / (1 + 1.079 / HLL_M);
    let e = (alpha * HLL_M * HLL_M) / sum;
    if (e <= 2.5 * HLL_M && zeros > 0) e = HLL_M * Math.log(HLL_M / zeros); // small-range correction
    return Math.round(e);
  }
}

// ---------- per-column accumulator ----------

const EXACT_CAP = 100;
const KEY_EXACT_CAP = 3_000_000;
const SAMPLE_COUNT = 5;
const SAMPLE_MAX_LEN = 160;

/** Columns whose uniqueness matters (they identify a product or variant): counted exactly. */
const KEY_LIKE = /^(sku|variant sku|item sku|item number|handle|url key|url handle|slug|permalink|barcode|variant barcode|ean|upc|gtin|isbn|id|product id|parent sku)$/;
const isKeyLike = (name: string) => KEY_LIKE.test(name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());

class ColumnAccumulator {
  nonEmpty = 0;
  private hll = new HyperLogLog();
  private exact: Map<string, number> | null = new Map();
  private allValues: Set<string> | null;
  private samples: string[] = [];
  private typeCounts = new Map<ValueType, number>();
  private minLen = Infinity;
  private maxLen = 0;
  private numMin = Infinity;
  private numMax = -Infinity;
  private numCount = 0;
  private zeroOne = 0; // values that are exactly "0" or "1"
  private pipes = 0;
  private multiline = false;
  fp1 = 0x811c9dc5;
  fp2 = 0x9747b28c;

  constructor(readonly name: string) {
    this.allValues = isKeyLike(name) ? new Set() : null;
  }

  add(value: string) {
    const v = value.trim();
    // fingerprint covers every row (empties included) so identical columns can be found
    const h = v === "" ? 0 : hash32(v);
    this.fp1 = Math.imul(this.fp1 ^ h, 0x01000193) >>> 0;
    this.fp2 = Math.imul(this.fp2 + h, 0x85ebca6b) >>> 0;
    if (v === "") return;

    this.nonEmpty++;
    this.hll.add(h);
    if (v.length < this.minLen) this.minLen = v.length;
    if (v.length > this.maxLen) this.maxLen = v.length;

    if (this.exact) {
      this.exact.set(v, (this.exact.get(v) ?? 0) + 1);
      if (this.exact.size > EXACT_CAP) this.exact = null;
    }
    if (this.allValues) {
      this.allValues.add(v);
      if (this.allValues.size > KEY_EXACT_CAP) this.allValues = null; // too large: fall back to the estimate
    }
    if (this.samples.length < SAMPLE_COUNT && !this.samples.includes(v.slice(0, SAMPLE_MAX_LEN))) {
      this.samples.push(v.slice(0, SAMPLE_MAX_LEN));
    }

    if (RE_PIPE_LIST.test(v)) this.pipes++;
    if (!this.multiline && v.includes("\n")) this.multiline = true;

    const t = classifyValue(v);
    this.typeCounts.set(t, (this.typeCounts.get(t) ?? 0) + 1);
    if (v === "0" || v === "1") this.zeroOne++;
    if (t === "integer" || t === "decimal") {
      const n = Number(v.replace(/,(?=\d{3}\b)/g, "").replace(",", "."));
      if (Number.isFinite(n)) {
        this.numCount++;
        if (n < this.numMin) this.numMin = n;
        if (n > this.numMax) this.numMax = n;
      }
    }
  }

  finish(rowCount: number): ColumnStats {
    if (this.nonEmpty === 0) {
      return {
        name: this.name, nonEmpty: 0, fillRate: 0, distinct: 0, distinctExact: true, unique: false, type: "empty", typeShare: 0,
        samples: [], topValues: null, minLength: 0, maxLength: 0, pipeShare: 0, multiline: false, numericMin: null, numericMax: null,
      };
    }
    const distinctExact = this.allValues !== null || this.exact !== null;
    const distinct = this.allValues ? this.allValues.size : this.exact ? this.exact.size : this.hll.estimate();
    this.allValues = null; // release the memory

    // dominant type; integers and decimals together count as numeric
    const c = (t: ValueType) => this.typeCounts.get(t) ?? 0;
    const numeric = c("integer") + c("decimal");
    let type: ValueType;
    let share: number;
    if (this.zeroOne === this.nonEmpty || c("boolean") === this.nonEmpty) {
      type = "boolean";
      share = 1;
    } else if (numeric / this.nonEmpty >= 0.9) {
      type = c("decimal") > 0 ? "decimal" : "integer";
      share = numeric / this.nonEmpty;
    } else {
      const [top, n] = [...this.typeCounts.entries()].sort((a, b) => b[1] - a[1])[0];
      type = top;
      share = n / this.nonEmpty;
    }

    return {
      name: this.name,
      nonEmpty: this.nonEmpty,
      fillRate: rowCount ? this.nonEmpty / rowCount : 0,
      distinct,
      distinctExact,
      unique: distinctExact ? distinct === this.nonEmpty : distinct >= this.nonEmpty * 0.98,
      type,
      typeShare: share,
      samples: this.samples,
      topValues: this.exact
        ? [...this.exact.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count }))
        : null,
      minLength: this.minLen === Infinity ? 0 : this.minLen,
      maxLength: this.maxLen,
      pipeShare: this.pipes / this.nonEmpty,
      multiline: this.multiline,
      numericMin: this.numCount ? this.numMin : null,
      numericMax: this.numCount ? this.numMax : null,
    };
  }
}

/**
 * Statistics for records whose keys are not known up front (packed key=value
 * attributes). Same numbers as analyzeRows, minus duplicate-column detection.
 */
export class KeyedAnalyzer {
  private acc = new Map<string, ColumnAccumulator>();
  /** more distinct keys than `maxKeys` were seen; the extra ones were not analysed */
  truncated = false;

  constructor(private readonly maxKeys = 1000) {}

  add(pairs: Iterable<readonly [string, string]>) {
    for (const [key, value] of pairs) {
      let a = this.acc.get(key);
      if (!a) {
        if (this.acc.size >= this.maxKeys) {
          this.truncated = true;
          continue;
        }
        a = new ColumnAccumulator(key);
        this.acc.set(key, a);
      }
      a.add(value);
    }
  }

  finish(rowCount: number): ColumnStats[] {
    return [...this.acc.values()].map((a) => a.finish(rowCount));
  }
}

const cellToString = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

/** Single pass over the rows; memory is bounded by the number of columns, not rows. */
export async function analyzeRows(columns: string[], rows: AsyncIterable<Row>): Promise<Analysis> {
  const started = Date.now();
  const acc = columns.map((c) => new ColumnAccumulator(c));
  let rowCount = 0;
  for await (const row of rows) {
    rowCount++;
    for (let i = 0; i < acc.length; i++) acc[i].add(cellToString(row[acc[i].name]));
  }
  const stats = acc.map((a) => a.finish(rowCount));

  const groups = new Map<string, string[]>();
  acc.forEach((a, i) => {
    if (stats[i].nonEmpty === 0) return;
    const key = `${a.fp1}:${a.fp2}:${a.nonEmpty}`;
    groups.set(key, [...(groups.get(key) ?? []), a.name]);
  });

  return {
    version: ANALYSIS_VERSION,
    rowCount,
    columns: stats,
    duplicateColumns: [...groups.values()].filter((g) => g.length > 1),
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
  };
}

/** Reads rows.ndjson line by line. */
export async function* readNdjson(filePath: string): AsyncGenerator<Row> {
  const stream = fsSync.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) if (line) yield JSON.parse(line) as Row;
  } finally {
    rl.close();
    stream.destroy();
  }
}
