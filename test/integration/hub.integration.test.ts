// Integrationstest gegen einen ECHTEN Tagwerk-Hub (Docker) mit virtuellem Testdrucker. NetBox/Snipe-IT kommen aus den
// Fixtures (Attrappen-Server). Es wird nichts physisch gedruckt.
//
//   docker run -d --name tagwerk-dev -p 127.0.0.1:18090:8080 --add-host host.docker.internal:host-gateway -v tagwerk-dev-data:/data tagwerk:dev
//   pnpm setup:hub          # Admin, Ziele, Vorlagen, API-Schlüssel -> .env
//   pnpm test:integration
//
// Laufzeit-Voraussetzung: frischer Hub (Vorlagen in Version 1), siehe README „Integrationstest“.
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RackLabeler } from "../../src/app.ts";
import { configSchema, type Config } from "../../src/config.ts";
import { NetBoxClient } from "../../src/netbox/client.ts";
import { SnipeItClient } from "../../src/snipeit/client.ts";
import { TagwerkService, type BatchInfo } from "../../src/tagwerk/service.ts";
import { ProgressStore } from "../../src/tagwerk/webhook.ts";
import { buildServer } from "../../src/web/server.ts";
import { exampleConfig } from "../helpers/setup.ts";
import { mockFetch, NETBOX_TOKEN, SNIPE_TOKEN, startMockServer } from "../helpers/mock-sources.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const enabled = process.env.RACK_LABELER_INTEGRATION === "1";
const HUB = process.env.TAGWERK_DEV_URL ?? "http://127.0.0.1:18090";
const run = randomBytes(3).toString("hex");

describe.skipIf(!enabled)("Integration: Tagwerk-Hub mit virtuellem Testdrucker", () => {
  let mock: { server: Server; url: string };
  let config: Config;
  let app: RackLabeler;
  let cookie = "";
  let progress: ProgressStore;
  let hookServer: ReturnType<typeof buildServer> | undefined;

  const admin = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${HUB}/api/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Tagwerk-CSRF": "1", Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  const batchesTitled = async (title: string) =>
    ((await admin("GET", `/batches?q=${encodeURIComponent(title)}&limit=100`)).json.items as BatchInfo[]).filter(
      (b) => b.title === title,
    );

  beforeAll(async () => {
    expect(process.env.TAGWERK_TOKEN, "TAGWERK_TOKEN fehlt – pnpm setup:hub ausführen").toBeTruthy();
    mock = await startMockServer();
    const raw = structuredClone(exampleConfig()) as any;
    raw.tagwerk.url = HUB;
    raw.netbox.url = mock.url;
    raw.snipeit.url = mock.url;
    // eindeutiger Name je Lauf, damit der Idempotency-Key nicht auf den Satz eines früheren Laufs trifft
    for (const t of Object.values<any>(raw.deviceTypes))
      t.labels.find((l: any) => l.kind === "name-front").data.sub = `{{device.rackU}} #${run}`;
    config = configSchema.parse(raw);
    app = new RackLabeler(
      config,
      {
        config,
        netbox: new NetBoxClient({ baseUrl: mock.url, token: NETBOX_TOKEN, fetch: mockFetch }),
        snipe: new SnipeItClient({ baseUrl: mock.url, token: SNIPE_TOKEN, fetch: mockFetch }),
      },
      new TagwerkService({ baseUrl: HUB, token: process.env.TAGWERK_TOKEN!, confirmWarnings: false }),
    );
    const login = await fetch(`${HUB}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tagwerk-CSRF": "1" },
      body: JSON.stringify({
        username: process.env.TAGWERK_DEV_ADMIN_USER,
        password: process.env.TAGWERK_DEV_ADMIN_PASSWORD,
      }),
    });
    expect(login.status).toBe(200);
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    progress = new ProgressStore();
  });

  afterAll(async () => {
    await hookServer?.close();
    await new Promise((r) => mock?.server.close(r));
  });

  it("Vorschau: ein PDF mit einer Seite je Etikett (12) für srv-r12-07", async () => {
    const { prepared, pdf } = await app.preview("srv-r12-07");
    expect(prepared.problems).toEqual([]);
    expect(pdf).toBeDefined();
    const text = Buffer.from(pdf!).toString("latin1");
    expect(text.startsWith("%PDF")).toBe(true);
    expect(text.match(/\/Type\s*\/Page\b/g)).toHaveLength(12);
  });

  it("fehlende Quelldaten: nichts wird angelegt, Probleme je Art", async () => {
    const before = (await batchesTitled("srv-r03-02")).length;
    const r = await app.print("srv-r03-02");
    expect(r.batch).toBeUndefined();
    expect(r.prepared.problems.map((p) => p.message)).toContain("PSU2 hat kein Kabel in NetBox");
    expect((await batchesTitled("srv-r03-02")).length).toBe(before);
  });

  it("Auswahl: nur Platten ergibt einen Satz mit genau einem Etikett", async () => {
    const r = await app.print("srv-r12-07", { only: ["disks"] });
    expect(r.batch).toMatchObject({ title: "srv-r12-07", jobCount: 1, labelCount: 1 });
    await app.tagwerk.cancel(r.batch!.id);
  });

  let batchId = "";
  it("Drucken: genau ein Satz mit 12 Aufträgen in Konfigurationsreihenfolge, wartet auf Bestätigung im Studio", async () => {
    const before = (await batchesTitled("srv-r12-07")).length;
    const r = await app.print("srv-r12-07");
    expect(r.prepared.problems).toEqual([]);
    expect(r.existing).toBe(false);
    batchId = r.batch!.id;
    expect(await batchesTitled("srv-r12-07")).toHaveLength(before + 1);
    // Der Hub rendert die Aufträge zuerst; danach halten alle an (needs_confirmation)
    let b = await app.tagwerk.batch(batchId);
    for (let i = 0; i < 40 && (b.counts?.held ?? 0) < 12; i++) {
      await new Promise((r) => setTimeout(r, 250));
      b = await app.tagwerk.batch(batchId);
    }
    expect(b).toMatchObject({ jobCount: 12, labelCount: 12, state: "held" });
    expect(b.counts).toEqual({ held: 12 });
    const jobs = [...(b.jobs ?? [])].sort((a, c) => Number(a.batchIndex) - Number(c.batchIndex));
    expect(jobs.map((j) => j.title)).toEqual(r.prepared.plan.items.map((i) => i.title));
    expect(jobs.every((j) => j.holdReason === "needs_confirmation")).toBe(true);
    expect(jobs.map((j) => j.templateId)).toEqual(r.prepared.plan.items.map((i) => i.template.split("@")[0]));
  });

  it("derselbe Druck noch einmal (z. B. Neustart nach Netzfehler) legt keinen zweiten Satz an", async () => {
    const r = await app.print("srv-r12-07");
    expect(r.existing).toBe(true);
    expect(r.batch!.id).toBe(batchId);
    expect((await batchesTitled("srv-r12-07")).filter((b) => b.id === batchId)).toHaveLength(1);
  });

  it("Freigabe im Studio → Satz läuft durch; Webhook batch.completed kommt signiert an", async () => {
    // Webhook-Empfänger auf einem freien Port; der Hub im Container erreicht den Host über host.docker.internal
    const secretResp = await admin("POST", "/webhooks", {
      name: `rack-labeler-it-${run}`,
      url: "http://host.docker.internal:0/x",
      events: ["batch.completed"],
    });
    expect(secretResp.status).toBe(201);
    const hookId = secretResp.json.id ?? secretResp.json.webhook?.id;
    const secret = secretResp.json.secret as string;
    hookServer = buildServer({ app, progress, webhookSecret: secret, accessToken: "t" });
    await hookServer.listen({ host: "0.0.0.0", port: 0 });
    const port = (hookServer.server.address() as { port: number }).port;
    const patch = await admin("PATCH", `/webhooks/${hookId}`, {
      url: `http://host.docker.internal:${port}/webhooks/tagwerk`,
    });
    expect(patch.status).toBe(200);

    const rel = await admin("POST", `/batches/${batchId}/release`, { confirm: true });
    expect(rel.status).toBe(200);

    const done = await app.tagwerk.waitForBatch(batchId, { timeoutMs: 60_000, intervalMs: 500 });
    expect(done).toMatchObject({ state: "completed", labelsDone: 12, labelCount: 12 });

    // Webhook (beste Bemühung, Zustellung kann wenige Sekunden dauern)
    const until = Date.now() + 20_000;
    while (!progress.get(batchId) && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
    expect(
      progress.get(batchId),
      "Webhook batch.completed nicht angekommen (host.docker.internal erreichbar? Firewall?)",
    ).toMatchObject({ state: "completed" });
    await admin("DELETE", `/webhooks/${hookId}`);
  });

  it("Nachdruck über /batches/{id}/reprint", async () => {
    const b = await app.tagwerk.reprint(batchId);
    expect(b.id).not.toBe(batchId);
    expect(b.jobCount).toBe(12);
  });
});
