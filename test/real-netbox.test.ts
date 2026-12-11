// Tests mit Antworten einer echten NetBox 4.7 (Docker, aufgezeichnet) – inkl. Virtual-Chassis-Eigenheit und Steckertypen.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ConfigError, deviceTypeFor, parseConfig, resolvedTypes } from "../src/config.ts";
import { mapCables } from "../src/netbox/mapping.ts";
import { connectorOf } from "../src/netbox/connector.ts";
import { buildPlan } from "../src/plan/index.ts";
import { realConfig, realFacts, realSources } from "./helpers/replay.ts";

describe("Steckerfamilie aus dem NetBox-Typ", () => {
  it.each([
    ["1000base-t", "rj45", "rj45"],
    ["10gbase-t", "rj45", "rj45"],
    ["1000base-x-sfp", "sfp", "sfp"],
    ["10gbase-x-sfpp", "sfp+", "sfp"],
    ["25gbase-x-sfp28", "sfp28", "sfp"],
    ["40gbase-x-qsfpp", "qsfp+", "qsfp"],
    ["100gbase-x-qsfp28", "qsfp28", "qsfp"],
    ["400gbase-x-qsfpdd", "qsfp-dd", "qsfp"],
    ["virtual", "other", "other"],
  ])("%s → %s / %s", (type, connector, form) => {
    expect(connectorOf(type)).toEqual({ connector, form });
  });
  it("Power-Ports und -Outlets", () => {
    expect(connectorOf("iec-60320-c14", "dcim.powerport")).toEqual({ connector: "c14", form: "power" });
    expect(connectorOf("iec-60320-c13", "dcim.poweroutlet")).toEqual({ connector: "c13", form: "power" });
  });
  it("unbekannt/leer wird other", () => {
    expect(connectorOf(null).form).toBe("other");
    expect(connectorOf(undefined).connector).toBe("other");
  });
});

describe("Virtual-Chassis-Eigenheit gegen echte NetBox-Daten", () => {
  it("löst xe-1/0/8 auf den unteren, et-0/0/48 auf den oberen Switch auf", async () => {
    const f = await realFacts("srv-r12-07");
    const byPort = (p: string) => f.cables.find((c) => c.here.port === p)!;

    const sfp = byPort("SFP1").there!;
    expect(sfp).toMatchObject({
      device: "sw-r12-bottom",
      port: "xe-1/0/8",
      portNumber: "8",
      chassis: "vc-r12",
      memberIndex: 1,
      rack: "R12",
      rackU: "R12-U39",
      text: "sw-r12-bottom Port 8",
      connector: "sfp+",
    });

    const q1 = byPort("QSFP1").there!;
    expect(q1).toMatchObject({ device: "sw-r12-bottom", portNumber: "48", memberIndex: 1, form: "qsfp" });
    const q2 = byPort("QSFP2").there!;
    expect(q2).toMatchObject({ device: "sw-r12-top", portNumber: "48", memberIndex: 0, rackU: "R12-U41" });
  });

  it("kennt Steckertyp und Portnummer am Server-Ende", async () => {
    const f = await realFacts("srv-r12-07");
    const here = (p: string) => f.cables.find((c) => c.here.port === p)!.here;
    expect(here("QSFP1")).toMatchObject({
      portType: "100gbase-x-qsfp28",
      connector: "qsfp28",
      form: "qsfp",
      portNumber: "1",
    });
    expect(here("SFP1")).toMatchObject({ connector: "sfp28", form: "sfp" });
    expect(here("eth0")).toMatchObject({ connector: "rj45", form: "rj45" });
    expect(here("PSU1")).toMatchObject({ connector: "c14", form: "power" });
    const psu = f.cables.find((c) => c.here.port === "PSU1")!;
    expect(psu.there).toMatchObject({ device: "pdu-r12-a", port: "C1", connector: "c13" });
    expect(psu.category).toBe("power");
  });

  it("ohne virtualChassis-Konfiguration bleibt das Sammelgerät stehen (ohne Rack)", async () => {
    const config = realConfig((raw) => delete raw.netbox.virtualChassis);
    const f = await realFacts("srv-r12-07", config);
    const sfp = f.cables.find((c) => c.here.port === "SFP1")!.there!;
    expect(sfp).toMatchObject({ device: "vc-r12", port: "xe-1/0/8", rack: null, chassis: null });
  });

  it("kehrt die Reihenfolge mit order: bottom-first um", async () => {
    const config = realConfig((raw) => (raw.netbox.virtualChassis.order = "bottom-first"));
    const f = await realFacts("srv-r12-07", config);
    const sfp = f.cables.find((c) => c.here.port === "SFP1")!.there!;
    expect(sfp.device).toBe("sw-r12-top"); // FPC 1 ist jetzt der zweite von unten = oberer
  });

  it("meldet ein Mitglied, das es im Rack nicht gibt, statt zu raten", async () => {
    const config = realConfig();
    const src = realSources(config);
    const bundle = await src.netbox.loadDevice("srv-r12-07", {
      virtualChassisTypes: ["virtual-chassi"],
      memberDeviceTypes: ["juniper-ex4650"],
    });
    bundle.vcMembers = bundle.vcMembers.slice(0, 1); // nur ein Switch bekannt
    const cables = mapCables(bundle, config.netbox.virtualChassis);
    const sfp = cables.find((c) => c.here.port === "SFP1")!.there!;
    expect(sfp.problem).toMatch(/Switch 1 \(FPC\)/);
    expect(sfp.device).toBe("vc-r12"); // bleibt unaufgelöst
  });

  it("unpassender Interfacename wird gemeldet", async () => {
    const config = realConfig((raw) => (raw.netbox.virtualChassis.interfacePattern = "^zz-(\\d+)/(\\d+)/(\\d+)$"));
    const f = await realFacts("srv-r12-07", config);
    const plan = buildPlan(f, config);
    expect(plan.problems.some((p) => p.message.includes("passt nicht zum Muster"))).toBe(true);
    expect(plan.problems.length).toBeGreaterThan(0);
  });
});

describe("Vorlage nach Steckertyp (variants)", () => {
  it("wählt QSFP → Sammelstreifen, SFP → flach, RJ45 → Fähnchen", async () => {
    const config = realConfig();
    const plan = buildPlan(await realFacts("srv-r12-07"), config, { only: ["network-plugs"] });
    expect(plan.problems).toEqual([]);
    const by = (t: string) => plan.items.filter((i) => i.template === t);
    expect(by("stecker-sammel@1")).toHaveLength(1);
    expect(by("stecker-flach@1")).toHaveLength(2); // SFP1 an beiden Enden
    expect(by("kabelfahne@1")).toHaveLength(2); // eth0 an beiden Enden
    const flags = (by("stecker-sammel@1")[0]!.data as { flags: { near: string; far: string }[] }).flags;
    expect(flags).toEqual([
      { near: "srv-r12-07 QSFP1", far: "sw-r12-bottom Port 48" },
      { near: "srv-r12-07 QSFP2", far: "sw-r12-top Port 48" },
      { near: "sw-r12-bottom Port 48", far: "srv-r12-07 QSFP1" },
      { near: "sw-r12-top Port 48", far: "srv-r12-07 QSFP2" },
    ]);
    expect(by("stecker-flach@1")[0]!.target).toBe("stecker-flach");
  });

  it("Steckertyp ohne Variante und ohne Rückfall ergibt einen klaren Fehler", async () => {
    const config = realConfig((raw) => {
      const l = raw.deviceTypes["dell-r750"].labels.find((x: { kind: string }) => x.kind === "network-plugs");
      l.variants = l.variants.filter((v: { name: string }) => v.name !== "RJ45");
    });
    const plan = buildPlan(await realFacts("srv-r12-07", config), config, { only: ["network-plugs"] });
    expect(plan.items).toEqual([]);
    expect(plan.problems.some((p) => p.code === "no_variant" && p.message.includes("rj45"))).toBe(true);
  });

  it("variants ohne Kabel-forEach oder ohne Vorlage werden abgelehnt", () => {
    expect(() =>
      realConfig((raw) => {
        const l = raw.deviceTypes["dell-r750"].labels.find((x: { kind: string }) => x.kind === "top");
        l.variants = [{ match: { form: "qsfp" }, template: "x@1", target: "t" }];
      }),
    ).toThrow();
    expect(() =>
      realConfig((raw) => {
        const l = raw.deviceTypes["dell-r750"].labels.find((x: { kind: string }) => x.kind === "name-front");
        delete l.template;
      }),
    ).toThrow();
  });
});

describe("Gerätetyp: match und extends", () => {
  it("ordnet dell-r760 über das Muster dell-r7* der R750-Beschreibung zu", () => {
    const config = realConfig();
    expect(deviceTypeFor(config, "dell-r760")?.labels.map((l) => l.kind)).toContain("network-plugs");
    expect(deviceTypeFor(config, "unbekannt")).toBeUndefined();
  });

  it("extends erbt Arten und ersetzt gleichnamige", () => {
    const sm = resolvedTypes(realConfig())["supermicro-1u"]!;
    expect(sm.labels.map((l) => l.kind)).toEqual([
      "name-front",
      "name-rear",
      "disk-strip",
      "top",
      "network-plugs",
      "iec-plugs",
      "cable-flags",
    ]);
    expect(sm.bays?.count).toBe(4);
    const flags = sm.labels.find((l) => l.kind === "cable-flags")!;
    expect(flags.forEach).toMatchObject({ ports: ["PSU1", "PSU2", "IPMI"] });
  });

  it("extends-Schleife wird erkannt", () => {
    expect(() =>
      realConfig((raw) => {
        raw.deviceTypes["dell-r750"].extends = "supermicro-1u";
      }),
    ).toThrow(ConfigError);
  });
});

describe("kompletter Satz für beide Server", () => {
  it("srv-r12-07 ist druckbar (16 Etiketten), srv-r12-09 wird als unvollständig gemeldet", async () => {
    const config = realConfig();
    const ok = buildPlan(await realFacts("srv-r12-07"), config);
    expect(ok.problems).toEqual([]);
    expect(ok.items).toHaveLength(16);
    const bad = buildPlan(await realFacts("srv-r12-09"), config);
    expect(bad.problems.map((p) => p.message)).toEqual(expect.arrayContaining(["PSU2 hat kein Kabel in NetBox"]));
  });
});

describe("Ein Drucker, eine Rolle: alles auf 70 × 50 mm", () => {
  const config70 = () =>
    parseConfig(
      readFileSync(fileURLToPath(new URL("./fixtures/real-netbox-70x50.config.yaml", import.meta.url)), "utf8"),
      "70x50",
    );

  it("nutzt nur ein Ziel und nur feste 70×50-Vorlagen", async () => {
    const config = config70();
    const plan = buildPlan(await realFacts("srv-r12-07", config), config);
    expect(plan.problems).toEqual([]);
    expect(new Set(plan.items.map((i) => i.target))).toEqual(new Set(["etikett-70x50"]));
    const templates = new Set(plan.items.map((i) => i.template));
    expect(templates).toEqual(new Set(["sammel-70x50@1", "platten-70x50@1", "oberseite-70x50@1"]));
    for (const t of templates) {
      const file = JSON.parse(readFileSync(`templates/${t.split("@")[0]}.tagwerk.json`, "utf8"));
      expect(file.document.size).toEqual({ mode: "fixed", widthMm: 70, heightMm: 50 });
    }
  });

  it("sammelt die kleinen Teile: 9 statt 16 Etiketten, nie mehr Teile als Zeilen", async () => {
    const config = config70();
    const plan = buildPlan(await realFacts("srv-r12-07", config), config);
    expect(plan.items.map((i) => i.kind)).toEqual([
      "names",
      "disk-strip",
      "disk-strip",
      "top",
      "cable-flags",
      "cable-flags",
      "network-plugs",
      "network-plugs",
      "iec-plugs",
    ]);
    for (const i of plan.items) {
      const parts = (i.data.parts ?? i.data.bays) as unknown[] | undefined;
      if (parts) expect(parts.length).toBeLessThanOrEqual(12);
    }
    const bays = plan.items.filter((i) => i.kind === "disk-strip").map((i) => (i.data.bays as unknown[]).length);
    expect(bays).toEqual([6, 6]);
  });

  it("Servername steht vorn und hinten auf einem Etikett mit zwei Zeilen", async () => {
    const config = config70();
    const plan = buildPlan(await realFacts("srv-r12-07", config), config, { only: ["names"] });
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]!.data.parts).toEqual([
      { near: "srv-r12-07", far: "R12-U20 · vorne" },
      { near: "srv-r12-07", far: "R12-U20 · hinten" },
    ]);
  });

  it("das mitgelieferte Beispiel (examples/) ist gültig und nutzt nur ein Ziel", () => {
    const text = readFileSync(
      fileURLToPath(new URL("../examples/rack-labeler.config.example.yaml", import.meta.url)),
      "utf8",
    );
    const config = parseConfig(text, "Beispiel");
    const targets = new Set(Object.values(resolvedTypes(config)).flatMap((t) => t.labels.map((l) => l.target)));
    expect(targets).toEqual(new Set(["etikett-70x50"]));
  });
});
