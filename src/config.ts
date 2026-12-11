// Konfiguration (YAML, mit zod geprüft) und Zugangsdaten aus Umgebungsvariablen bzw. *_FILE.
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export type DataValue =
  | string
  | number
  | boolean
  | DataValue[]
  | { each: string; as?: string; map: Record<string, DataValue> }
  | { [key: string]: DataValue };

const dataValue: z.ZodType<DataValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.object({ each: z.string(), as: z.string().optional(), map: z.record(dataValue) }).strict(),
    z.array(dataValue),
    z.record(dataValue),
  ]),
);

const cableSource = z
  .object({
    source: z.literal("cables"),
    /** Kabelart; "any" nimmt alle */
    category: z.enum(["power", "network", "console", "other", "any"]).default("any"),
    /** Exakte Portnamen am Server (ohne Groß-/Kleinschreibung). Jeder muss ein Kabel haben, sonst Fehler. */
    ports: z.array(z.string()).optional(),
    /** Portnamen, die ein Kabel haben dürfen, aber nicht müssen */
    optionalPorts: z.array(z.string()).optional(),
    /** Regulärer Ausdruck auf den Portnamen (ohne Groß-/Kleinschreibung), alle Treffer */
    portMatch: z.string().optional(),
    /** Mindestanzahl Kabel (Default: 1 bei portMatch, sonst durch `ports` bestimmt) */
    min: z.number().int().min(0).optional(),
    /** Welche Enden beschriftet werden: am Server, an der Gegenstelle oder beide */
    ends: z.enum(["here", "there", "both"]).default("here"),
    /** Bei "both": je Kabel beide Enden hintereinander (byCable) oder erst alle Server-Enden, dann alle Gegenstellen (byEnd) */
    endOrder: z.enum(["byCable", "byEnd"]).default("byCable"),
  })
  .strict();

const diskSource = z
  .object({
    /** "disks": nur belegte Schächte; "bays": alle Schächte laut `bays.count` (leere mit leerer Seriennummer) */
    source: z.enum(["disks", "bays"]),
    min: z.number().int().min(0).optional(),
  })
  .strict();

const forEach = z.discriminatedUnion("source", [cableSource, diskSource]);

const combine = z
  .object({
    /** Listenfeld der Tagwerk-Vorlage, in das die Teile kommen (z. B. "flags") */
    field: z.string().min(1),
    /** Höchstens so viele Teile je Etikett; mehr ergeben weitere Etiketten. Ohne Angabe: alle auf einem Etikett. */
    perLabel: z.number().int().min(1).optional(),
    /** Daten je Teil (mit `cable`/`disk`/`item` im Zugriff) */
    itemData: z.record(dataValue),
  })
  .strict();

const strOrList = z.union([z.string(), z.array(z.string()).min(1)]);

/** Auswahl nach dem Stecker/Port an dem Ende, das beschriftet wird (`cable.near`); alle Angaben müssen passen. */
const variantMatch = z
  .object({
    /** Grobe Bauform: rj45, sfp, qsfp, power, other */
    form: strOrList.optional(),
    /** Feine Bauform: rj45, sfp, sfp+, sfp28, sfp56, qsfp+, qsfp28, qsfp56, qsfp-dd, osfp, c13, c14, … */
    connector: strOrList.optional(),
    /** NetBox-Interface-/Port-Typ (Regex), z. B. "^100gbase" */
    portType: z.string().optional(),
    /** Portname (Regex, ohne Groß-/Kleinschreibung) */
    port: z.string().optional(),
    category: z.enum(["power", "network", "console", "other"]).optional(),
    /** NetBox-Kabeltyp (Regex), z. B. "^dac" */
    cableType: z.string().optional(),
  })
  .strict();

/** Andere Vorlage/anderes Ziel für Kabel, auf die `match` passt; die erste passende Variante gilt. */
const variant = z
  .object({
    name: z.string().optional(),
    match: variantMatch,
    template: z.string().regex(/^[A-Za-z0-9_-]+@\d+$/, 'Vorlage muss gepinnt sein, z. B. "kabelfahne@3"'),
    target: z.string().min(1),
    copies: z.number().int().min(1).max(999).optional(),
    policy: z.enum(["hold", "fit", "fill", "ignore"]).optional(),
    /** false: diese Steckertypen nicht zusammenfassen, sondern je Teil ein eigenes Etikett (dann `data` statt itemData) */
    combine: z.literal(false).optional(),
    /** überschreibt combine.perLabel / combine.field / combine.itemData für diese Variante */
    perLabel: z.number().int().min(1).optional(),
    field: z.string().min(1).optional(),
    itemData: z.record(dataValue).optional(),
    data: z.record(dataValue).optional(),
  })
  .strict();

const labelSpec = z
  .object({
    /** Frei benannte Art, eindeutig je Gerätetyp; Auswahl mit --only bzw. in der Oberfläche */
    kind: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/i, "nur Buchstaben, Ziffern, - und _"),
    title: z.string().optional(),
    /** Gruppen zum Auswählen, z. B. ["cables"]; `kind` selbst ist immer auswählbar */
    groups: z.array(z.string()).default([]),
    /** Tagwerk-Vorlage, gepinnt: "id@3" */
    template: z
      .string()
      .regex(/^[A-Za-z0-9_-]+@\d+$/, 'Vorlage muss gepinnt sein, z. B. "kabelfahne@3"')
      .optional(),
    /** Tagwerk-Ziel (Slug); Ziele bestimmen Drucker und Rolle */
    target: z.string().min(1).optional(),
    /** Vorlage/Ziel nach Steckertyp wählen (nur mit forEach über Kabel); ohne passende Variante gilt template/target */
    variants: z.array(variant).optional(),
    copies: z.number().int().min(1).max(999).default(1),
    policy: z.enum(["hold", "fit", "fill", "ignore"]).optional(),
    /** Bedingung: Art wird nur gedruckt, wenn der Ausdruck einen Wert liefert (z. B. "{{asset.tag}}") */
    when: z.string().optional(),
    /** Fehlen Daten, wird die Art übersprungen (Hinweis) statt den ganzen Satz zu verhindern */
    optional: z.boolean().default(false),
    /** Je Kabel/Platte ein Etikett (oder, mit `combine`, mehrere Teile auf einem) */
    forEach: forEach.optional(),
    combine: combine.optional(),
    /** Daten fürs Etikett; mit forEach (ohne combine) mit Zugriff auf `cable`/`disk`/`item` */
    data: z.record(dataValue).default({}),
  })
  .strict()
  .refine((l) => !l.combine || l.forEach, { message: "combine braucht forEach", path: ["combine"] })
  .refine((l) => !l.variants?.length || l.forEach?.source === "cables", {
    message: "variants gibt es nur mit forEach: { source: cables }",
    path: ["variants"],
  })
  .refine((l) => (l.template && l.target) || l.variants?.length, {
    message: "template und target angeben (oder variants für jeden Steckertyp)",
    path: ["template"],
  });

const deviceType = z
  .object({
    description: z.string().optional(),
    /** Weitere NetBox-Gerätetyp-Slugs (Glob mit *), die diese Beschreibung nutzen, z. B. "dell-r7*" */
    match: z.array(z.string()).optional(),
    /** Erbt Schächte und Etikett-Arten von einem anderen Eintrag; eigene Arten mit gleichem kind ersetzen die geerbten */
    extends: z.string().optional(),
    /** Festplattenschächte dieses Gerätetyps */
    bays: z
      .object({
        count: z.number().int().min(0).max(200),
        first: z.number().int().default(0),
      })
      .optional(),
    labels: z.array(labelSpec).default([]),
  })
  .strict()
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    t.labels.forEach((l, i) => {
      if (seen.has(l.kind))
        ctx.addIssue({ code: "custom", message: `kind „${l.kind}“ doppelt`, path: ["labels", i, "kind"] });
      seen.add(l.kind);
    });
  });

/**
 * Eigenheit: Die echten Switches stehen mit 0 Interfaces im Rack; ein Gerät eines eigenen Gerätetyps („virtual chassis“,
 * nicht im Rack) trägt die Interfaces beider Switches, alle Kabel enden dort. Aus dem Interfacenamen (z. B. xe-1/0/8)
 * wird der echte Switch und die Portnummer bestimmt.
 */
const virtualChassis = z
  .object({
    /** NetBox-Gerätetyp-Slugs der Sammelgeräte */
    deviceTypes: z.array(z.string()).min(1),
    /** Regex auf den Interfacenamen; Gruppe 1 = Mitglied (FPC), Gruppe 3 = Port (Juniper-Schema <typ>-<fpc>/<pic>/<port>) */
    interfacePattern: z.string().default("^[a-z]+-(\\d+)/(\\d+)/(\\d+)$"),
    memberGroup: z.number().int().min(1).default(1),
    portGroup: z.number().int().min(1).default(3),
    /** Gerätetyp-Slugs der echten Switches (leer = alle Geräte im Rack außer dem Server selbst und PDUs ohne Position) */
    memberDeviceTypes: z.array(z.string()).optional(),
    /** NetBox-Rollen-Slugs der echten Switches (zusätzlicher Filter) */
    memberRoles: z.array(z.string()).optional(),
    /** Mitglied 0 ist der oberste (top-first) oder unterste (bottom-first) Switch im Rack des Servers */
    order: z.enum(["top-first", "bottom-first"]).default("top-first"),
    /** Text für `cable.far.text`/`near.text`; Variablen {{member}} {{port}} {{portNumber}} {{memberIndex}} {{chassis}} */
    text: z.string().default("{{member}} {{port}}"),
  })
  .strict();

const snipeDisks = z
  .object({
    source: z.enum(["none", "assigned-assets", "components", "custom-fields"]).default("none"),
    /** Nur Platten dieser Snipe-IT-Kategorie bzw. Komponentenkategorie (Name) */
    category: z.string().optional(),
    /** Woher der Schacht kommt: Name/Notizen der Platte oder ein Custom Field */
    bayFrom: z.enum(["name", "notes", "customField"]).default("name"),
    bayField: z.string().optional(),
    /** Regex mit Gruppe 1 = Schacht, z. B. "Bay (\\d+)" */
    bayRegex: z.string().default("(\\d+)"),
    /** Custom Field der Platte mit der Seriennummer; ohne Angabe das Seriennummernfeld */
    serialField: z.string().optional(),
    /** custom-fields: je Schacht ein Feld am Server, Regex mit Gruppe 1 = Schacht, Wert = Seriennummer */
    serialFieldPattern: z.string().default("^Disk\\s*(\\d+)\\s*(?:Serial|SN)$"),
    /** custom-fields: ein Mehrzeilenfeld am Server mit Zeilen "<schacht>: <seriennummer>" */
    serialListField: z.string().optional(),
    /** assigned-assets: Pfad unter /api/v1, {id} = Asset-ID des Servers (nicht an einer echten Instanz geprüft, siehe docs/decisions.md) */
    assignedAssetsPath: z.string().default("/hardware/{id}/assigned/assets"),
    /** components: Pfad unter /api/v1, {id} = Asset-ID des Servers (nicht an einer echten Instanz geprüft) */
    componentsPath: z.string().default("/hardware/{id}/assigned/components"),
  })
  .strict();

export const configSchema = z
  .object({
    tagwerk: z
      .object({
        url: z.string().url(),
        tokenEnv: z.string().default("TAGWERK_TOKEN"),
        /** Standard-Policy für Größenkonflikte, wenn eine Art keine eigene hat */
        policy: z.enum(["hold", "fit", "fill", "ignore"]).default("hold"),
        webhookSecretEnv: z.string().default("TAGWERK_WEBHOOK_SECRET"),
        /** Beim Drucken Render-Warnungen bestätigen (confirmWarnings) */
        confirmWarnings: z.boolean().default(false),
      })
      .strict(),
    netbox: z
      .object({
        url: z.string().url(),
        tokenEnv: z.string().default("NETBOX_TOKEN"),
        virtualChassis: virtualChassis.optional(),
      })
      .strict(),
    snipeit: z
      .object({
        url: z.string().url(),
        tokenEnv: z.string().default("SNIPEIT_TOKEN"),
        /** In dieser Reihenfolge wird das Asset gesucht */
        lookup: z
          .array(z.enum(["assetTag", "serial", "name"]))
          .min(1)
          .default(["assetTag", "serial"]),
        disks: snipeDisks.default({}),
      })
      .strict(),
    deviceTypes: z.record(deviceType),
  })
  .strict();

export type Config = z.infer<typeof configSchema>;
export type LabelSpec = z.infer<typeof labelSpec>;
export type DeviceTypeConfig = z.infer<typeof deviceType>;
export type ForEachSpec = z.infer<typeof forEach>;
export type SnipeDisksConfig = z.infer<typeof snipeDisks>;

export class ConfigError extends Error {}

const globToRe = (g: string) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");

/** Beschreibung zu einem NetBox-Gerätetyp-Slug: exakter Schlüssel, sonst erster `match`-Treffer; mit aufgelöstem `extends`. */
export function deviceTypeFor(config: Config, slug: string): DeviceTypeConfig | undefined {
  const key = config.deviceTypes[slug]
    ? slug
    : Object.keys(config.deviceTypes).find((k) => config.deviceTypes[k]!.match?.some((g) => globToRe(g).test(slug)));
  return key ? resolveType(config, key, []) : undefined;
}

function resolveType(config: Config, key: string, chain: string[]): DeviceTypeConfig {
  const t = config.deviceTypes[key];
  if (!t) throw new ConfigError(`deviceTypes.${key}: gibt es nicht (extends?)`);
  if (chain.includes(key)) throw new ConfigError(`deviceTypes: extends-Schleife ${[...chain, key].join(" → ")}`);
  if (!t.extends) return t;
  const parent = resolveType(config, t.extends, [...chain, key]);
  const own = new Set(t.labels.map((l) => l.kind));
  return {
    ...t,
    bays: t.bays ?? parent.bays,
    labels: [...parent.labels.filter((l) => !own.has(l.kind)), ...t.labels],
  };
}

/** Alle Gerätetyp-Schlüssel der Konfiguration, aufgelöst (für Prüfungen und die Oberfläche). */
export function resolvedTypes(config: Config): Record<string, DeviceTypeConfig> {
  return Object.fromEntries(Object.keys(config.deviceTypes).map((k) => [k, resolveType(config, k, [])]));
}

export function parseConfig(yamlText: string, source = "Konfiguration"): Config {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    throw new ConfigError(`${source}: kein gültiges YAML: ${(e as Error).message}`);
  }
  const r = configSchema.safeParse(raw);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join(".") || "(Wurzel)"}: ${i.message}`);
    throw new ConfigError(`${source} ist ungültig:\n${lines.join("\n")}`);
  }
  try {
    for (const [k, t] of Object.entries(resolvedTypes(r.data))) {
      if (!t.labels.length)
        throw new ConfigError(`deviceTypes.${k}: keine Etikett-Arten (labels oder extends angeben)`);
      const seen = new Set<string>();
      for (const l of t.labels) {
        if (seen.has(l.kind)) throw new ConfigError(`deviceTypes.${k}: kind „${l.kind}“ doppelt`);
        seen.add(l.kind);
      }
    }
  } catch (e) {
    if (e instanceof ConfigError) throw new ConfigError(`${source} ist ungültig:\n  ${e.message}`);
    throw e;
  }
  return r.data;
}

export function loadConfig(path: string): Config {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new ConfigError(`Konfiguration ${path} nicht lesbar: ${(e as Error).message}`);
  }
  return parseConfig(text, path);
}

/** Liest ein Geheimnis aus `NAME` oder `NAME_FILE` (Docker-/Kubernetes-Secrets). Wirft, wenn es fehlt. */
export function readSecret(envName: string, env: NodeJS.ProcessEnv = process.env): string {
  const direct = env[envName];
  if (direct) return direct.trim();
  const file = env[`${envName}_FILE`];
  if (file) {
    try {
      const v = readFileSync(file, "utf8").trim();
      if (v) return v;
    } catch (e) {
      throw new ConfigError(`${envName}_FILE (${file}) nicht lesbar: ${(e as Error).message}`);
    }
  }
  throw new ConfigError(`Zugangsdaten fehlen: Umgebungsvariable ${envName} (oder ${envName}_FILE) setzen`);
}

export function readOptionalSecret(envName: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    return readSecret(envName, env);
  } catch (e) {
    if (e instanceof ConfigError && e.message.startsWith("Zugangsdaten fehlen")) return undefined;
    throw e;
  }
}
