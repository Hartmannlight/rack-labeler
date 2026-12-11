import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig, readOptionalSecret, readSecret } from "../src/config.ts";
import { cfg, exampleConfig } from "./helpers/setup.ts";

describe("Konfiguration", () => {
  it("die Beispielkonfiguration ist gültig und beschreibt zwei Gerätetypen", () => {
    const c = exampleConfig();
    expect(Object.keys(c.deviceTypes)).toEqual(["dell-r750", "supermicro-1u"]);
    expect(c.deviceTypes["dell-r750"]!.labels.map((l) => l.kind)).toContain("qsfp-plugs");
    expect(c.tagwerk.policy).toBe("hold");
  });

  it("verlangt gepinnte Vorlagen", () => {
    expect(() => cfg((r) => (r.deviceTypes["dell-r750"].labels[0].template = "server-name"))).toThrow(/gepinnt/);
  });

  it("lehnt doppelte kinds ab", () => {
    expect(() => cfg((r) => (r.deviceTypes["dell-r750"].labels[1].kind = "name-front"))).toThrow(/doppelt/);
  });

  it("combine braucht forEach", () => {
    expect(() =>
      cfg((r) => {
        r.deviceTypes["dell-r750"].labels[0].combine = { field: "x", itemData: {} };
      }),
    ).toThrow(/combine braucht forEach/);
  });

  it("meldet Fehler mit Pfad auf Deutsch", () => {
    expect(() => parseConfig("tagwerk: { url: kaputt }\n", "test.yaml")).toThrowError(ConfigError);
    try {
      parseConfig("tagwerk: { url: kaputt }\n", "test.yaml");
    } catch (e) {
      expect((e as Error).message).toMatch(/test\.yaml ist ungültig/);
      expect((e as Error).message).toMatch(/tagwerk\.url/);
    }
  });

  it("lehnt unbekannte Schlüssel ab (Tippfehler fallen auf)", () => {
    expect(() => cfg((r) => (r.deviceTypes["dell-r750"].labels[0].templat = "x@1"))).toThrow();
  });

  it("liest Geheimnisse aus Umgebung oder *_FILE, nie aus der Konfiguration", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-"));
    const f = join(dir, "secret");
    writeFileSync(f, "geheim\n");
    expect(readSecret("X", { X: "direkt" })).toBe("direkt");
    expect(readSecret("X", { X_FILE: f })).toBe("geheim");
    expect(() => readSecret("X", {})).toThrow(/Zugangsdaten fehlen.*X_FILE/);
    expect(readOptionalSecret("X", {})).toBeUndefined();
    expect(() => readSecret("X", { X_FILE: join(dir, "nope") })).toThrow(/nicht lesbar/);
  });
});
