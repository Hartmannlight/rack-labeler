// Kleine Ausdruckssprache für die Datenzuordnung in der Konfiguration, angelehnt an die Bindungen von Tagwerk:
//   "{{device.name}}"                       → Wert (steht ein Platzhalter allein, bleibt der Typ erhalten: Listen, Zahlen)
//   "{{device.rack}}-U{{device.position}}"  → Text
//   "{{asset.notes | default('–') | upper}}"
// Fehlende Werte (null, undefined, "") sind ein Fehler (MissingValueError), außer `default(...)` fängt sie ab.
// Bewusst klein gehalten und ohne eval.

export class MissingValueError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`Wert „${path}“ fehlt`);
    this.path = path;
  }
}

export class ExpressionError extends Error {}

type Scope = Record<string, unknown>;

const isBlank = (v: unknown): boolean => v === null || v === undefined || v === "";

export function resolvePath(scope: Scope, path: string): unknown {
  let cur: unknown = scope;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

interface FilterCall {
  name: string;
  args: unknown[];
}

function parseArgs(src: string): unknown[] {
  const args: unknown[] = [];
  let i = 0;
  while (i < src.length) {
    while (src[i] === " " || src[i] === ",") i++;
    if (i >= src.length) break;
    const q = src[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      let out = "";
      while (j < src.length && src[j] !== q) {
        if (src[j] === "\\" && j + 1 < src.length) j++;
        out += src[j];
        j++;
      }
      if (src[j] !== q) throw new ExpressionError(`Zeichenkette nicht beendet: ${src}`);
      args.push(out);
      i = j + 1;
    } else {
      let j = i;
      while (j < src.length && src[j] !== ",") j++;
      const raw = src.slice(i, j).trim();
      const n = Number(raw);
      if (raw === "true") args.push(true);
      else if (raw === "false") args.push(false);
      else if (raw !== "" && Number.isFinite(n)) args.push(n);
      else throw new ExpressionError(`Argument nicht verständlich: ${raw}`);
      i = j;
    }
  }
  return args;
}

/** Zerlegt "path | f(a) | g" in Pfad und Filter, ohne an "|" in Zeichenketten zu zerbrechen. */
function parseExpr(expr: string): { path: string; filters: FilterCall[] } {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]!;
    if (quote) {
      cur += c;
      if (c === "\\") cur += expr[++i] ?? "";
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "|") {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (quote) throw new ExpressionError(`Zeichenkette nicht beendet: ${expr}`);
  parts.push(cur);
  const path = (parts[0] ?? "").trim();
  if (!/^[A-Za-z_][\w.]*$/.test(path)) throw new ExpressionError(`Ungültiger Pfad „${path}“ in {{${expr}}}`);
  const filters = parts.slice(1).map((p) => {
    const m = /^\s*(\w+)\s*(?:\((.*)\))?\s*$/s.exec(p);
    if (!m) throw new ExpressionError(`Ungültiger Filter „${p.trim()}“ in {{${expr}}}`);
    return { name: m[1]!, args: m[2] !== undefined ? parseArgs(m[2]) : [] };
  });
  return { path, filters };
}

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

function applyFilter(f: FilterCall, v: unknown, path: string): unknown {
  const a = f.args;
  switch (f.name) {
    case "default":
      return isBlank(v) ? a[0] : v;
    case "upper":
      return str(v).toUpperCase();
    case "lower":
      return str(v).toLowerCase();
    case "trim":
      return str(v).trim();
    case "prefix":
      return isBlank(v) ? v : str(a[0]) + str(v);
    case "suffix":
      return isBlank(v) ? v : str(v) + str(a[0]);
    case "pad":
      return isBlank(v) ? v : str(v).padStart(Number(a[0] ?? 0), str(a[1] ?? " "));
    case "truncate": {
      const n = Number(a[0] ?? 0);
      const s = [...str(v)];
      const tail = a[1] === undefined ? "" : str(a[1]);
      return s.length > n ? s.slice(0, Math.max(0, n - [...tail].length)).join("") + tail : str(v);
    }
    case "slice":
      return [...str(v)].slice(Number(a[0] ?? 0), a[1] === undefined ? undefined : Number(a[1])).join("");
    case "replace":
      return str(v).split(str(a[0])).join(str(a[1]));
    case "number": {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new ExpressionError(`„${path}“ ist keine Zahl`);
      return n.toFixed(Number(a[0] ?? 0));
    }
    case "join":
      return Array.isArray(v) ? v.map(str).join(str(a[0] ?? ", ")) : v;
    case "first":
      return Array.isArray(v) ? v[0] : v;
    case "length":
      return Array.isArray(v) || typeof v === "string" ? v.length : 0;
    default:
      throw new ExpressionError(`Unbekannter Filter „${f.name}“`);
  }
}

/** Wertet einen einzelnen Ausdruck (ohne Klammern) aus. */
export function evalExpr(expr: string, scope: Scope): unknown {
  const { path, filters } = parseExpr(expr);
  let v = resolvePath(scope, path);
  for (const f of filters) v = applyFilter(f, v, path);
  // Mit `default(...)` hat der Autor ausdrücklich entschieden, wie ein leerer Wert aussehen soll (auch "")
  if (isBlank(v) && !filters.some((f) => f.name === "default")) throw new MissingValueError(path);
  return v;
}

const PLACEHOLDER = /\{\{([\s\S]*?)\}\}/g;

/** Setzt alle Platzhalter in einer Zeichenkette ein. Steht ein einziger Platzhalter allein, bleibt der Typ erhalten. */
export function evalTemplate(template: string, scope: Scope): unknown {
  const single = /^\s*\{\{([\s\S]*?)\}\}\s*$/.exec(template);
  if (single && !single[1]!.includes("{{")) return evalExpr(single[1]!, scope);
  return template.replace(PLACEHOLDER, (_m, e: string) => str(evalExpr(e, scope)));
}

/** Alle Pfade, die ein Ausdruck liest (für Hinweise in Fehlermeldungen/Tests). */
export function referencedPaths(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(PLACEHOLDER)) out.push(parseExpr(m[1]!).path);
  return out;
}
