// Normalisierte Gerätedaten. NetBox und Snipe-IT werden in diese Form abgebildet (src/netbox/mapping.ts,
// src/snipeit/mapping.ts); `plan` kennt nur noch diese Typen und führt keine I/O aus.

export interface EndFacts {
  /** Gerätename am Kabelende (null: Ende ohne Gerät, z. B. Stromeinspeisung oder unverbunden) */
  device: string | null;
  /** Portname, z. B. "PSU1", "QSFP1", "Eth1/23", bei Einspeisungen der Name der Einspeisung */
  port: string;
  rack: string | null;
  /** Höheneinheit (unterste U) */
  position: number | null;
  /** "R12-U23" wenn Rack und Position bekannt, sonst Rack oder null */
  rackU: string | null;
  /** Fertiger Kurztext "<gerät> <port>" bzw. nur "<port>" ohne Gerät */
  text: string;
  /** NetBox-Objekttyp, z. B. "dcim.interface" */
  objectType: string;
  /** NetBox-Typ des Ports ("100gbase-x-qsfp28", "iec-60320-c14") oder null, wenn unbekannt */
  portType: string | null;
  /** Feine Bauform: rj45, sfp, sfp+, sfp28, qsfp+, qsfp28, qsfp-dd, c13, c14, … ("other" wenn unbekannt) */
  connector: string;
  /** Grobe Bauform: rj45, sfp, qsfp, power, console, other */
  form: string;
  /** Portnummer, wenn aus dem Namen ableitbar (xe-1/0/8 → "8", "Eth1/23" → "23") */
  portNumber: string | null;
  /** Über ein Virtual-Chassis-Gerät aufgelöst: Name des Sammelgeräts, Mitgliedsnummer (FPC) und ursprünglicher Interfacename */
  chassis: string | null;
  memberIndex: number | null;
  chassisPort: string | null;
  /** Hinweis, wenn das Ende nicht sauber bestimmt werden konnte (z. B. kein Switch für FPC 2 im Rack) */
  problem: string | null;
}

export type CableCategory = "power" | "network" | "console" | "other";

export interface CableFacts {
  id: number;
  label: string | null;
  /** NetBox-Kabeltyp, z. B. "cat6", "dac-passive", "power" */
  type: string | null;
  color: string | null;
  lengthM: number | null;
  category: CableCategory;
  /** Ende am Server (diesem Gerät) */
  here: EndFacts;
  /** Gegenstelle(n); bei mehreren Terminierungen die erste, `thereCount` nennt die Anzahl */
  there: EndFacts | null;
  thereCount: number;
}

export interface PortFacts {
  name: string;
  /** NetBox-Objekttyp, z. B. "dcim.interface" */
  objectType: string;
  /** Interface-Typ (z. B. "100gbase-x-qsfp28"), Power-Port-Typ oder null */
  type: string | null;
  mgmtOnly: boolean;
  cableId: number | null;
}

export interface DeviceInfo {
  id: number;
  name: string;
  /** NetBox device_type slug, Schlüssel der Konfiguration */
  typeSlug: string;
  model: string | null;
  manufacturer: string | null;
  rack: string | null;
  position: number | null;
  face: "front" | "rear" | null;
  /** "R12-U23" */
  rackU: string | null;
  site: string | null;
  role: string | null;
  serial: string | null;
  assetTag: string | null;
  status: string | null;
  url: string | null;
}

export interface AssetInfo {
  id: number;
  tag: string | null;
  name: string | null;
  serial: string | null;
  model: string | null;
  modelNumber: string | null;
  manufacturer: string | null;
  category: string | null;
  status: string | null;
  location: string | null;
  supplier: string | null;
  purchaseDate: string | null;
  notes: string | null;
  url: string | null;
  /** Custom Fields: Anzeigename → Wert */
  fields: Record<string, string>;
}

export interface DiskFacts {
  bay: string;
  serial: string | null;
  model: string | null;
  sizeGb: number | null;
  /** Snipe-IT-Asset-Tag oder -ID der Platte, falls vorhanden */
  assetTag: string | null;
}

export interface DeviceFacts {
  device: DeviceInfo;
  /** null, wenn in Snipe-IT nichts gefunden wurde (`assetProblem` sagt warum) */
  asset: AssetInfo | null;
  assetProblem: string | null;
  disks: DiskFacts[];
  /** null, wenn Snipe-IT keine Platten liefern konnte (Grund in `disksProblem`) */
  disksProblem: string | null;
  cables: CableFacts[];
  ports: PortFacts[];
}

export interface Problem {
  device: string;
  /** Etikett-Art (`kind`) oder "device"/"source" für Quelldaten allgemein */
  kind: string;
  code:
    | "missing_value"
    | "missing_cable"
    | "missing_port"
    | "too_few_items"
    | "no_config"
    | "source_error"
    | "template_invalid"
    | "data_invalid"
    | "unknown_kind"
    | "no_variant";
  message: string;
}
