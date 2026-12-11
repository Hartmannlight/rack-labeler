import { describe, expect, it, vi } from "vitest";
import { SourceError } from "../src/http.ts";
import { NetBoxClient } from "../src/netbox/client.ts";
import { SnipeItClient } from "../src/snipeit/client.ts";
import { cfg, facts, sources } from "./helpers/setup.ts";
import { mockFetch } from "./helpers/mock-sources.ts";

describe("NetBox → Fakten", () => {
  it("liest Gerät, Rack und Höheneinheit", async () => {
    const f = await facts("srv-r12-07");
    expect(f.device).toMatchObject({
      name: "srv-r12-07",
      typeSlug: "dell-r750",
      rack: "R12",
      position: 23,
      rackU: "R12-U23",
      assetTag: "INV-004711",
      serial: "7XK2M93",
      face: "front",
    });
    expect(f.device.url).toBe("https://netbox.example.lan/dcim/devices/3/");
  });

  it("folgt der Paginierung und liefert alle fünf Kabel", async () => {
    const f = await facts("srv-r12-07");
    expect(f.cables.map((c) => c.here.port)).toEqual(["IPMI", "QSFP1", "QSFP2", "PSU1", "PSU2"]);
  });

  it("bildet beide Kabelenden ab, unabhängig von A-/B-Seite", async () => {
    const f = await facts("srv-r12-07");
    const by = (p: string) => f.cables.find((c) => c.here.port === p)!;
    expect(by("QSFP1").there).toMatchObject({ text: "sw-r12-01 Eth1/23", rackU: "R12-U41", device: "sw-r12-01" });
    // Kabel 103 hat die Gegenstelle auf der A-Seite
    expect(by("QSFP2")).toMatchObject({ id: 103, category: "network", lengthM: 1 });
    expect(by("QSFP2").there!.text).toBe("sw-r12-01 Eth1/24");
    expect(by("IPMI").there!.text).toBe("sw-r12-mgmt-01 Gi1/0/17");
    expect(by("IPMI").color).toBe("ffeb3b");
  });

  it("erkennt Stromkabel und PDUs ohne Höheneinheit", async () => {
    const f = await facts("srv-r12-07");
    const psu1 = f.cables.find((c) => c.here.port === "PSU1")!;
    expect(psu1).toMatchObject({ category: "power", label: "K-104", lengthM: 1.5 });
    expect(psu1.there).toMatchObject({ text: "PDU-R12-A A7", rack: "R12", position: null, rackU: "R12" });
  });

  it("kennt Ports ohne Kabel", async () => {
    const f = await facts("srv-r03-02");
    expect(f.ports.find((p) => p.name === "PSU2")).toMatchObject({ cableId: null, objectType: "dcim.powerport" });
    expect(f.cables.map((c) => c.here.port)).toEqual(["IPMI", "QSFP1", "PSU1"]);
  });

  it("meldet unbekannte Geräte und verweigerten Zugriff verständlich", async () => {
    const nb = new NetBoxClient({ baseUrl: "https://netbox.example.lan", token: "nb-test-token", fetch: mockFetch });
    await expect(nb.loadDevice("gibt-es-nicht")).rejects.toThrow(/Gerät „gibt-es-nicht“ nicht gefunden/);
    const bad = new NetBoxClient({ baseUrl: "https://netbox.example.lan", token: "falsch", fetch: mockFetch });
    await expect(bad.loadDevice("srv-r12-07")).rejects.toThrow(/Zugriff verweigert/);
    await expect(bad.loadDevice("srv-r12-07")).rejects.toBeInstanceOf(SourceError);
  });

  it("greift ausschließlich lesend zu (nur GET)", async () => {
    const spy = vi.fn(mockFetch);
    const s = sources();
    s.netbox = new NetBoxClient({ baseUrl: "https://netbox.example.lan", token: "nb-test-token", fetch: spy });
    s.snipe = new SnipeItClient({ baseUrl: "https://snipeit.example.lan", token: "snipe-test-token", fetch: spy });
    const { collectDevice } = await import("../src/collect.ts");
    await collectDevice(s, "srv-r12-07");
    expect(spy).toHaveBeenCalled();
    for (const call of spy.mock.calls) expect(call[1]?.method ?? "GET").toBe("GET");
  });

  it("sucht Geräte, optional nur konfigurierte Typen", async () => {
    const nb = sources().netbox;
    expect((await nb.searchDevices("srv")).map((d) => d.name)).toEqual(["srv-r12-07", "srv-r03-02"]);
    expect((await nb.searchDevices("srv", { typeSlugs: ["dell-r750"] })).map((d) => d.name)).toEqual(["srv-r12-07"]);
  });
});

describe("Snipe-IT → Fakten", () => {
  it("findet das Asset per Asset-Tag und dekodiert Texte", async () => {
    const f = await facts("srv-r12-07");
    expect(f.assetProblem).toBeNull();
    expect(f.asset).toMatchObject({
      id: 77,
      tag: "INV-004711",
      model: "PowerEdge R750",
      supplier: "Müller & Söhne",
      notes: "Datenbank & Backup",
      purchaseDate: "2024-03-18",
      status: "Im Einsatz",
    });
    expect(f.asset!.url).toBe("https://snipeit.example.lan/hardware/77");
    expect(f.asset!.fields["Betriebssystem"]).toBe("Debian 12");
  });

  it("liest Platten je Schacht aus zugewiesenen Assets und ignoriert andere Kategorien", async () => {
    const f = await facts("srv-r12-07");
    expect(f.disksProblem).toBeNull();
    expect(f.disks).toHaveLength(10);
    expect(f.disks.find((d) => d.bay === "3")).toMatchObject({ serial: "WD-WCC4N1003", model: "WD Ultrastar 8TB" });
    expect(f.disks.some((d) => d.serial === "NT-1")).toBe(false);
  });

  it("fällt ohne Asset-Tag auf die Seriennummer zurück", async () => {
    const f = await facts("srv-r03-02");
    expect(f.asset).toMatchObject({ id: 78, tag: "INV-004800" });
    expect(f.disks).toEqual([]);
  });

  it("meldet, warum kein Asset gefunden wurde", async () => {
    const f = await facts(
      "srv-r03-02",
      cfg((r) => (r.snipeit.lookup = ["assetTag"])),
    );
    expect(f.asset).toBeNull();
    expect(f.assetProblem).toMatch(/Asset-Tag: in NetBox nicht gepflegt/);
    expect(f.disksProblem).toMatch(/Snipe-IT-Asset fehlt/);
  });

  it("liest Platten aus Custom Fields (Einzelfelder und Mehrzeilenfeld)", async () => {
    const f = await facts(
      "srv-r03-02",
      cfg((r) => {
        r.snipeit.disks = { source: "custom-fields", serialListField: "Disk-Liste" };
      }),
    );
    expect(f.disks.map((d) => [d.bay, d.serial]).sort()).toEqual([
      ["0", "SM-A0"],
      ["1", "SM-A1"],
      ["3", "SM-A3"],
      ["4", "SM-A4"],
    ]);
  });

  it("sperrt Platten, wenn eine Platte keine Schachtangabe hat", async () => {
    const f = await facts(
      "srv-r12-07",
      cfg((r) => (r.snipeit.disks.bayRegex = "Slot (\\d+)")),
    );
    expect(f.disks).toEqual([]);
    expect(f.disksProblem).toMatch(/keine erkennbare Schachtangabe/);
  });

  it("meldet falschen Token", async () => {
    const s = sources();
    s.snipe = new SnipeItClient({ baseUrl: "https://snipeit.example.lan", token: "falsch", fetch: mockFetch });
    const { collectDevice } = await import("../src/collect.ts");
    const f = await collectDevice(s, "srv-r12-07");
    expect(f.asset).toBeNull();
    expect(f.assetProblem).toMatch(/Snipe-IT: Zugriff verweigert/);
  });
});
