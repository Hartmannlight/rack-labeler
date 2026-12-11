import { beforeEach, describe, expect, it } from "vitest";
import { RackLabeler } from "../src/app.ts";
import { buildServer } from "../src/web/server.ts";
import { ProgressStore, signPayload } from "../src/tagwerk/webhook.ts";
import { TagwerkService } from "../src/tagwerk/service.ts";
import { FakeTagwerk } from "./helpers/fake-tagwerk.ts";
import { exampleConfig, sources } from "./helpers/setup.ts";

let hub: FakeTagwerk;
let progress: ProgressStore;
const make = (opts: { accessToken?: string | null; webhookSecret?: string } = {}) => {
  const config = exampleConfig();
  const tagwerk = new TagwerkService({ baseUrl: "http://hub.test", token: "tw_test", fetch: hub.fetch });
  return buildServer({
    app: new RackLabeler(config, sources(config), tagwerk),
    progress,
    webhookSecret: "whsec_t",
    ...opts,
  });
};

beforeEach(() => {
  hub = new FakeTagwerk();
  progress = new ProgressStore();
});

describe("Web-API", () => {
  it("liefert die Oberfläche und die Konfiguration der Etikett-Arten", async () => {
    const srv = make();
    const page = await srv.inject({ url: "/" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.body).toContain("Rack-Labeler");
    const cfg = (await srv.inject({ url: "/api/config" })).json();
    expect(cfg.authRequired).toBe(false);
    const type = (await srv.inject({ url: "/api/device-type/dell-r750" })).json();
    expect(type.labels.map((l: { kind: string }) => l.kind)).toContain("qsfp-plugs");
    expect((await srv.inject({ url: "/api/device-type/gibt-es-nicht" })).statusCode).toBe(404);
  });

  it("sucht Geräte", async () => {
    const r = (await make().inject({ url: "/api/devices?q=srv" })).json();
    expect(r.devices.map((d: { name: string }) => d.name)).toEqual(["srv-r12-07", "srv-r03-02"]);
    expect(r.devices[0]).toMatchObject({ rack: "R12-U23", type: "dell-r750", configured: true });
  });

  it("plant: Probleme je Art, Auswahl", async () => {
    const srv = make();
    const ok = (await srv.inject({ method: "POST", url: "/api/plan", payload: { device: "srv-r12-07" } })).json();
    expect(ok).toMatchObject({ printable: true, labelCount: 12, rack: "R12-U23", assetTag: "INV-004711" });
    const bad = (await srv.inject({ method: "POST", url: "/api/plan", payload: { device: "srv-r03-02" } })).json();
    expect(bad.printable).toBe(false);
    expect(bad.problems.some((p: { message: string }) => p.message === "PSU2 hat kein Kabel in NetBox")).toBe(true);
    const sel = (
      await srv.inject({ method: "POST", url: "/api/plan", payload: { device: "srv-r12-07", only: ["disks"] } })
    ).json();
    expect(sel.items.map((i: { kind: string }) => i.kind)).toEqual(["disk-strip"]);
  });

  it("Vorschau liefert ein PDF; bei Problemen 422 mit den Problemen", async () => {
    const srv = make();
    const pdf = await srv.inject({ method: "POST", url: "/api/preview", payload: { device: "srv-r12-07" } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    const bad = await srv.inject({ method: "POST", url: "/api/preview", payload: { device: "srv-r03-02" } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().problems.length).toBeGreaterThan(0);
  });

  it("Drucken legt einen Satz an; bei Problemen 422 und kein Satz", async () => {
    const srv = make();
    const ok = await srv.inject({ method: "POST", url: "/api/print", payload: { device: "srv-r12-07" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ batchId: "bat_1", existing: false });
    const again = await srv.inject({ method: "POST", url: "/api/print", payload: { device: "srv-r12-07" } });
    expect(again.json()).toMatchObject({ batchId: "bat_1", existing: true });
    const bad = await srv.inject({ method: "POST", url: "/api/print", payload: { device: "srv-r03-02" } });
    expect(bad.statusCode).toBe(422);
    expect(hub.batches.size).toBe(1);
  });

  it("verlangt ein Gerät", async () => {
    const r = await make().inject({ method: "POST", url: "/api/plan", payload: {} });
    expect(r.statusCode).toBe(400);
  });
});

describe("Zugriffsschutz", () => {
  it("API nur mit Token; Seite und Healthz offen", async () => {
    const srv = make({ accessToken: "geheim" });
    expect((await srv.inject({ url: "/api/config" })).statusCode).toBe(401);
    expect((await srv.inject({ url: "/api/config", headers: { authorization: "Bearer falsch" } })).statusCode).toBe(
      401,
    );
    expect((await srv.inject({ url: "/api/config", headers: { authorization: "Bearer geheim" } })).statusCode).toBe(
      200,
    );
    expect(
      (await srv.inject({ method: "POST", url: "/api/print", payload: { device: "srv-r12-07" } })).statusCode,
    ).toBe(401);
    expect((await srv.inject({ url: "/healthz" })).statusCode).toBe(200);
    expect((await srv.inject({ url: "/" })).statusCode).toBe(200);
    expect(hub.batches.size).toBe(0);
  });
});

describe("Webhook-Empfang", () => {
  const send = (srv: ReturnType<typeof make>, payload: object, sig?: string) => {
    const raw = JSON.stringify(payload);
    return srv.inject({
      method: "POST",
      url: "/webhooks/tagwerk",
      payload: raw,
      headers: { "content-type": "application/json", "tagwerk-signature": sig ?? signPayload("whsec_t", raw) },
    });
  };
  const ev = {
    id: "evt_9",
    type: "batch.completed",
    createdAt: "2026-12-11T00:00:00Z",
    data: { id: "bat_7", title: "srv-r12-07", state: "completed", labelCount: 12, labelsDone: 12 },
  };

  it("nimmt signierte Ereignisse an und liefert den Fortschritt ohne Nachfrage bei Tagwerk", async () => {
    const srv = make({ accessToken: "t" });
    expect((await send(srv, ev)).statusCode).toBe(200);
    const b = await srv.inject({ url: "/api/batches/bat_7", headers: { authorization: "Bearer t" } });
    expect(b.json()).toMatchObject({ id: "bat_7", state: "completed", labelsDone: 12 });
    expect(hub.calls).toHaveLength(0);
  });

  it("lehnt falsche Signatur, fehlendes Secret und kaputte Ereignisse ab", async () => {
    const srv = make();
    expect((await send(srv, ev, "t=1,v1=00")).statusCode).toBe(401);
    expect((await send(make({ webhookSecret: undefined }), ev)).statusCode).toBe(503);
    expect((await send(srv, { foo: 1 })).statusCode).toBe(400);
    expect(progress.get("bat_7")).toBeUndefined();
  });

  it("fragt Tagwerk, solange der Webhook noch nicht gemeldet hat", async () => {
    const srv = make();
    await srv.inject({ method: "POST", url: "/api/print", payload: { device: "srv-r12-07" } });
    const b = await srv.inject({ url: "/api/batches/bat_1" });
    expect(b.statusCode).toBe(200);
    expect(b.json()).toMatchObject({ id: "bat_1", labelCount: 12 });
  });
});
