/**
 * Parser for packed attribute columns such as Magento's additional_attributes:
 *
 *   bestseller=No,color=#B8B0A0,#B8B0A0,dna=<ul><li>Smooth, stretchy</li></ul>,gender=Men
 *
 * Values are usually NOT quoted and may contain commas, so a comma only ends a
 * value when it is followed by the next `key=`. Quoted values ("a, b" with ""
 * for a literal quote) are also understood.
 */

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/;
/** sticky: is there a `key=` starting exactly at lastIndex? */
const KEY_AT = /[A-Za-z_][A-Za-z0-9_.-]{0,79}=/y;

function keyStartsAt(s: string, index: number): boolean {
  KEY_AT.lastIndex = index;
  return KEY_AT.test(s);
}

export function parsePacked(input: string): [string, string][] {
  const out: [string, string][] = [];
  const s = input;
  const n = s.length;
  let i = 0;

  while (i < n) {
    while (i < n && (s[i] === "," || s[i] === " " || s[i] === "\n" || s[i] === "\r")) i++;
    const eq = s.indexOf("=", i);
    if (eq === -1) break;
    const key = s.slice(i, eq).trim();
    i = eq + 1;

    let value: string;
    if (s[i] === '"') {
      i++;
      let buf = "";
      while (i < n) {
        if (s[i] === '"') {
          if (s[i + 1] === '"') {
            buf += '"';
            i += 2;
            continue;
          }
          if (i + 1 >= n || s[i + 1] === ",") {
            i++;
            break;
          }
        }
        buf += s[i++];
      }
      value = buf;
    } else {
      let j = i;
      while (j < n && !(s[j] === "," && keyStartsAt(s, j + 1))) j++;
      value = s.slice(i, j);
      i = j;
    }

    if (KEY.test(key)) out.push([key, value.trim()]);
  }
  return out;
}

/**
 * The variants listed in a packed variations column, one record per variant with
 * lower-cased keys: `sku=A-1,size=M|sku=A-2,size=L` -> [{sku:"A-1",size:"M"}, {sku:"A-2",size:"L"}].
 */
export function parseVariations(input: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  let start = 0;
  for (let i = 0; i <= input.length; i++) {
    if (i === input.length || (input[i] === "|" && keyStartsAt(input, i + 1))) {
      const pairs = parsePacked(input.slice(start, i));
      if (pairs.length > 0) out.push(Object.fromEntries(pairs.map(([k, v]) => [k.toLowerCase(), v])));
      start = i + 1;
    }
  }
  return out;
}

/**
 * Attribute codes used as variant axes in a packed variations column, e.g.
 *   sku=A-1,size=M,color=Red|sku=A-2,size=L,color=Red   ->  ["size", "color"]
 */
export function variationAxes(input: string, into: Set<string> = new Set()): Set<string> {
  // variants are separated by a pipe that is directly followed by the next variant's first key
  let start = 0;
  for (let i = 0; i <= input.length; i++) {
    if (i === input.length || (input[i] === "|" && keyStartsAt(input, i + 1))) {
      for (const [key] of parsePacked(input.slice(start, i))) {
        if (key.toLowerCase() !== "sku") into.add(key);
      }
      start = i + 1;
    }
  }
  return into;
}
