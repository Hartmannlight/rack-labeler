// Snipe-IT-Rohdaten → Asset und Platten je Schacht. Reine Funktionen, mit Fixtures getestet.
import type { SnipeDisksConfig } from "../config.ts";
import type { AssetInfo, DiskFacts } from "../model.ts";
import type { Json } from "./client.ts";

const nonEmpty = (v: unknown): string | null => {
  if (typeof v === "number") return String(v);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
};

/** Snipe-IT liefert Texte teils HTML-kodiert ("&amp;"). */
function decode(s: string | null): string | null {
  return s === null
    ? null
    : s
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'");
}

export function customFields(a: Json): Record<string, string> {
  const out: Record<string, string> = {};
  const cf = a?.custom_fields;
  if (cf && typeof cf === "object") {
    for (const [name, def] of Object.entries<Json>(cf)) {
      const v = nonEmpty(def?.value);
      if (v !== null) out[name] = decode(v) ?? v;
    }
  }
  return out;
}

export function mapAsset(a: Json, baseUrl: string): AssetInfo {
  return {
    id: a.id,
    tag: nonEmpty(a.asset_tag),
    name: decode(nonEmpty(a.name)),
    serial: nonEmpty(a.serial),
    model: decode(nonEmpty(a.model?.name)),
    modelNumber: nonEmpty(a.model_number),
    manufacturer: decode(nonEmpty(a.manufacturer?.name)),
    category: decode(nonEmpty(a.category?.name)),
    status: decode(nonEmpty(a.status_label?.name)),
    location: decode(nonEmpty(a.location?.name ?? a.rtd_location?.name)),
    supplier: decode(nonEmpty(a.supplier?.name)),
    purchaseDate: nonEmpty(a.purchase_date?.date ?? a.purchase_date),
    notes: decode(nonEmpty(a.notes)),
    url: `${baseUrl.replace(/\/+$/, "")}/hardware/${a.id}`,
    fields: customFields(a),
  };
}

export interface DiskMapResult {
  disks: DiskFacts[];
  /** Nicht zuordenbare Einträge (z. B. Platte ohne Schachtangabe) – blockiert Plattenetiketten für dieses Gerät */
  problem: string | null;
}

function bayOf(row: Json, cfg: SnipeDisksConfig): string | null {
  const re = new RegExp(cfg.bayRegex, "i");
  let source: string | null;
  if (cfg.bayFrom === "customField") {
    source = cfg.bayField ? (customFields(row)[cfg.bayField] ?? null) : null;
  } else source = decode(nonEmpty(cfg.bayFrom === "name" ? row.name : row.notes));
  if (source === null) return null;
  const m = re.exec(source);
  if (!m) return null;
  return m[1] ?? m[0];
}

/** Platten aus untergeordneten Assets bzw. Komponenten (je Zeile eine Platte). */
export function mapDiskRows(rows: Json[], cfg: SnipeDisksConfig): DiskMapResult {
  const disks: DiskFacts[] = [];
  const bad: string[] = [];
  const wantedCat = cfg.category?.toLowerCase();
  for (const row of rows) {
    const cat = decode(nonEmpty(row.category?.name))?.toLowerCase();
    if (wantedCat && cat !== wantedCat) continue;
    const bay = bayOf(row, cfg);
    const serial = nonEmpty(cfg.serialField ? customFields(row)[cfg.serialField] : row.serial);
    if (bay === null) {
      bad.push(
        `„${decode(nonEmpty(row.name)) ?? row.id}“ (${serial ?? "ohne Seriennummer"}) hat keine erkennbare Schachtangabe`,
      );
      continue;
    }
    disks.push({
      bay,
      serial,
      model: decode(nonEmpty(row.model?.name ?? row.model_number)),
      sizeGb: null,
      assetTag: nonEmpty(row.asset_tag),
    });
  }
  const dup = disks.find((d, i) => disks.findIndex((x) => x.bay === d.bay) !== i);
  if (dup) bad.push(`Schacht ${dup.bay} ist mehrfach belegt`);
  return { disks, problem: bad.length ? bad.join("; ") : null };
}

/** Platten aus Custom Fields des Server-Assets ("Disk 0 Serial" oder ein Mehrzeilenfeld "0: SN"). */
export function mapDiskFields(asset: Json, cfg: SnipeDisksConfig): DiskMapResult {
  const fields = customFields(asset);
  const disks: DiskFacts[] = [];
  const mk = (bay: string, serial: string): DiskFacts => ({ bay, serial, model: null, sizeGb: null, assetTag: null });
  const re = new RegExp(cfg.serialFieldPattern, "i");
  for (const [name, value] of Object.entries(fields)) {
    const m = re.exec(name);
    if (m?.[1] !== undefined) disks.push(mk(m[1], value));
  }
  const bad: string[] = [];
  if (cfg.serialListField) {
    const text = fields[cfg.serialListField];
    if (text) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const m = /^\s*([^:=]+?)\s*[:=]\s*(\S.*?)\s*$/.exec(line);
        if (m) disks.push(mk(m[1]!, m[2]!));
        else bad.push(`Zeile „${line.trim()}“ in „${cfg.serialListField}“ nicht lesbar`);
      }
    }
  }
  return { disks, problem: bad.length ? bad.join("; ") : null };
}
