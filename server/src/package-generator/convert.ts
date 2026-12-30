/**
 * Value conversion shared by the product builder and the validator. Every converter
 * returns `undefined` for "empty" and `null` for "present but not usable", so the
 * caller can keep the raw text and report it instead of silently dropping it.
 */

export type Converted<T> = T | null | undefined;

/** Windows-1252 code points above U+00FF mapped back to their byte (the 0x80-0x9F range). */
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89,
  0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};
/** A UTF-8 lead byte (U+00C2-U+00F4) shown as a Latin letter, followed by a continuation byte shown as Windows-1252 text. */
const CONTINUATION = `\\u0080-\\u00bf${Object.keys(CP1252).map((c) => `\\u${Number(c).toString(16).padStart(4, "0")}`).join("")}`;
const MOJIBAKE_LEAD = /[\u00c2-\u00f4]/;
const MOJIBAKE_PATTERN = new RegExp(`[\\u00c2-\\u00f4][${CONTINUATION}]`);

/**
 * Repairs text whose UTF-8 bytes were read as Windows-1252 (often more than once):
 * "Ã¢â‚¬â€" back to "—", "Â®" back to "®". Text without the telltale sequences, or that does
 * not decode cleanly, is returned unchanged.
 */
export function repairMojibake(s: string): string {
  let out = s;
  for (let pass = 0; pass < 3 && MOJIBAKE_LEAD.test(out) && MOJIBAKE_PATTERN.test(out); pass++) {
    const bytes: number[] = [];
    let ok = true;
    for (const ch of out) {
      const c = ch.codePointAt(0)!;
      if (c < 256) bytes.push(c);
      else if (CP1252[c] !== undefined) bytes.push(CP1252[c]);
      else {
        ok = false;
        break;
      }
    }
    if (!ok) break;
    const next = Buffer.from(bytes).toString("utf8");
    if (next.includes("�") || next === out) break;
    out = next;
  }
  return out;
}

/** Spreadsheet error literals ("#N/A", "#VALUE!"...) that leak into exports; they mean "no value". */
const SPREADSHEET_ERROR = /^#(n\/a|null!?|value!|ref!|div\/0!|name\?|num!)$/i;

export const isSpreadsheetError = (s: string) => SPREADSHEET_ERROR.test(s.trim());

export const clean = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  const s = String(v).trim();
  return SPREADSHEET_ERROR.test(s) ? "" : repairMojibake(s);
};

const TRUE = new Set(["yes", "y", "true", "1", "on", "enabled", "active", "published"]);
const FALSE = new Set(["no", "n", "false", "0", "off", "disabled", "inactive"]);

export function toBool(v: string): Converted<boolean> {
  if (v === "") return undefined;
  const k = v.toLowerCase();
  return TRUE.has(k) ? true : FALSE.has(k) ? false : null;
}

/** "1,234.50", "$12", "12,5" -> "1234.50", "12.00", "12.50". Keeps at least 2 decimals. */
export function toMoney(v: string): Converted<string> {
  if (v === "") return undefined;
  let s = v.replace(/\s+/g, "").replace(/^[A-Za-z]{3}(?=[\d.-])/, "").replace(/[$€£¥₹]/g, "").replace(/[A-Za-z]{3}$/, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const dec = (s.split(".")[1] ?? "").length;
  return dec <= 2 ? n.toFixed(2) : String(n);
}

export function toNumber(v: string): Converted<number> {
  const m = toMoney(v);
  return m === undefined ? undefined : m === null ? null : Number(m);
}

export function toInt(v: string): Converted<number> {
  const n = toNumber(v);
  if (n === undefined || n === null) return n;
  return Number.isInteger(n) ? n : null;
}

const WEIGHT_UNITS: Record<string, string> = {
  kg: "KILOGRAMS", kgs: "KILOGRAMS", kilogram: "KILOGRAMS", kilograms: "KILOGRAMS",
  g: "GRAMS", gr: "GRAMS", gram: "GRAMS", grams: "GRAMS",
  lb: "POUNDS", lbs: "POUNDS", pound: "POUNDS", pounds: "POUNDS",
  oz: "OUNCES", ounce: "OUNCES", ounces: "OUNCES",
};
export const toWeightUnit = (v: string): Converted<string> => (v === "" ? undefined : WEIGHT_UNITS[v.toLowerCase()] ?? null);

export function toInventoryPolicy(v: string): Converted<"DENY" | "CONTINUE"> {
  if (v === "") return undefined;
  const k = v.toLowerCase();
  if (["continue", "allow", "allowed", "1", "2", "yes", "true", "y"].includes(k)) return "CONTINUE";
  if (["deny", "0", "no", "false", "n"].includes(k)) return "DENY";
  return null;
}

export function toStatus(v: string): Converted<"ACTIVE" | "DRAFT" | "ARCHIVED"> {
  if (v === "") return undefined;
  const k = v.toLowerCase();
  if (["active", "enabled", "enable", "publish", "published", "1", "yes", "true", "online"].includes(k)) return "ACTIVE";
  // "2" is Magento's "Disabled" (1 = Enabled, 2 = Disabled)
  if (["draft", "disabled", "disable", "private", "pending", "0", "2", "no", "false", "inactive", "offline"].includes(k)) return "DRAFT";
  if (k === "archived") return "ARCHIVED";
  return null;
}

/** Magento tax classes: "Taxable Goods" charges tax, "None" does not. Plain yes/no values work too. */
export function toTaxable(v: string): Converted<boolean> {
  if (v === "") return undefined;
  if (/^(none|no tax|non[- ]?taxable|tax[- ]?exempt|exempt)/i.test(v)) return false;
  if (/taxable|standard|default/i.test(v)) return true;
  return toBool(v);
}

const COUNTRIES =
  "AF:Afghanistan;AL:Albania;DZ:Algeria;AR:Argentina;AM:Armenia;AU:Australia;AT:Austria;AZ:Azerbaijan;BH:Bahrain;BD:Bangladesh;BY:Belarus;BE:Belgium;BO:Bolivia;BA:Bosnia and Herzegovina;BR:Brazil;BG:Bulgaria;KH:Cambodia;CA:Canada;CL:Chile;CN:China;CO:Colombia;CR:Costa Rica;HR:Croatia;CY:Cyprus;CZ:Czech Republic,Czechia;DK:Denmark;DO:Dominican Republic;EC:Ecuador;EG:Egypt;SV:El Salvador;EE:Estonia;ET:Ethiopia;FI:Finland;FR:France;GE:Georgia;DE:Germany;GH:Ghana;GR:Greece;GT:Guatemala;HT:Haiti;HN:Honduras;HK:Hong Kong;HU:Hungary;IS:Iceland;IN:India;ID:Indonesia;IR:Iran;IQ:Iraq;IE:Ireland;IL:Israel;IT:Italy;JM:Jamaica;JP:Japan;JO:Jordan;KZ:Kazakhstan;KE:Kenya;KR:South Korea,Korea,Republic of Korea;KW:Kuwait;LA:Laos;LV:Latvia;LB:Lebanon;LT:Lithuania;LU:Luxembourg;MO:Macau,Macao;MY:Malaysia;MV:Maldives;MT:Malta;MU:Mauritius;MX:Mexico;MD:Moldova;MA:Morocco;MM:Myanmar,Burma;NP:Nepal;NL:Netherlands,Holland;NZ:New Zealand;NI:Nicaragua;NG:Nigeria;MK:North Macedonia,Macedonia;NO:Norway;OM:Oman;PK:Pakistan;PA:Panama;PY:Paraguay;PE:Peru;PH:Philippines;PL:Poland;PT:Portugal;PR:Puerto Rico;QA:Qatar;RO:Romania;RU:Russia,Russian Federation;SA:Saudi Arabia;RS:Serbia;SG:Singapore;SK:Slovakia;SI:Slovenia;ZA:South Africa;ES:Spain;LK:Sri Lanka;SE:Sweden;CH:Switzerland;TW:Taiwan;TZ:Tanzania;TH:Thailand;TN:Tunisia;TR:Turkey,Turkiye;UG:Uganda;UA:Ukraine;AE:United Arab Emirates,UAE;GB:United Kingdom,UK,Great Britain,England;US:United States,USA,United States of America;UY:Uruguay;UZ:Uzbekistan;VE:Venezuela;VN:Vietnam,Viet Nam;ZM:Zambia;ZW:Zimbabwe";
const COUNTRY_BY_NAME = new Map<string, string>();
for (const entry of COUNTRIES.split(";")) {
  const [code, names] = entry.split(":");
  for (const n of names.split(",")) COUNTRY_BY_NAME.set(n.toLowerCase(), code);
}

/** A 2-letter code, or a country name such as "Vietnam" turned into its code. */
export function toCountryCode(v: string): Converted<string> {
  if (v === "") return undefined;
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  return COUNTRY_BY_NAME.get(v.toLowerCase()) ?? null;
}

/** Accepts ISO dates and the common "12/31/2026" / "2026-12-31 10:00:00" shapes. Returns ISO date or date-time. */
export function toIsoDate(v: string, withTime: boolean): Converted<string> {
  if (v === "") return undefined;
  let d: Date | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) d = new Date(`${v}T00:00:00Z`);
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(v)) {
    const iso = v.replace(" ", "T");
    d = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`);
  } else {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(v);
    if (m) {
      const [, a, b, y, h = "0", mi = "0"] = m;
      // 13+ in the first slot can only be a day; otherwise month/day/year (the Magento default)
      const [mo, da] = Number(a) > 12 ? [b, a] : [a, b];
      d = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(da), Number(h), Number(mi)));
    }
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  return withTime ? d.toISOString().replace(/\.000Z$/, "Z") : d.toISOString().slice(0, 10);
}

/** Splits a cell holding several values. `|` wins, then `;`, then newlines. */
export function splitList(v: string, extra: string[] = []): string[] {
  if (v === "") return [];
  const sep = ["|", ";", "\n", ...extra].find((s) => v.includes(s));
  const parts = sep ? v.split(sep) : [v];
  return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
}

/** URL lists: commas separate URLs only when followed by another URL or path start. */
export function splitUrls(v: string): string[] {
  if (v === "") return [];
  const parts = v.split(/[|;\n]|,(?=\s*(?:https?:)?\/)/).map((p) => p.trim()).filter(Boolean);
  return [...new Set(parts)];
}

export const isAbsoluteUrl = (v: string) => /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(v);

/**
 * Magento keeps product images under `<store>/media/catalog/product` and exports only the part after it
 * ("/1/3/photo.jpg"). A store address on its own ("https://www.shop.com") gets that standard media folder, which is
 * what Matrixify's "Old server URL" does; an address that already has a path is used as given.
 */
export function magentoMediaBase(base: string | null): string | null {
  if (!base) return null;
  try {
    const u = new URL(base);
    return u.pathname.replace(/\/+$/, "") === "" ? `${u.origin}/media/catalog/product` : base;
  } catch {
    return base;
  }
}

/** Joins a base URL and a relative path; returns the input when it is already absolute or no base is set. */
export function absolutize(src: string, base: string | null): string {
  if (isAbsoluteUrl(src)) return src;
  if (/^\/\//.test(src)) return `https:${src}`;
  if (!base) return src;
  return `${base.replace(/\/+$/, "")}/${src.replace(/^\/+/, "")}`;
}

/** "Men's Shirt (Blue)" -> "mens-shirt-blue". Shopify handles: lowercase letters, digits, hyphens. */
export function slugify(v: string): string {
  return v
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 255);
}

const MEASURE_UNITS: Record<string, Record<string, string>> = {
  weight: { kg: "kg", g: "g", lb: "lb", lbs: "lb", oz: "oz" },
  dimension: { mm: "mm", cm: "cm", m: "m", in: "in", ft: "ft", yd: "yd" },
  volume: { ml: "ml", cl: "cl", l: "l", m3: "m3", floz: "us_fl_oz", gal: "us_gal" },
};

export interface MetafieldValueResult {
  /** value in Shopify's wire format, or null when the raw text does not fit the type */
  value: string | null;
  problem?: string;
}

const ok = (value: string): MetafieldValueResult => ({ value });
const bad = (problem: string): MetafieldValueResult => ({ value: null, problem });

/** Converts one raw cell to the string Shopify expects for the metafield type. */
export function convertMetafield(type: string, raw: string): MetafieldValueResult {
  const list = type.startsWith("list.");
  const base = list ? type.slice(5) : type;
  if (list) {
    let items: string[];
    if (raw.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return bad("not a JSON list");
        items = parsed.map((p) => (typeof p === "string" ? p : JSON.stringify(p)));
      } catch {
        return bad("not a valid JSON list");
      }
    } else {
      items = splitList(raw);
    }
    if (items.length === 0) return bad("no values");
    const out: unknown[] = [];
    for (const item of items) {
      const r = convertMetafield(base, item);
      if (r.value === null) return bad(`"${item.slice(0, 40)}": ${r.problem}`);
      out.push(base === "json" || ["rating", "weight", "dimension", "volume", "money"].includes(base) ? JSON.parse(r.value) : r.value);
    }
    return ok(JSON.stringify(out));
  }

  switch (base) {
    case "single_line_text_field":
      return raw.includes("\n") ? bad("contains line breaks") : raw.length > 255 ? bad("longer than 255 characters") : ok(raw);
    case "multi_line_text_field":
      return ok(raw);
    case "rich_text_field": {
      // already Shopify rich-text JSON, or plain text wrapped into a paragraph
      if (raw.startsWith("{")) {
        try {
          const j = JSON.parse(raw) as { type?: string };
          return j.type === "root" ? ok(raw) : bad("JSON is not a rich text document");
        } catch {
          return bad("not valid JSON");
        }
      }
      const text = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      return ok(JSON.stringify({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: text }] }] }));
    }
    case "number_integer": {
      const n = toInt(raw);
      return n === null || n === undefined ? bad("not a whole number") : ok(String(n));
    }
    case "number_decimal": {
      const n = toNumber(raw);
      return n === null || n === undefined ? bad("not a number") : ok(String(n));
    }
    case "boolean": {
      const b = toBool(raw);
      return b === null || b === undefined ? bad("not Yes/No or true/false") : ok(String(b));
    }
    case "date": {
      const d = toIsoDate(raw, false);
      return d === null || d === undefined ? bad("not a recognisable date") : ok(d);
    }
    case "date_time": {
      const d = toIsoDate(raw, true);
      return d === null || d === undefined ? bad("not a recognisable date and time") : ok(d);
    }
    case "url":
      return isAbsoluteUrl(raw) ? ok(raw) : bad("not an absolute http(s) URL");
    case "color":
      return /^#[0-9a-f]{6}$/i.test(raw) ? ok(raw.toUpperCase()) : bad("not a #RRGGBB colour");
    case "json":
      try {
        JSON.parse(raw);
        return ok(raw);
      } catch {
        return bad("not valid JSON");
      }
    case "money": {
      if (raw.startsWith("{")) {
        try {
          const j = JSON.parse(raw) as { amount?: unknown; currency_code?: unknown };
          return j.amount !== undefined && typeof j.currency_code === "string" ? ok(raw) : bad("JSON needs amount and currency_code");
        } catch {
          return bad("not valid JSON");
        }
      }
      return bad("needs a currency code (use JSON {amount, currency_code})");
    }
    case "rating":
      if (raw.startsWith("{")) {
        try {
          const j = JSON.parse(raw) as { value?: unknown; scale_min?: unknown; scale_max?: unknown };
          return j.value !== undefined && j.scale_min !== undefined && j.scale_max !== undefined ? ok(raw) : bad("JSON needs value, scale_min and scale_max");
        } catch {
          return bad("not valid JSON");
        }
      }
      return bad("needs a scale (use JSON {value, scale_min, scale_max})");
    case "weight":
    case "dimension":
    case "volume": {
      if (raw.startsWith("{")) {
        try {
          const j = JSON.parse(raw) as { value?: unknown; unit?: unknown };
          return j.value !== undefined && typeof j.unit === "string" ? ok(raw) : bad("JSON needs value and unit");
        } catch {
          return bad("not valid JSON");
        }
      }
      const m = /^(-?\d+(?:\.\d+)?)\s*([A-Za-z0-9]+)$/.exec(raw.replace(/\s+/g, " "));
      const unit = m ? MEASURE_UNITS[base][m[2].toLowerCase()] : undefined;
      return m && unit ? ok(JSON.stringify({ value: Number(m[1]), unit })) : bad(`needs a number and a unit such as "5 ${Object.keys(MEASURE_UNITS[base])[0]}"`);
    }
    default:
      // reference types (product, variant, collection, file, page) need Shopify ids; they cannot be set from text
      return bad(`${base} cannot be filled from text; it needs Shopify ids that only exist after import`);
  }
}
