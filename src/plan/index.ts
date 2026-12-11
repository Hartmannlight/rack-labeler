// `plan` – das Herzstück: Gerätedaten (NetBox + Snipe-IT) und Konfiguration → Liste von Druckpositionen.
// Reine Funktion, keine I/O. Fehlende Quelldaten werden als Probleme je Gerät und Etikett-Art gemeldet; ein Plan mit
// Problemen wird nicht gedruckt (kein Teil-Satz).
import {
  deviceTypeFor,
  type Config,
  type DataValue,
  type DeviceTypeConfig,
  type ForEachSpec,
  type LabelSpec,
} from "../config.ts";
import type { CableFacts, DeviceFacts, DiskFacts, EndFacts, Problem } from "../model.ts";
import { ExpressionError, evalExpr, evalTemplate, MissingValueError, referencedPaths } from "./expr.ts";

export interface PlanItem {
  kind: string;
  /** Position innerhalb der Art (bei mehreren Etiketten einer Art, 0-basiert) */
  part: number;
  partCount: number;
  template: string;
  target: string;
  copies: number;
  policy: "hold" | "fit" | "fill" | "ignore";
  title: string;
  data: Record<string, unknown>;
  /** Kurztext für CLI und Oberfläche */
  summary: string;
}

export interface SkippedKind {
  kind: string;
  reason: string;
}

export interface Plan {
  device: string;
  deviceType: string;
  /** Arten, die in diesem Durchlauf ausgewählt waren (Reihenfolge der Konfiguration) */
  selected: string[];
  items: PlanItem[];
  problems: Problem[];
  skipped: SkippedKind[];
  /** Hinweise, die den Druck nicht verhindern (z. B. keine einzige Platte in Snipe-IT gefunden) */
  warnings: string[];
}

export interface PlanOptions {
  /** Nur diese Arten bzw. Gruppen */
  only?: string[];
  exclude?: string[];
  /** ISO-Datum für {{today}}; Standard heute */
  today?: string;
}

type Scope = Record<string, unknown>;

/** Aufzählbare Quelle (Kabel-Ende, Platte, Schacht) samt Scope-Beitrag */
interface SourceItem {
  label: string;
  scope: Scope;
}

const naturalCompare = (a: string, b: string) => a.localeCompare(b, "de", { numeric: true });

export function bayList(facts: DeviceFacts, type: DeviceTypeConfig): DiskFacts[] {
  if (!type.bays) return [];
  const out: DiskFacts[] = [];
  for (let i = 0; i < type.bays.count; i++) {
    const bay = String(type.bays.first + i);
    out.push(facts.disks.find((d) => d.bay === bay) ?? { bay, serial: "", model: "", sizeGb: null, assetTag: null });
  }
  return out;
}

function baseScope(facts: DeviceFacts, type: DeviceTypeConfig, today: string): Scope {
  return {
    device: facts.device,
    asset: facts.asset ?? undefined,
    disks: [...facts.disks].sort((a, b) => naturalCompare(a.bay, b.bay)),
    bays: bayList(facts, type),
    cables: facts.cables,
    today,
  };
}

/** Erklärt einen fehlenden Wert so, dass man in NetBox/Snipe-IT weiß, wo zu suchen ist. */
function explainMissing(path: string, facts: DeviceFacts, context: string): string {
  const root = path.split(".")[0];
  const prefix = context ? `${context}: ` : "";
  if (root === "asset" && !facts.asset) {
    return `${prefix}kein Snipe-IT-Asset (${facts.assetProblem ?? "nicht gefunden"}), „${path}“ nicht verfügbar`;
  }
  if (root === "asset")
    return `${prefix}Snipe-IT-Feld „${path}“ ist leer (Asset ${facts.asset?.tag ?? facts.asset?.id})`;
  if (root === "device") return `${prefix}NetBox-Feld „${path}“ ist leer (Gerät ${facts.device.name})`;
  if (root === "cable") return `${prefix}Kabeldaten „${path}“ fehlen in NetBox`;
  if (root === "disk" || root === "disks" || root === "bays") {
    return `${prefix}Plattendaten „${path}“ fehlen${facts.disksProblem ? ` (${facts.disksProblem})` : " in Snipe-IT"}`;
  }
  return `${prefix}Wert „${path}“ fehlt`;
}

function evalData(value: DataValue, scope: Scope, facts: DeviceFacts, context: string, errors: string[]): unknown {
  if (typeof value === "string") {
    try {
      return evalTemplate(value, scope);
    } catch (e) {
      if (e instanceof MissingValueError) errors.push(explainMissing(e.path, facts, context));
      else if (e instanceof ExpressionError) errors.push(`${context ? context + ": " : ""}${e.message}`);
      else throw e;
      return undefined;
    }
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((v) => evalData(v, scope, facts, context, errors));
  if ("each" in value && "map" in value && typeof value.each === "string") {
    let list: unknown;
    try {
      list = evalExpr(value.each.replace(/^\{\{|\}\}$/g, "").trim(), scope);
    } catch (e) {
      if (e instanceof MissingValueError) errors.push(explainMissing(e.path, facts, context));
      else if (e instanceof ExpressionError) errors.push(e.message);
      else throw e;
      return undefined;
    }
    if (!Array.isArray(list)) {
      errors.push(`${context ? context + ": " : ""}„${value.each}“ ist keine Liste`);
      return undefined;
    }
    const as = typeof value.as === "string" ? value.as : "item";
    return list.map((el, i) => {
      const inner: Scope = { ...scope, [as]: el, item: el, index: i + 1, count: list.length };
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value.map)) out[k] = evalData(v, inner, facts, context, errors);
      return out;
    });
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, DataValue>))
    out[k] = evalData(v, scope, facts, context, errors);
  return out;
}

function evalRecord(
  rec: Record<string, DataValue>,
  scope: Scope,
  facts: DeviceFacts,
  context: string,
  errors: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) out[k] = evalData(v, scope, facts, context, errors);
  return out;
}

const endScope = (e: EndFacts | null) => e ?? undefined;

function cableItems(
  spec: Extract<ForEachSpec, { source: "cables" }>,
  facts: DeviceFacts,
  kind: string,
  problems: Problem[],
): SourceItem[] {
  const dev = facts.device.name;
  const inCategory = (c: CableFacts) => spec.category === "any" || c.category === spec.category;
  const candidates = facts.cables.filter(inCategory);
  const chosen: CableFacts[] = [];
  const add = (c: CableFacts) => {
    if (!chosen.includes(c)) chosen.push(c);
  };
  const portKey = (s: string) => s.trim().toLowerCase();

  for (const name of spec.ports ?? []) {
    const cable = candidates.find((c) => portKey(c.here.port) === portKey(name));
    if (cable) {
      add(cable);
      continue;
    }
    const port = facts.ports.find((p) => portKey(p.name) === portKey(name));
    problems.push({
      device: dev,
      kind,
      code: port ? "missing_cable" : "missing_port",
      message: port ? `${name} hat kein Kabel in NetBox` : `Port „${name}“ gibt es am Gerät ${dev} in NetBox nicht`,
    });
  }
  for (const name of spec.optionalPorts ?? []) {
    const cable = candidates.find((c) => portKey(c.here.port) === portKey(name));
    if (cable) add(cable);
  }
  if (spec.portMatch) {
    const re = new RegExp(spec.portMatch, "i");
    const matched = candidates.filter((c) => re.test(c.here.port));
    matched.forEach(add);
    const min = spec.min ?? 1;
    if (matched.length < min) {
      problems.push({
        device: dev,
        kind,
        code: "too_few_items",
        message: `${matched.length} Kabel an Ports /${spec.portMatch}/ gefunden, erwartet mindestens ${min}`,
      });
    }
  } else if (!spec.ports && !spec.optionalPorts) {
    candidates.forEach(add);
    const min = spec.min ?? 1;
    if (chosen.length < min) {
      problems.push({
        device: dev,
        kind,
        code: "too_few_items",
        message: `${chosen.length} Kabel (${spec.category}) gefunden, erwartet mindestens ${min}`,
      });
    }
  }
  if (spec.min !== undefined && (spec.ports || spec.optionalPorts) && !spec.portMatch && chosen.length < spec.min) {
    problems.push({
      device: dev,
      kind,
      code: "too_few_items",
      message: `${chosen.length} Kabel gefunden, erwartet mindestens ${spec.min}`,
    });
  }

  const make = (c: CableFacts, end: "here" | "there"): SourceItem => {
    const near = end === "here" ? c.here : c.there;
    const far = end === "here" ? c.there : c.here;
    const cable = {
      id: c.id,
      label: c.label ?? undefined,
      type: c.type ?? undefined,
      color: c.color ?? undefined,
      lengthM: c.lengthM ?? undefined,
      category: c.category,
      here: c.here,
      there: endScope(c.there),
      a: c.here,
      b: endScope(c.there),
      end,
      endNumber: end === "here" ? 1 : 2,
      near: endScope(near),
      far: endScope(far),
    };
    return {
      label: `${c.here.port}${end === "there" ? " (Gegenstelle)" : ""}`,
      scope: { cable, item: cable, port: c.here.port },
    };
  };
  const ends: ("here" | "there")[] = spec.ends === "both" ? ["here", "there"] : [spec.ends];
  const out: SourceItem[] = [];
  if (spec.ends === "both" && spec.endOrder === "byEnd") {
    for (const e of ends) for (const c of chosen) out.push(make(c, e));
  } else {
    for (const c of chosen) for (const e of ends) out.push(make(c, e));
  }
  return out;
}

function diskItems(
  spec: Extract<ForEachSpec, { source: "disks" | "bays" }>,
  facts: DeviceFacts,
  type: DeviceTypeConfig,
  kind: string,
  problems: Problem[],
): SourceItem[] {
  const dev = facts.device.name;
  if (facts.disksProblem) {
    problems.push({
      device: dev,
      kind,
      code: "source_error",
      message: `Platten aus Snipe-IT nicht lesbar: ${facts.disksProblem}`,
    });
    return [];
  }
  let list: DiskFacts[];
  if (spec.source === "bays") {
    if (!type.bays) {
      problems.push({
        device: dev,
        kind,
        code: "no_config",
        message: `Für den Gerätetyp ist keine Schachtzahl (bays.count) konfiguriert`,
      });
      return [];
    }
    list = bayList(facts, type);
    const known = new Set(list.map((d) => d.bay));
    for (const d of facts.disks) {
      if (!known.has(d.bay)) {
        problems.push({
          device: dev,
          kind,
          code: "data_invalid",
          message: `Platte ${d.serial ?? "?"} liegt in Schacht ${d.bay}, den es bei ${type.bays.count} Schächten ab ${type.bays.first} nicht gibt`,
        });
      }
    }
  } else {
    list = [...facts.disks].sort((a, b) => naturalCompare(a.bay, b.bay));
  }
  const min = spec.min ?? 0;
  if (list.length < min) {
    problems.push({
      device: dev,
      kind,
      code: "too_few_items",
      message: `${list.length} Platten gefunden, erwartet mindestens ${min}`,
    });
  }
  return list.map((d) => ({ label: `Schacht ${d.bay}`, scope: { disk: d, item: d } }));
}

function describe(data: Record<string, unknown>): string {
  const parts: string[] = [];
  const walk = (v: unknown) => {
    if (parts.length >= 5) return;
    if (typeof v === "string" && v) parts.push(v);
    else if (typeof v === "number") parts.push(String(v));
    else if (Array.isArray(v)) v.slice(0, 3).forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(data);
  return parts.join(" · ");
}

/** Liest die Art Plattendaten (disks/bays/disk)? Dann blockiert ein Plattenproblem aus Snipe-IT sie. */
function usesDisks(spec: LabelSpec): boolean {
  const roots = new Set(["disks", "bays", "disk"]);
  const check = (v: DataValue): boolean => {
    if (typeof v === "string") {
      try {
        return referencedPaths(v).some((p) => roots.has(p.split(".")[0]!));
      } catch {
        return false;
      }
    }
    if (typeof v === "number" || typeof v === "boolean") return false;
    if (Array.isArray(v)) return v.some(check);
    if ("each" in v && "map" in v && typeof v.each === "string") {
      return (
        roots.has(
          v.each
            .replace(/^\{\{|\}\}$/g, "")
            .trim()
            .split(".")[0]!,
        ) || Object.values(v.map as Record<string, DataValue>).some(check)
      );
    }
    return Object.values(v as Record<string, DataValue>).some(check);
  };
  const f = spec.forEach?.source;
  return (
    f === "disks" ||
    f === "bays" ||
    Object.values(spec.data).some(check) ||
    Object.values(spec.combine?.itemData ?? {}).some(check)
  );
}

function planKind(
  spec: LabelSpec,
  facts: DeviceFacts,
  type: DeviceTypeConfig,
  scope: Scope,
  config: Config,
): { items: PlanItem[]; problems: Problem[]; skippedReason?: string } {
  const dev = facts.device.name;
  const problems: Problem[] = [];
  const policy = spec.policy ?? config.tagwerk.policy;
  const heading = spec.title ?? spec.kind;

  if (spec.when) {
    try {
      const v = evalTemplate(spec.when, scope);
      if (v === false || v === "false" || v === "0" || v === 0)
        return { items: [], problems, skippedReason: `Bedingung ${spec.when} nicht erfüllt` };
    } catch (e) {
      if (e instanceof MissingValueError)
        return { items: [], problems, skippedReason: `Bedingung ${spec.when} nicht erfüllt (${e.path} leer)` };
      problems.push({
        device: dev,
        kind: spec.kind,
        code: "data_invalid",
        message: `Bedingung ungültig: ${(e as Error).message}`,
      });
      return { items: [], problems };
    }
  }

  if (facts.disksProblem && usesDisks(spec) && !(spec.forEach?.source === "disks" || spec.forEach?.source === "bays")) {
    // forEach über Platten meldet das selbst; hier die Arten, die Platten nur in `data` lesen
    problems.push({
      device: dev,
      kind: spec.kind,
      code: "source_error",
      message: `Platten aus Snipe-IT nicht lesbar: ${facts.disksProblem}`,
    });
  }

  const errors: string[] = [];
  const toProblems = () =>
    [...new Set(errors)].map<Problem>((message) => ({ device: dev, kind: spec.kind, code: "missing_value", message }));

  interface Route {
    template: string;
    target: string;
    copies: number;
    policy: PlanItem["policy"];
    single?: boolean;
    perLabel?: number;
    field?: string;
    itemData?: Record<string, DataValue>;
    data?: Record<string, DataValue>;
  }
  const baseRoute = (): Route | null =>
    spec.template && spec.target ? { template: spec.template, target: spec.target, copies: spec.copies, policy } : null;

  const make = (route: Route, data: Record<string, unknown>, part: number, partCount: number): PlanItem => ({
    kind: spec.kind,
    part,
    partCount,
    template: route.template,
    target: route.target,
    copies: route.copies,
    policy: route.policy,
    title: `${dev} · ${heading}${partCount > 1 ? ` ${part + 1}/${partCount}` : ""}`,
    data,
    summary: describe(data),
  });

  // Ohne forEach: ein Etikett aus den Gerätedaten
  if (!spec.forEach) {
    const route = baseRoute()!;
    const data = evalRecord(spec.data, scope, facts, "", errors);
    problems.push(...toProblems());
    return { items: problems.length ? [] : [make(route, data, 0, 1)], problems };
  }

  const items =
    spec.forEach.source === "cables"
      ? cableItems(spec.forEach, facts, spec.kind, problems)
      : diskItems(spec.forEach, facts, type, spec.kind, problems);

  // Vorlage/Ziel je Teil: erste passende Variante nach dem Stecker am beschrifteten Ende, sonst template/target
  const routeFor = (it: SourceItem): Route | null => {
    const cable = it.scope.cable as { near?: EndFacts; far?: EndFacts; category: string; type?: string } | undefined;
    for (const v of spec.variants ?? []) {
      if (cable && variantMatches(v.match, cable)) {
        return {
          template: v.template,
          target: v.target,
          copies: v.copies ?? spec.copies,
          policy: v.policy ?? policy,
          single: v.combine === false,
          perLabel: v.perLabel,
          field: v.field,
          itemData: v.itemData,
          data: v.data,
        };
      }
    }
    const base = baseRoute();
    if (!base) {
      const near = cable?.near;
      problems.push({
        device: dev,
        kind: spec.kind,
        code: "no_variant",
        message: `${it.label}: keine Vorlage für Stecker ${near?.connector ?? "?"} (${near?.portType ?? "Typ unbekannt"}) – in variants ergänzen`,
      });
    }
    return base;
  };

  const endProblems = (it: SourceItem) => {
    const cable = it.scope.cable as { near?: EndFacts; far?: EndFacts } | undefined;
    for (const e of [cable?.near, cable?.far]) {
      if (e?.problem)
        problems.push({ device: dev, kind: spec.kind, code: "data_invalid", message: `${it.label}: ${e.problem}` });
    }
  };

  const routed = items.map((it) => {
    endProblems(it);
    return { it, route: routeFor(it) };
  });

  if (spec.combine) {
    const combine = spec.combine;
    // Teile mit gleicher Vorlage/gleichem Ziel kommen auf Etiketten zusammen (Reihenfolge des ersten Auftretens)
    const groups = new Map<string, { route: Route; parts: Record<string, unknown>[] }>();
    const singles: { route: Route; it: SourceItem; i: number }[] = [];
    routed.forEach(({ it, route }, i) => {
      if (!route) return;
      if (route.single) {
        singles.push({ route, it, i });
        return;
      }
      const sc = { ...scope, ...it.scope, index: i + 1, count: items.length };
      const part = evalRecord(route.itemData ?? combine.itemData, sc, facts, it.label, errors);
      const key = `${route.template}|${route.target}|${route.policy}|${route.copies}`;
      const g = groups.get(key) ?? { route, parts: [] };
      g.parts.push(part);
      groups.set(key, g);
    });
    type Out = {
      route: Route;
      chunk?: Record<string, unknown>[];
      data?: Record<string, unknown>;
      ci: number;
      cn: number;
    };
    const labels: Out[] = [];
    for (const g of groups.values()) {
      const size = g.route.perLabel ?? combine.perLabel ?? Math.max(1, g.parts.length);
      const n = Math.ceil(g.parts.length / size);
      for (let c = 0; c < n; c++)
        labels.push({ route: g.route, chunk: g.parts.slice(c * size, (c + 1) * size), ci: c, cn: n });
    }
    for (const { route, it, i } of singles) {
      const sc = { ...scope, ...it.scope, index: i + 1, count: items.length };
      labels.push({ route, data: evalRecord(route.data ?? spec.data, sc, facts, it.label, errors), ci: 0, cn: 1 });
    }
    const out: PlanItem[] = [];
    labels.forEach((l, k) => {
      if (l.data) {
        out.push(make(l.route, l.data, k, labels.length));
        return;
      }
      const chunk = l.chunk!;
      const sc = { ...scope, chunk: { index: l.ci + 1, count: l.cn, size: chunk.length }, items: chunk.length };
      const data = evalRecord(l.route.data ?? spec.data, sc, facts, "", errors);
      data[l.route.field ?? combine.field] = chunk;
      out.push(make(l.route, data, k, labels.length));
    });
    problems.push(...toProblems());
    return { items: problems.length ? [] : out, problems };
  }

  const out: PlanItem[] = [];
  routed.forEach(({ it, route }, i) => {
    if (!route) return;
    const sc = { ...scope, ...it.scope, index: i + 1, count: items.length };
    out.push(make(route, evalRecord(route.data ?? spec.data, sc, facts, it.label, errors), i, items.length));
  });
  problems.push(...toProblems());
  return { items: problems.length ? [] : out, problems };
}

function variantMatches(
  m: NonNullable<LabelSpec["variants"]>[number]["match"],
  cable: { near?: EndFacts; category: string; type?: string },
): boolean {
  const near = cable.near;
  if (!near) return false;
  const oneOf = (want: string | string[] | undefined, have: string) =>
    want === undefined || (Array.isArray(want) ? want : [want]).some((w) => w.toLowerCase() === have.toLowerCase());
  const re = (pattern: string | undefined, have: string | null | undefined) =>
    pattern === undefined || (have != null && new RegExp(pattern, "i").test(have));
  return (
    oneOf(m.form, near.form) &&
    oneOf(m.connector, near.connector) &&
    re(m.portType, near.portType) &&
    re(m.port, near.port) &&
    (m.category === undefined || m.category === cable.category) &&
    re(m.cableType, cable.type)
  );
}

export function selectKinds(
  type: DeviceTypeConfig,
  only?: string[],
  exclude?: string[],
): { specs: LabelSpec[]; unknown: string[] } {
  const matches = (l: LabelSpec, names: string[]) => names.some((n) => n === l.kind || l.groups.includes(n));
  let specs = type.labels;
  const unknown: string[] = [];
  if (only?.length) {
    for (const n of only) if (!type.labels.some((l) => matches(l, [n]))) unknown.push(n);
    specs = specs.filter((l) => matches(l, only));
  }
  if (exclude?.length) specs = specs.filter((l) => !matches(l, exclude));
  return { specs, unknown };
}

export function buildPlan(facts: DeviceFacts, config: Config, opts: PlanOptions = {}): Plan {
  const dev = facts.device.name;
  const typeSlug = facts.device.typeSlug;
  const plan: Plan = {
    device: dev,
    deviceType: typeSlug,
    selected: [],
    items: [],
    problems: [],
    skipped: [],
    warnings: [],
  };
  const type = deviceTypeFor(config, typeSlug);
  if (!type) {
    plan.problems.push({
      device: dev,
      kind: "device",
      code: "no_config",
      message: `Gerätetyp „${typeSlug}“ ist in der Konfiguration nicht beschrieben (deviceTypes.${typeSlug})`,
    });
    return plan;
  }
  const { specs, unknown } = selectKinds(type, opts.only, opts.exclude);
  for (const n of unknown) {
    plan.problems.push({
      device: dev,
      kind: n,
      code: "unknown_kind",
      message: `Art oder Gruppe „${n}“ gibt es für ${typeSlug} nicht (vorhanden: ${type.labels.map((l) => l.kind).join(", ")})`,
    });
  }
  const scope = baseScope(facts, type, opts.today ?? new Date().toISOString().slice(0, 10));
  for (const spec of specs) {
    plan.selected.push(spec.kind);
    const r = planKind(spec, facts, type, scope, config);
    if (spec.optional && (r.problems.length || r.skippedReason)) {
      plan.skipped.push({
        kind: spec.kind,
        reason: r.skippedReason ?? `optional, übersprungen: ${r.problems.map((p) => p.message).join("; ")}`,
      });
      continue;
    }
    if (r.skippedReason) {
      plan.skipped.push({ kind: spec.kind, reason: r.skippedReason });
      continue;
    }
    plan.problems.push(...r.problems);
    plan.items.push(...r.items);
    if (usesDisks(spec) && !facts.disksProblem && facts.disks.length === 0 && type.bays?.count) {
      plan.warnings.push(
        `${spec.kind}: Snipe-IT kennt keine einzige Platte für ${dev}; die Schächte werden ohne Seriennummer gedruckt`,
      );
    }
  }
  if (!specs.length && !unknown.length) {
    plan.problems.push({ device: dev, kind: "device", code: "unknown_kind", message: "Keine Etikett-Art ausgewählt" });
  }
  return plan;
}

/** Kürzester Weg für Aufrufer: darf dieser Plan gedruckt werden? */
export function isPrintable(plan: Plan): boolean {
  return plan.problems.length === 0 && plan.items.length > 0;
}
