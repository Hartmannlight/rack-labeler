// Läuft gegen die LOKALE Docker-NetBox (pnpm dev:netbox up + Seed), nur mit RACK_LABELER_INTEGRATION=1.
// Prüft, dass Client und Abbildung mit einer echten NetBox funktionieren (nur lesend).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectDevice } from "../../src/collect.ts";
import { NetBoxClient } from "../../src/netbox/client.ts";
import { buildPlan } from "../../src/plan/index.ts";
import { SnipeItClient } from "../../src/snipeit/client.ts";
import { realConfig } from "../helpers/replay.ts";
import { mockFetch, SNIPE_TOKEN } from "../helpers/mock-sources.ts";

const run = process.env.RACK_LABELER_INTEGRATION === "1" && Boolean(process.env.NETBOX_DEV_URL);
const env = (k: string) =>
  process.env[k] ?? new RegExp(`^${k}=(.*)$`, "m").exec(readFileSync(".env", "utf8"))?.[1] ?? "";

describe.skipIf(!run)("echte NetBox (Docker)", () => {
  const netbox = () => new NetBoxClient({ baseUrl: env("NETBOX_DEV_URL"), token: env("NETBOX_TOKEN") });
  const config = realConfig();
  const sources = () => ({
    config,
    netbox: netbox(),
    snipe: new SnipeItClient({ baseUrl: "http://127.0.0.1:18100", token: SNIPE_TOKEN, fetch: mockFetch }),
  });

  it("findet Geräte per Suche", async () => {
    const found = await netbox().searchDevices("srv-r12");
    expect(found.map((d) => d.name)).toEqual(expect.arrayContaining(["srv-r12-07", "srv-r12-09"]));
  });

  it("löst die Kabel über das Sammelgerät auf die echten Switches auf", async () => {
    const f = await collectDevice(sources(), "srv-r12-07");
    const sfp = f.cables.find((c) => c.here.port === "SFP1")!.there!;
    expect(sfp).toMatchObject({ device: "sw-r12-bottom", portNumber: "8", memberIndex: 1, connector: "sfp+" });
    const q2 = f.cables.find((c) => c.here.port === "QSFP2")!.there!;
    expect(q2).toMatchObject({ device: "sw-r12-top", portNumber: "48", memberIndex: 0 });
  });

  it("plant den kompletten Satz ohne Probleme", async () => {
    const plan = buildPlan(await collectDevice(sources(), "srv-r12-07"), config);
    expect(plan.problems).toEqual([]);
    expect(plan.items).toHaveLength(16);
  });

  it("schreibt nie: nur GET-Aufrufe", async () => {
    const methods: string[] = [];
    const spy: typeof fetch = (i, init) => {
      methods.push(init?.method ?? "GET");
      return fetch(i, init);
    };
    const c = new NetBoxClient({ baseUrl: env("NETBOX_DEV_URL"), token: env("NETBOX_TOKEN"), fetch: spy });
    await collectDevice({ ...sources(), netbox: c }, "srv-r12-07");
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });
});
