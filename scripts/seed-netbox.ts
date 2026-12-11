// Legt in der LOKALEN Entwicklungs-NetBox (dev/netbox, 127.0.0.1:18200) Testdaten an, die deine Eigenheit nachbilden:
//  - zwei echte Switches im Rack mit 0 Interfaces,
//  - ein Gerät vom Typ "virtual-chassi" (nicht im Rack), das die Interfaces beider Switches trägt (xe-<fpc>/0/<port>),
//  - Server, deren Kabel auf dem Sammelgerät enden.
// Schreibt nur gegen NETBOX_DEV_URL (muss localhost sein). Idempotent: vorhandene Objekte werden wiederverwendet.
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const base = env.NETBOX_DEV_URL;
const token = env.NETBOX_TOKEN;
if (!base || !token) throw new Error("NETBOX_DEV_URL/NETBOX_TOKEN fehlen in .env – erst `pnpm dev:netbox up`");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base))
  throw new Error("Seed läuft nur gegen eine lokale NetBox");

type J = any;
async function call(method: string, path: string, body?: unknown): Promise<J> {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

/** Holt ein Objekt über einen Filter oder legt es an. */
async function ensure(path: string, filter: Record<string, string>, create: Record<string, unknown>): Promise<J> {
  const q = new URLSearchParams(filter).toString();
  const found = await call("GET", `${path}?${q}`);
  if (found.count > 0) return found.results[0];
  return call("POST", path, create);
}

const site = await ensure("/dcim/sites/", { slug: "test" }, { name: "Testlabor", slug: "test" });
const mfr = async (name: string) =>
  ensure("/dcim/manufacturers/", { slug: name.toLowerCase() }, { name, slug: name.toLowerCase() });
const dell = await mfr("Dell");
const supermicro = await mfr("Supermicro");
const juniper = await mfr("Juniper");
const apc = await mfr("APC");
const role = async (name: string) =>
  ensure("/dcim/device-roles/", { slug: name }, { name, slug: name, color: "9e9e9e" });
const [rServer, rSwitch, rVc, rPdu] = await Promise.all([
  role("server"),
  role("switch"),
  role("virtual-chassis"),
  role("pdu"),
]);
const dtype = async (manufacturer: J, model: string, slug: string, u = 1) =>
  ensure("/dcim/device-types/", { slug }, { manufacturer: manufacturer.id, model, slug, u_height: u });
const tR750 = await dtype(dell, "PowerEdge R750", "dell-r750", 2);
const tSm = await dtype(supermicro, "SYS-1029U", "supermicro-1u");
const tSw = await dtype(juniper, "EX4650-48Y", "juniper-ex4650");
const tVc = await dtype(juniper, "Virtual Chassi", "virtual-chassi");
const tPdu = await dtype(apc, "AP8853", "apc-ap8853");

const rack = await ensure("/dcim/racks/", { name: "R12" }, { name: "R12", site: site.id, u_height: 42 });

async function device(name: string, type: J, r: J, opts: { rack?: boolean; position?: number } = {}): Promise<J> {
  const body: Record<string, unknown> = { name, device_type: type.id, role: r.id, site: site.id, status: "active" };
  if (opts.rack !== false && opts.position !== undefined)
    Object.assign(body, { rack: rack.id, position: opts.position, face: "front" });
  else if (opts.rack !== false) Object.assign(body, { rack: rack.id });
  return ensure("/dcim/devices/", { name }, body);
}

async function ensureComponent(path: string, dev: J, name: string, extra: Record<string, unknown>): Promise<J> {
  return ensure(path, { device_id: String(dev.id), name }, { device: dev.id, name, ...extra });
}

// Echte Switches im Rack – absichtlich OHNE Interfaces
const swTop = await device("sw-r12-top", tSw, rSwitch, { position: 41 });
const swBottom = await device("sw-r12-bottom", tSw, rSwitch, { position: 39 });
// Sammelgerät: nicht im Rack, trägt die Interfaces beider Switches
const vc = await device("vc-r12", tVc, rVc, { rack: false });
for (const fpc of [0, 1]) {
  for (let p = 0; p < 16; p++)
    await ensureComponent("/dcim/interfaces/", vc, `xe-${fpc}/0/${p}`, { type: "10gbase-x-sfpp" });
  for (const p of [48, 49])
    await ensureComponent("/dcim/interfaces/", vc, `et-${fpc}/0/${p}`, { type: "100gbase-x-qsfp28" });
  for (const p of [60, 61]) await ensureComponent("/dcim/interfaces/", vc, `ge-${fpc}/0/${p}`, { type: "1000base-t" });
}

// PDUs
const pdus: J[] = [];
for (const [i, pos] of [
  ["a", 1],
  ["b", 3],
] as const) {
  const pdu = await device(`pdu-r12-${i}`, tPdu, rPdu, { position: pos });
  for (let o = 1; o <= 8; o++) await ensureComponent("/dcim/power-outlets/", pdu, `C${o}`, { type: "iec-60320-c13" });
  pdus.push(pdu);
}

const iface = async (dev: J, name: string) =>
  (await call("GET", `/dcim/interfaces/?device_id=${dev.id}&name=${encodeURIComponent(name)}`)).results[0];
const outlet = async (dev: J, name: string) =>
  (await call("GET", `/dcim/power-outlets/?device_id=${dev.id}&name=${name}`)).results[0];
const port = async (dev: J, name: string) =>
  (await call("GET", `/dcim/power-ports/?device_id=${dev.id}&name=${name}`)).results[0];

async function cable(
  a: { type: string; obj: J },
  b: { type: string; obj: J },
  type: string,
  label = "",
): Promise<void> {
  if (a.obj.cable) return; // schon verkabelt
  await call("POST", "/dcim/cables/", {
    type,
    label,
    a_terminations: [{ object_type: a.type, object_id: a.obj.id }],
    b_terminations: [{ object_type: b.type, object_id: b.obj.id }],
  });
}
const I = (obj: J) => ({ type: "dcim.interface", obj });

// Server 1: Dell R750 – QSFP28 ×2, SFP28, RJ45, iDRAC, 2 Netzteile
const s1 = await device("srv-r12-07", tR750, rServer, { position: 20 });
for (const [n, t, mgmt] of [
  ["QSFP1", "100gbase-x-qsfp28", false],
  ["QSFP2", "100gbase-x-qsfp28", false],
  ["SFP1", "25gbase-x-sfp28", false],
  ["eth0", "1000base-t", false],
  ["iDRAC", "1000base-t", true],
] as const)
  await ensureComponent("/dcim/interfaces/", s1, n, { type: t, mgmt_only: mgmt });
for (const n of ["PSU1", "PSU2"]) await ensureComponent("/dcim/power-ports/", s1, n, { type: "iec-60320-c14" });

await cable(I(await iface(s1, "QSFP1")), I(await iface(vc, "et-1/0/48")), "dac-passive"); // unterer Switch
await cable(I(await iface(s1, "QSFP2")), I(await iface(vc, "et-0/0/48")), "dac-passive"); // oberer Switch
await cable(I(await iface(s1, "SFP1")), I(await iface(vc, "xe-1/0/8")), "smf-os2");
await cable(I(await iface(s1, "eth0")), I(await iface(vc, "ge-0/0/60")), "cat6");
await cable(I(await iface(s1, "iDRAC")), I(await iface(vc, "ge-1/0/61")), "cat6");
await cable(
  { type: "dcim.powerport", obj: await port(s1, "PSU1") },
  { type: "dcim.poweroutlet", obj: await outlet(pdus[0]!, "C1") },
  "power",
);
await cable(
  { type: "dcim.powerport", obj: await port(s1, "PSU2") },
  { type: "dcim.poweroutlet", obj: await outlet(pdus[1]!, "C1") },
  "power",
);

// Server 2: Supermicro – nur ein Netzteil und ein QSFP28 verkabelt (unvollständig)
const s2 = await device("srv-r12-09", tSm, rServer, { position: 24 });
for (const [n, t, mgmt] of [
  ["QSFP1", "100gbase-x-qsfp28", false],
  ["QSFP2", "100gbase-x-qsfp28", false],
  ["IPMI", "1000base-t", true],
] as const)
  await ensureComponent("/dcim/interfaces/", s2, n, { type: t, mgmt_only: mgmt });
for (const n of ["PSU1", "PSU2"]) await ensureComponent("/dcim/power-ports/", s2, n, { type: "iec-60320-c14" });
await cable(I(await iface(s2, "QSFP1")), I(await iface(vc, "et-0/0/49")), "dac-passive");
await cable(I(await iface(s2, "IPMI")), I(await iface(vc, "xe-0/0/9")), "cat6");
await cable(
  { type: "dcim.powerport", obj: await port(s2, "PSU1") },
  { type: "dcim.poweroutlet", obj: await outlet(pdus[0]!, "C2") },
  "power",
);

// Kennungen wie in den Snipe-IT-Mock-Daten, damit der Mock die Server findet
await call("PATCH", `/dcim/devices/${s1.id}/`, { asset_tag: "INV-004711" });
await call("PATCH", `/dcim/devices/${s2.id}/`, { serial: "SM123456" });

console.log(
  `Testdaten angelegt: Switches ${swTop.name}/${swBottom.name}, Sammelgerät ${vc.name}, Server ${s1.name}, ${s2.name}.`,
);
