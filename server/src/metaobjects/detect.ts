import type { ColumnStats } from "../mapping/analyze.js";
import type { Confidence } from "../mapping/suggest.js";
import { humanize, recommendType, slugKey } from "../metafields/recommend.js";

export type MetaobjectKind = "values" | "json" | "group";

/** One source that could feed a metaobject: a whole column or one packed attribute. */
export interface MoSource {
  label: string;
  kind: "column" | "attribute";
  column: string;
  key: string;
  stats: ColumnStats;
}

export interface FieldSpec {
  key: string;
  name: string;
  type: string;
  /** where the value comes from: "value" (values kind), a JSON key, a source label (group); null = added by the user */
  from: string | null;
}

export interface Candidate {
  detectionKey: string;
  kind: MetaobjectKind;
  type: string;
  name: string;
  /** labels of every source involved */
  sources: string[];
  /** the source whose value identifies an entry (its metafield becomes the reference) */
  keySource: string;
  displayField: string;
  fields: FieldSpec[];
  /** a product can point at several entries */
  list: boolean;
  confidence: Confidence;
  reason: string;
}

/** names that usually denote a thing with its own details, not just a label */
const RE_ENTITY = /(guide|chart|brand|designer|author|artist|material|fabric|collection|store|location|ingredient|certif|swatch|care|technology|feature|team|licen[cs]e|warranty)/;
/** prefixes too generic to mean "these attributes describe one thing" */
const GENERIC_PREFIX = new Set(["product", "is", "has", "use", "custom", "meta", "new", "filter", "size", "color", "colour", "test", "google", "xml", "other", "item", "variant", "the", "a"]);
const RE_MEDIA_NAME = /(^|_)(image|images|img|photo|thumbnail|picture|video|file|path|url)(_|$)/;
const RE_MEDIA_VALUE = /^(no_selection|(https?:\/\/|\/)\S+|\S+\.(png|jpe?g|gif|webp|svg|pdf|mp4))$/i;
const RE_KEY_MEMBER =/_(name|title|code|id|handle)$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a JSON sample looks like: records we can turn into entries, or not. */
export function jsonShape(sample: string): "object" | "array" | null {
  try {
    const v: unknown = JSON.parse(sample);
    if (isObject(v)) return "object";
    if (Array.isArray(v) && v.length > 0 && v.every(isObject)) return "array";
  } catch {
    /* not JSON */
  }
  return null;
}

/**
 * Proposes metaobject structures from sources the user kept as metafields.
 * Pure: looks only at names and statistics. Group candidates still have to be
 * confirmed against the rows (see extract.ts) before they are shown.
 */
export function detectCandidates(sources: MoSource[]): Candidate[] {
  const out: Candidate[] = [];

  // 1. JSON records
  for (const s of sources) {
    if (s.stats.type !== "json" || s.stats.typeShare < 0.9 || s.stats.samples.length === 0) continue;
    const shapes = s.stats.samples.map(jsonShape);
    if (shapes.some((x) => x === null)) continue;
    out.push({
      detectionKey: `json:${s.label}`, kind: "json", type: slugKey(s.label), name: humanize(s.label),
      sources: [s.label], keySource: s.label, displayField: "", fields: [], // fields come from the data
      list: shapes.some((x) => x === "array"), confidence: "medium",
      reason: "Values are structured JSON records, which fit a metaobject with one field per property.",
    });
  }

  // 2. groups of attributes that describe the same thing (brand_name, brand_logo, brand_url)
  const byPrefix = new Map<string, MoSource[]>();
  for (const s of sources) {
    const slug = slugKey(s.label);
    const prefix = slug.split("_")[0];
    if (!slug.includes("_") && !sources.some((o) => o !== s && slugKey(o.label).startsWith(`${slug}_`))) continue;
    if (prefix.length < 3 || GENERIC_PREFIX.has(prefix)) continue;
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), s]);
  }
  for (const [prefix, members] of byPrefix) {
    if (members.length < 2) continue;
    const usable = members.filter((m) => m.stats.nonEmpty > 0);
    const key =
      usable.find((m) => slugKey(m.label) === prefix) ??
      usable.find((m) => RE_KEY_MEMBER.test(slugKey(m.label))) ??
      [...usable].filter((m) => m.stats.distinct > 1).sort((a, b) => a.stats.distinct - b.stats.distinct)[0];
    if (!key || key.stats.distinct < 2 || key.stats.distinct > 2000 || key.stats.nonEmpty / key.stats.distinct < 3) continue;
    const fieldKey = (m: MoSource) => {
      const rest = slugKey(m.label).slice(prefix.length).replace(/^_+/, "");
      return rest.length >= 2 ? rest : "name";
    };
    const fields: FieldSpec[] = [key, ...usable.filter((m) => m !== key)].map((m) => ({
      key: fieldKey(m), name: humanize(fieldKey(m)), type: recommendType(m.stats).type, from: m.label,
    }));
    if (new Set(fields.map((f) => f.key)).size !== fields.length) continue;
    out.push({
      detectionKey: `group:${[...usable.map((m) => m.label)].sort().join("|")}`, kind: "group", type: prefix, name: humanize(prefix),
      sources: usable.map((m) => m.label), keySource: key.label, displayField: fields[0].key, fields, list: false, confidence: "high",
      reason: `${usable.length} attributes start with "${prefix}_" and always change together, so they describe one reusable ${prefix}.`,
    });
  }

  // 3. a short list of values reused by many products
  for (const s of sources) {
    const st = s.stats;
    if (st.type !== "text" || st.multiline || st.maxLength > 120) continue;
    if (st.distinct < 2 || st.distinct > 300 || st.fillRate < 0.01 || st.nonEmpty / st.distinct < 10) continue;
    const slug = slugKey(s.label);
    if (/^test(_|$)/.test(slug)) continue;
    // image and file references are media, not records to reuse
    if (RE_MEDIA_NAME.test(slug) || (st.samples.length > 0 && st.samples.every((v) => RE_MEDIA_VALUE.test(v)))) continue;
    const entity = RE_ENTITY.test(slug);
    const list = st.pipeShare >= 0.05;
    // for lists the distinct count is of whole cells, not of the separate values
    const what = `${list ? "A short list of values" : `${st.distinct} values`} shared by ${st.nonEmpty.toLocaleString("en-US")} rows`;
    out.push({
      detectionKey: `values:${s.label}`, kind: "values", type: slug, name: humanize(s.label),
      sources: [s.label], keySource: s.label, displayField: "name",
      fields: [{ key: "name", name: "Name", type: "single_line_text_field", from: "value" }],
      list, confidence: entity ? "medium" : "low",
      reason: entity
        ? `${what}. A metaobject lets each one carry its own details (text, image, link) in one place.`
        : `${what}. Only worth a metaobject if each value needs extra details; otherwise keep the plain metafield.`,
    });
  }
  return out;
}
