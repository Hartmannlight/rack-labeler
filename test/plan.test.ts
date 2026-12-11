import { beforeAll, describe, expect, it } from "vitest";
import type { DeviceFacts } from "../src/model.ts";
import { buildPlan, isPrintable } from "../src/plan/index.ts";
import { cfg, exampleConfig, facts } from "./helpers/setup.ts";

const config = exampleConfig();
let r12: DeviceFacts;
let r03: DeviceFacts;
beforeAll(async () => {
  r12 = await facts("srv-r12-07");
  r03 = await facts("srv-r03-02");
});

const kinds = (items: { kind: string }[]) => items.map((i) => i.kind);
const clone = (f: DeviceFacts) => structuredClone(f);

describe("plan – vollständiger Satz", () => {
  it("liefert alle Etiketten in der konfigurierten Reihenfolge", () => {
    const p = buildPlan(r12, config, { today: "2026-12-11" });
    expect(p.problems).toEqual([]);
    expect(isPrintable(p)).toBe(true);
    expect(kinds(p.items)).toEqual([
      "name-front",
      "name-rear",
      "disk-strip",
      "top",
      "cable-flags",
      "cable-flags",
      "cable-flags",
      "cable-flags",
      "cable-flags",
      "cable-flags",
      "qsfp-plugs",
      "iec-plugs",
    ]);
  });

  it("Name vorn/hinten mit Rack und Höheneinheit", () => {
    const p = buildPlan(r12, config);
    expect(p.items[0]).toMatchObject({
      template: "server-name@1",
      target: "flach-50x25",
      policy: "hold",
      copies: 1,
      data: { name: "srv-r12-07", sub: "R12-U23" },
    });
  });

  it("Plattenstreifen: alle zwölf Schächte, leere ohne Seriennummer", () => {
    const strip = buildPlan(r12, config).items.find((i) => i.kind === "disk-strip")!;
    const bays = strip.data.bays as { bay: string; serial: string }[];
    expect(bays).toHaveLength(12);
    expect(bays[3]).toEqual({ bay: "3", serial: "WD-WCC4N1003" });
    expect(bays[11]).toEqual({ bay: "11", serial: "" });
    expect(strip.data.name).toBe("srv-r12-07");
  });

  it("Oberseite mit Snipe-IT-ID und Grunddaten", () => {
    const top = buildPlan(r12, config).items.find((i) => i.kind === "top")!;
    expect(top.data).toEqual({
      tag: "INV-004711",
      name: "srv-r12-07",
      url: "https://snipeit.example.lan/hardware/77",
      model: "PowerEdge R750",
      serial: "7XK2M93",
      rack: "R12-U23",
      purchased: "2024-03-18",
    });
  });

  it("Kabelfähnchen an beiden Enden, je Kabel hintereinander", () => {
    const flags = buildPlan(r12, config).items.filter((i) => i.kind === "cable-flags");
    expect(flags.map((f) => f.data)).toEqual([
      { near: "srv-r12-07 PSU1", far: "PDU-R12-A A7" },
      { near: "PDU-R12-A A7", far: "srv-r12-07 PSU1" },
      { near: "srv-r12-07 PSU2", far: "PDU-R12-B B7" },
      { near: "PDU-R12-B B7", far: "srv-r12-07 PSU2" },
      { near: "srv-r12-07 IPMI", far: "sw-r12-mgmt-01 Gi1/0/17" },
      { near: "sw-r12-mgmt-01 Gi1/0/17", far: "srv-r12-07 IPMI" },
    ]);
  });

  it("QSFP-Stecker: vier Teile auf einem Etikett, erst Server-Enden, dann Switch-Enden", () => {
    const q = buildPlan(r12, config).items.filter((i) => i.kind === "qsfp-plugs");
    expect(q).toHaveLength(1);
    expect(q[0]!.template).toBe("stecker-sammel@1");
    expect(q[0]!.data.flags).toEqual([
      { near: "srv-r12-07 QSFP1", far: "sw-r12-01 Eth1/23" },
      { near: "srv-r12-07 QSFP2", far: "sw-r12-01 Eth1/24" },
      { near: "sw-r12-01 Eth1/23", far: "srv-r12-07 QSFP1" },
      { near: "sw-r12-01 Eth1/24", far: "srv-r12-07 QSFP2" },
    ]);
  });

  it("Kaltgeräte-Stecker beider Netzteile zusammen", () => {
    const iec = buildPlan(r12, config).items.find((i) => i.kind === "iec-plugs")!;
    expect(iec.data.flags).toEqual([
      { near: "PSU1", far: "PDU-R12-A A7" },
      { near: "PSU2", far: "PDU-R12-B B7" },
    ]);
  });

  it("teilt zusammengelegte Teile auf mehrere Etiketten auf, wenn perLabel überschritten wird", () => {
    const c = cfg(
      (r) =>
        (r.deviceTypes["dell-r750"].labels.find((l: { kind: string }) => l.kind === "qsfp-plugs").combine.perLabel = 3),
    );
    const q = buildPlan(r12, c).items.filter((i) => i.kind === "qsfp-plugs");
    expect(q.map((x) => (x.data.flags as unknown[]).length)).toEqual([3, 1]);
    expect(q.map((x) => [x.part, x.partCount])).toEqual([
      [0, 2],
      [1, 2],
    ]);
    expect(q[0]!.title).toBe("srv-r12-07 · QSFP-Stecker (beide Enden) 1/2");
  });

  it("ohne perLabel kommen alle Teile auf ein Etikett", () => {
    const c = cfg(
      (r) =>
        delete r.deviceTypes["dell-r750"].labels.find((l: { kind: string }) => l.kind === "qsfp-plugs").combine
          .perLabel,
    );
    expect(buildPlan(r12, c).items.filter((i) => i.kind === "qsfp-plugs")).toHaveLength(1);
  });

  it("endOrder byCable reiht je Kabel beide Enden", () => {
    const c = cfg(
      (r) =>
        (r.deviceTypes["dell-r750"].labels.find((l: { kind: string }) => l.kind === "qsfp-plugs").forEach.endOrder =
          "byCable"),
    );
    const flags = buildPlan(r12, c).items.find((i) => i.kind === "qsfp-plugs")!.data.flags as { near: string }[];
    expect(flags.map((f) => f.near)).toEqual([
      "srv-r12-07 QSFP1",
      "sw-r12-01 Eth1/23",
      "srv-r12-07 QSFP2",
      "sw-r12-01 Eth1/24",
    ]);
  });

  it("eine Seite der Fahne: ends=there beschriftet nur die Gegenstellen", () => {
    const c = cfg(
      (r) =>
        (r.deviceTypes["dell-r750"].labels.find((l: { kind: string }) => l.kind === "cable-flags").forEach.ends =
          "there"),
    );
    const flags = buildPlan(r12, c).items.filter((i) => i.kind === "cable-flags");
    expect(flags.map((f) => f.data.near)).toEqual(["PDU-R12-A A7", "PDU-R12-B B7", "sw-r12-mgmt-01 Gi1/0/17"]);
  });
});

describe("plan – Auswahl", () => {
  it("nur Gruppe cables", () => {
    const p = buildPlan(r12, config, { only: ["cables"] });
    expect([...new Set(kinds(p.items))]).toEqual(["cable-flags", "qsfp-plugs", "iec-plugs"]);
    expect(p.selected).toEqual(["cable-flags", "qsfp-plugs", "iec-plugs"]);
  });

  it("nur Platten", () => {
    expect(kinds(buildPlan(r12, config, { only: ["disks"] }).items)).toEqual(["disk-strip"]);
  });

  it("einzelne Art per kind, mehrere kombiniert, exclude", () => {
    expect(kinds(buildPlan(r12, config, { only: ["top", "name-front"] }).items)).toEqual(["name-front", "top"]);
    const p = buildPlan(r12, config, { only: ["cables"], exclude: ["plugs"] });
    expect([...new Set(kinds(p.items))]).toEqual(["cable-flags"]);
  });

  it("unbekannte Art ist ein Problem (kein stilles Weglassen)", () => {
    const p = buildPlan(r12, config, { only: ["gibtsnicht"] });
    expect(p.problems).toHaveLength(1);
    expect(p.problems[0]).toMatchObject({ code: "unknown_kind", kind: "gibtsnicht" });
    expect(p.problems[0]!.message).toMatch(/name-front/);
    expect(isPrintable(p)).toBe(false);
  });

  it("fehlende Daten in einer nicht gewählten Art stören die Auswahl nicht", () => {
    const p = buildPlan(r03, config, { only: ["names", "top"] });
    expect(p.problems).toEqual([]);
    expect(kinds(p.items)).toEqual(["name-front", "name-rear", "top"]);
  });
});

describe("plan – fehlende Daten, klar gemeldet", () => {
  it("PSU2 ohne Kabel in NetBox: Problem je Art, keine halben Kabel-Etiketten", () => {
    const p = buildPlan(r03, config);
    expect(isPrintable(p)).toBe(false);
    const flag = p.problems.find((x) => x.kind === "cable-flags")!;
    expect(flag).toMatchObject({
      device: "srv-r03-02",
      code: "missing_cable",
      message: "PSU2 hat kein Kabel in NetBox",
    });
    expect(p.items.some((i) => i.kind === "cable-flags")).toBe(false);
  });

  it("Port existiert gar nicht in NetBox", () => {
    const f = clone(r12);
    f.ports = f.ports.filter((x) => x.name !== "PSU2");
    f.cables = f.cables.filter((x) => x.here.port !== "PSU2");
    const p = buildPlan(f, config, { only: ["iec-plugs"] });
    expect(p.problems[0]).toMatchObject({ code: "missing_port", kind: "iec-plugs" });
    expect(p.problems[0]!.message).toMatch(/Port „PSU2“ gibt es am Gerät srv-r12-07 in NetBox nicht/);
  });

  it("Gegenstelle fehlt (Kabel nur an einem Ende)", () => {
    const f = clone(r12);
    f.cables.find((c) => c.here.port === "IPMI")!.there = null;
    const p = buildPlan(f, config, { only: ["cable-flags"] });
    expect(p.problems.map((x) => x.message).join("\n")).toMatch(
      /IPMI.*„cable\.near\.text“ fehlen|IPMI.*„cable\.far\.text“ fehlen/,
    );
    expect(p.items).toHaveLength(0);
  });

  it("kein Snipe-IT-Asset: Oberseite meldet den Grund", () => {
    const f = clone(r12);
    f.asset = null;
    f.assetProblem = "Asset-Tag INV-004711: nicht in Snipe-IT";
    f.disksProblem = "Snipe-IT-Asset fehlt";
    const p = buildPlan(f, config, { only: ["top", "disks"] });
    expect(p.problems.find((x) => x.kind === "top")!.message).toMatch(
      /kein Snipe-IT-Asset \(Asset-Tag INV-004711: nicht in Snipe-IT\)/,
    );
    // Plattenstreifen liest `bays` nur in data: darf nicht still mit leeren Seriennummern drucken
    expect(p.problems.find((x) => x.kind === "disk-strip")).toMatchObject({ code: "source_error" });
    expect(p.items).toHaveLength(0);
  });

  it("Platten nicht lesbar blockiert auch forEach über Platten", () => {
    const f = clone(r12);
    f.disksProblem = "Schacht 3 ist mehrfach belegt";
    const c = cfg((r) => {
      r.deviceTypes["dell-r750"].labels.push({
        kind: "bay-each",
        template: "server-name@1",
        target: "flach-50x25",
        forEach: { source: "bays" },
        data: { name: "{{device.name}}", sub: "Schacht {{disk.bay}}" },
      });
    });
    const p = buildPlan(f, c, { only: ["bay-each"] });
    expect(p.problems[0]).toMatchObject({ code: "source_error", kind: "bay-each" });
  });

  it("Platte in einem Schacht, den es nicht gibt", () => {
    const f = clone(r12);
    f.disks.push({ bay: "14", serial: "ZZ", model: null, sizeGb: null, assetTag: null });
    const c = cfg((r) => {
      r.deviceTypes["dell-r750"].labels.push({
        kind: "bay-each",
        template: "server-name@1",
        target: "flach-50x25",
        forEach: { source: "bays" },
        data: { name: "{{device.name}}", sub: "Schacht {{disk.bay}}" },
      });
    });
    const p = buildPlan(f, c, { only: ["bay-each"] });
    expect(p.problems[0]!.message).toMatch(/Schacht 14.*nicht gibt/);
  });

  it("keine Platte bekannt: Warnung, aber druckbar", () => {
    const f = clone(r12);
    f.disks = [];
    const p = buildPlan(f, config, { only: ["disks"] });
    expect(p.problems).toEqual([]);
    expect(p.warnings[0]).toMatch(/keine einzige Platte/);
  });

  it("optionale Art wird übersprungen statt den Satz zu verhindern", () => {
    const f = clone(r03);
    f.asset = null;
    f.assetProblem = "weg";
    f.disksProblem = "weg";
    const c = cfg((r) => {
      for (const l of r.deviceTypes["supermicro-1u"].labels)
        if (["top", "disk-strip", "cable-flags"].includes(l.kind)) l.optional = true;
    });
    const p = buildPlan(f, c);
    expect(p.problems).toEqual([]);
    expect(p.skipped.map((s) => s.kind)).toEqual(["disk-strip", "top", "cable-flags"]);
    expect(kinds(p.items)).toEqual(["name-front", "name-rear"]);
  });

  it("`when` überspringt eine Art ohne Fehler", () => {
    const f = clone(r12);
    f.asset = { ...f.asset!, tag: null };
    const c = cfg(
      (r) => (r.deviceTypes["dell-r750"].labels.find((l: { kind: string }) => l.kind === "top").when = "{{asset.tag}}"),
    );
    const p = buildPlan(f, c, { only: ["top"] });
    expect(p.problems).toEqual([]);
    expect(p.skipped[0]!.reason).toMatch(/Bedingung/);
  });

  it("Gerätetyp ohne Konfiguration", () => {
    const f = clone(r12);
    f.device.typeSlug = "hp-dl380";
    const p = buildPlan(f, config);
    expect(p.problems[0]).toMatchObject({ code: "no_config" });
    expect(p.problems[0]!.message).toMatch(/hp-dl380/);
  });

  it("zu wenige Kabel bei portMatch", () => {
    const c = cfg((r) => {
      r.deviceTypes["dell-r750"].labels.push({
        kind: "mgmt",
        template: "kabelfahne@1",
        target: "fahne-12mm",
        forEach: { source: "cables", portMatch: "^MGMT", min: 1 },
        data: { near: "{{cable.near.text}}", far: "{{cable.far.text}}" },
      });
    });
    const p = buildPlan(r12, c, { only: ["mgmt"] });
    expect(p.problems[0]).toMatchObject({ code: "too_few_items", kind: "mgmt" });
  });

  it("alle Fehler eines Servers werden zusammen gemeldet, nicht nur der erste", () => {
    const f = clone(r03);
    f.asset = null;
    f.assetProblem = "weg";
    f.disksProblem = "weg";
    const p = buildPlan(f, config);
    expect(new Set(p.problems.map((x) => x.kind))).toEqual(new Set(["disk-strip", "top", "cable-flags"]));
  });
});
