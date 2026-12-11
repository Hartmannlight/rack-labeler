// NetBox-Rohdaten → normalisierte Fakten. Reine Funktionen, mit Fixtures getestet.
import type { CableCategory, CableFacts, DeviceInfo, EndFacts, PortFacts } from "../model.ts";
import { connectorOf } from "./connector.ts";
import type { Json, NetBoxBundle } from "./client.ts";

const rackU = (rack: string | null, pos: number | null): string | null =>
  rack ? (pos !== null && pos !== undefined ? `${rack}-U${Number.isInteger(pos) ? pos : pos.toFixed(1)}` : rack) : null;

const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function mapDevice(d: Json, baseUrl: string): DeviceInfo {
  const rack = nonEmpty(d.rack?.name);
  const position = typeof d.position === "number" ? d.position : null;
  return {
    id: d.id,
    name: d.name,
    typeSlug: d.device_type?.slug ?? "",
    model: nonEmpty(d.device_type?.model),
    manufacturer: nonEmpty(d.device_type?.manufacturer?.name),
    rack,
    position,
    face: d.face?.value === "front" || d.face?.value === "rear" ? d.face.value : null,
    rackU: rackU(rack, position),
    site: nonEmpty(d.site?.name),
    role: nonEmpty(d.role?.name ?? d.device_role?.name),
    serial: nonEmpty(d.serial),
    assetTag: nonEmpty(d.asset_tag),
    status: nonEmpty(d.status?.value),
    url: `${baseUrl.replace(/\/+$/, "")}/dcim/devices/${d.id}/`,
  };
}

export function mapPorts(b: NetBoxBundle): PortFacts[] {
  const out: PortFacts[] = [];
  const add = (list: Json[], objectType: string) => {
    for (const p of list) {
      out.push({
        name: p.name,
        objectType,
        type: nonEmpty(p.type?.value),
        mgmtOnly: p.mgmt_only === true,
        cableId: typeof p.cable?.id === "number" ? p.cable.id : null,
      });
    }
  };
  add(b.interfaces, "dcim.interface");
  add(b.powerPorts, "dcim.powerport");
  add(b.consolePorts, "dcim.consoleport");
  return out;
}

const POWER = new Set(["dcim.powerport", "dcim.poweroutlet", "dcim.powerfeed"]);
const CONSOLE = new Set(["dcim.consoleport", "dcim.consoleserverport"]);
const NETWORK = new Set(["dcim.interface", "dcim.frontport", "dcim.rearport", "circuits.circuittermination"]);

export function categoryOf(objectType: string): CableCategory {
  if (POWER.has(objectType)) return "power";
  if (CONSOLE.has(objectType)) return "console";
  if (NETWORK.has(objectType)) return "network";
  return "other";
}

const TO_M: Record<string, number> = { m: 1, cm: 0.01, km: 1000, ft: 0.3048, in: 0.0254, mi: 1609.344 };

function lengthInM(c: Json): number | null {
  if (typeof c.length !== "number") return null;
  const unit = c.length_unit?.value ?? "m";
  const f = TO_M[unit];
  return f === undefined ? null : Math.round(c.length * f * 100) / 100;
}

/** Portnummer aus dem Namen: letzte Zahl ("xe-1/0/8" → "8", "Eth1/23" → "23", "PSU1" → "1"); null ohne Ziffern. */
export function portNumberOf(name: string): string | null {
  const m = /(\d+)\D*$/.exec(name);
  return m ? m[1]! : null;
}

type VcOptions = {
  deviceTypes: string[];
  interfacePattern: string;
  memberGroup: number;
  portGroup: number;
  order: "top-first" | "bottom-first";
  text: string;
};

interface Lookup {
  farById: Map<number, Json>;
  portTypes: Map<string, string>; // "<objectType>:<id>" → NetBox-Typ
  members: Json[]; // echte Switches im Rack, sortiert: Index 0 = FPC 0
  vc: VcOptions | undefined;
}

function sortMembers(members: Json[], vc: VcOptions): Json[] {
  const withPos = members.filter((m) => typeof m.position === "number");
  const dir = vc.order === "top-first" ? -1 : 1;
  return withPos.sort((x, y) => dir * (x.position - y.position) || String(x.name).localeCompare(String(y.name)));
}

function fillText(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => vars[k] ?? "");
}

function mapEnd(term: Json, lk: Lookup, localDevice: Json): EndFacts {
  const objectType: string = term.object_type ?? "";
  const o: Json = term.object ?? {};
  const devRef = o.device;
  const dev: Json = devRef ? (lk.farById.get(devRef.id) ?? devRef) : null;
  // Einspeisungen (power feeds) haben kein Gerät, aber ein Rack
  let rack = nonEmpty(dev?.rack?.name) ?? nonEmpty(o.rack?.name);
  let position: number | null = typeof dev?.position === "number" ? dev.position : null;
  const port = String(o.name ?? o.display ?? term.object_id);
  let device = nonEmpty(devRef?.name ?? dev?.name);
  const portType = lk.portTypes.get(`${objectType}:${term.object_id}`) ?? null;
  const info = connectorOf(portType, objectType);
  const end: EndFacts = {
    device,
    port,
    rack,
    position,
    rackU: rackU(rack, position),
    text: device ? `${device} ${port}` : port,
    objectType,
    portType,
    connector: info.connector,
    form: info.form,
    portNumber: portNumberOf(port),
    chassis: null,
    memberIndex: null,
    chassisPort: null,
    problem: null,
  };

  // Eigenheit: Virtual-Chassis-Gerät → echter Switch und Port aus dem Interfacenamen
  const vc = lk.vc;
  if (vc && dev && vc.deviceTypes.includes(dev.device_type?.slug) && objectType === "dcim.interface") {
    const m = new RegExp(vc.interfacePattern, "i").exec(port);
    end.chassis = device;
    end.chassisPort = port;
    if (!m) {
      end.problem = `Interface „${port}“ am Sammelgerät ${device} passt nicht zum Muster ${vc.interfacePattern}`;
      return end;
    }
    const idx = Number(m[vc.memberGroup]);
    const portNo = m[vc.portGroup] ?? null;
    const member = lk.members[idx];
    end.memberIndex = Number.isFinite(idx) ? idx : null;
    end.portNumber = portNo;
    if (!member) {
      end.problem = `„${port}“ verweist auf Switch ${idx} (FPC), aber im Rack ${localDevice.rack?.name ?? "?"} gibt es nur ${lk.members.length} passende Switches`;
      return end;
    }
    device = member.name;
    rack = nonEmpty(member.rack?.name);
    position = typeof member.position === "number" ? member.position : null;
    end.device = device;
    end.rack = rack;
    end.position = position;
    end.rackU = rackU(rack, position);
    end.text = fillText(vc.text, {
      member: String(device),
      port,
      portNumber: portNo ?? "",
      memberIndex: String(idx),
      chassis: String(end.chassis ?? ""),
    });
  }
  return end;
}

/** Kabel dieses Geräts; ein Kabel mit mehreren lokalen Terminierungen ergibt mehrere Einträge (Breakout). */
export function mapCables(b: NetBoxBundle, vc?: VcOptions): CableFacts[] {
  const farById = new Map<number, Json>(b.farDevices.map((d) => [d.id, d]));
  // Das eigene Gerät kann am Kabel ebenfalls nur mit Kurzdaten stehen; Rack/Position aus dem Gerät selbst
  farById.set(b.device.id, b.device);
  const portTypes = new Map<string, string>();
  const addTypes = (list: Json[], objectType: string) => {
    for (const p of list) if (p.type?.value) portTypes.set(`${objectType}:${p.id}`, p.type.value);
  };
  addTypes(b.interfaces, "dcim.interface");
  addTypes(b.powerPorts, "dcim.powerport");
  addTypes(b.consolePorts, "dcim.consoleport");
  addTypes(b.farPorts.interfaces, "dcim.interface");
  addTypes(b.farPorts.powerOutlets, "dcim.poweroutlet");
  addTypes(b.farPorts.powerPorts, "dcim.powerport");
  const lk: Lookup = {
    farById,
    portTypes,
    members: vc
      ? sortMembers(
          b.vcMembers.filter((m) => m.id !== b.device.id),
          vc,
        )
      : [],
    vc,
  };
  const out: CableFacts[] = [];
  for (const c of b.cables) {
    const sides: [Json[], Json[]][] = [
      [c.a_terminations ?? [], c.b_terminations ?? []],
      [c.b_terminations ?? [], c.a_terminations ?? []],
    ];
    for (const [mine, theirs] of sides) {
      for (const t of mine) {
        if (t.object?.device?.id !== b.device.id) continue;
        const farTerms = theirs.filter((x: Json) => !(x.object?.device?.id === b.device.id && x === t));
        const here = mapEnd(t, lk, b.device);
        out.push({
          id: c.id,
          label: nonEmpty(c.label),
          type: nonEmpty(c.type?.value ?? c.type),
          color: nonEmpty(c.color_name ?? c.color),
          lengthM: lengthInM(c),
          category: categoryOf(here.objectType),
          here,
          there: farTerms[0] ? mapEnd(farTerms[0], lk, b.device) : null,
          thereCount: farTerms.length,
        });
      }
      // Kabel mit beiden Enden am selben Gerät würden doppelt erscheinen; die Seitenschleife ergibt je Ende einen Eintrag
    }
  }
  // Ein Kabel, dessen beide Seiten am Gerät enden, erzeugt je Terminierung genau einen Eintrag (keine Dopplung je Port)
  const seen = new Set<string>();
  return out.filter((c) => {
    const key = `${c.id}|${c.here.objectType}|${c.here.port}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
