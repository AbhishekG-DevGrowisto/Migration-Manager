import crypto from "node:crypto";
import type { Row } from "../parsers/types.js";
import { parsePacked } from "../metafields/packed.js";
import { humanize } from "../metafields/recommend.js";
import type { Candidate, FieldSpec, MoSource } from "./detect.js";

export const EXTRACTION_VERSION = 1;
const MAX_DISTINCT = 5000;
const MAX_STORED = 2000;
const MAX_JSON_FIELDS = 30;

export interface Entry {
  handle: string;
  display: string;
  /** values keyed by FieldSpec.from */
  values: Record<string, unknown>;
  /** rows that point at this entry */
  count: number;
}

export interface CandidateData {
  entryCount: number;
  referencingRows: number;
  /** group only: share of rows whose member values agree with the entry (1 = always) */
  consistency: number | null;
  truncated: boolean;
  /** json only: fields discovered in the records */
  jsonFields: FieldSpec[] | null;
  displayFrom: string;
  entries: Entry[];
}

export interface Extraction {
  version: number;
  signature: string;
  rowCount: number;
  candidates: Record<string, CandidateData>;
}

export function signatureOf(candidates: Candidate[]): string {
  const spec = candidates.map((c) => [c.detectionKey, c.kind, c.sources, c.keySource, c.list]);
  return crypto.createHash("sha1").update(JSON.stringify(spec)).digest("hex");
}

/** "Size Guide (Men)" -> "size-guide-men" */
export function entryHandle(display: string): string {
  const s = display
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 200);
  return s || "entry";
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "string" ? v.trim() : typeof v === "object" ? JSON.stringify(v) : String(v));
/** key order must not make two equal records look different */
export const stable = (o: Record<string, unknown>) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));

function jsonFieldType(values: unknown[]): string {
  const seen = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (seen.length === 0) return "single_line_text_field";
  if (seen.every((v) => typeof v === "boolean")) return "boolean";
  if (seen.every((v) => typeof v === "number")) return seen.every((v) => Number.isInteger(v)) ? "number_integer" : "number_decimal";
  if (seen.some((v) => typeof v === "object")) return "json";
  const strings = seen.map(String);
  if (strings.every((v) => /^https?:\/\//i.test(v))) return "url";
  if (strings.every((v) => /^#[0-9a-f]{6}$/i.test(v))) return "color";
  return strings.some((v) => v.length > 255 || v.includes("\n")) ? "multi_line_text_field" : "single_line_text_field";
}

interface Acc {
  c: Candidate;
  map: Map<string, { display: string; values: Record<string, unknown>; count: number }>;
  rows: number;
  agree: number;
  truncated: boolean;
}

/** One streaming pass that builds the entries of every candidate. */
export async function extractEntries(rows: AsyncIterable<Row>, sources: MoSource[], candidates: Candidate[]): Promise<Extraction> {
  const byLabel = new Map(sources.map((s) => [s.label, s]));
  const packedColumns = [...new Set(sources.filter((s) => s.kind === "attribute").map((s) => s.column))];
  const accs: Acc[] = candidates.map((c) => ({ c, map: new Map(), rows: 0, agree: 0, truncated: false }));
  let rowCount = 0;

  const put = (a: Acc, id: string, display: string, values: Record<string, unknown>) => {
    const hit = a.map.get(id);
    if (hit) {
      hit.count++;
      return hit;
    }
    if (a.map.size >= MAX_DISTINCT) {
      a.truncated = true;
      return null;
    }
    const rec = { display, values, count: 1 };
    a.map.set(id, rec);
    return rec;
  };

  for await (const row of rows) {
    rowCount++;
    const packed = new Map<string, Map<string, string>>();
    for (const col of packedColumns) {
      const raw = row[col];
      packed.set(col, typeof raw === "string" && raw !== "" ? new Map(parsePacked(raw)) : new Map());
    }
    const get = (label: string): string => {
      const s = byLabel.get(label);
      if (!s) return "";
      return s.kind === "attribute" ? (packed.get(s.column)?.get(s.key) ?? "").trim() : text(row[s.column]);
    };

    for (const a of accs) {
      const { c } = a;
      const raw = get(c.keySource);
      if (raw === "") continue;

      if (c.kind === "values") {
        const parts = c.list ? raw.split("|").map((p) => p.trim()).filter(Boolean) : [raw];
        if (parts.length === 0) continue;
        a.rows++;
        for (const p of parts) put(a, p, p, { value: p });
      } else if (c.kind === "json") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        const records = (Array.isArray(parsed) ? parsed : [parsed]).filter(isObject);
        if (records.length === 0) continue;
        a.rows++;
        for (const r of records) put(a, stable(r), "", r);
      } else {
        a.rows++;
        const values: Record<string, unknown> = {};
        for (const label of c.sources) values[label] = get(label);
        const rec = put(a, raw, raw, values);
        if (!rec) continue;
        let same = true;
        for (const label of c.sources) {
          const seen = text(rec.values[label]);
          const now = text(values[label]);
          if (seen === "" && now !== "") rec.values[label] = now; // fill a gap; not a disagreement
          else if (now !== "" && now !== seen) same = false;
        }
        if (same) a.agree++;
      }
    }
  }

  const out: Record<string, CandidateData> = {};
  for (const a of accs) {
    const { c } = a;
    const records = [...a.map.values()].sort((x, y) => y.count - x.count);

    let jsonFields: FieldSpec[] | null = null;
    let displayFrom = c.kind === "values" ? "value" : c.keySource;
    if (c.kind === "json") {
      const keys: string[] = [];
      for (const r of records) for (const k of Object.keys(r.values)) if (!keys.includes(k) && keys.length < MAX_JSON_FIELDS) keys.push(k);
      const used = new Set<string>();
      jsonFields = keys.map((k) => {
        let key = k.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
        if (key.length < 2) key = `${key || "f"}_field`;
        while (used.has(key)) key = `${key.slice(0, 61)}_2`;
        used.add(key);
        return { key, name: humanize(k), type: jsonFieldType(records.map((r) => r.values[k])), from: k };
      });
      const isText = (f: FieldSpec) => f.type === "single_line_text_field";
      displayFrom =
        (jsonFields.find((f) => /^(name|title|label)$/.test(f.key)) ?? jsonFields.find((f) => /(name|title|label|code)/.test(f.key) && isText(f)) ?? jsonFields.find(isText) ?? jsonFields[0])?.from ?? "";
      for (const r of records) r.display = text(r.values[displayFrom]) || "Entry";
    }

    const handles = new Set<string>();
    const entries: Entry[] = records.slice(0, MAX_STORED).map((r) => {
      const base = entryHandle(r.display);
      let handle = base;
      for (let i = 2; handles.has(handle); i++) handle = `${base}-${i}`;
      handles.add(handle);
      return { handle, display: r.display, values: r.values, count: r.count };
    });

    out[c.detectionKey] = {
      entryCount: records.length,
      referencingRows: a.rows,
      consistency: c.kind === "group" ? (a.rows ? a.agree / a.rows : 0) : null,
      truncated: a.truncated,
      jsonFields,
      displayFrom,
      entries,
    };
  }
  return { version: EXTRACTION_VERSION, signature: signatureOf(candidates), rowCount, candidates: out };
}
