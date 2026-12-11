// Schlanker HTTP-Dienst: Oberfläche, JSON-API und Webhook-Empfang von Tagwerk.
import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { Prepared, RackLabeler } from "../app.ts";
import { TagwerkError } from "@tagwerk/api-client";
import { deviceTypeFor } from "../config.ts";
import type { PlanOptions } from "../plan/index.ts";
import { ProgressStore, verifySignature, type WebhookEvent } from "../tagwerk/webhook.ts";
import { INDEX_HTML } from "./ui.ts";

export interface ServerOptions {
  app: RackLabeler;
  /** Geheimnis des Tagwerk-Webhooks; ohne dieses lehnt /webhooks/tagwerk alles ab */
  webhookSecret?: string;
  /** Zugriffsschutz der Oberfläche/JSON-API (Bearer); null = offen (nur für Loopback gedacht) */
  accessToken?: string | null;
  progress?: ProgressStore;
  logger?: boolean;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function summarize(p: Prepared) {
  return {
    device: p.plan.device,
    deviceType: p.plan.deviceType,
    rack: p.facts?.device.rackU ?? null,
    assetTag: p.facts?.asset?.tag ?? null,
    printable: p.printable,
    selected: p.plan.selected,
    labelCount: p.plan.items.reduce((n, i) => n + i.copies, 0),
    items: p.plan.items.map((i) => ({
      kind: i.kind,
      part: i.part,
      partCount: i.partCount,
      template: i.template,
      target: i.target,
      copies: i.copies,
      summary: i.summary,
    })),
    problems: p.problems,
    skipped: p.plan.skipped,
    warnings: p.plan.warnings,
  };
}

function selection(body: unknown): { device: string; opts: PlanOptions } {
  const b = (body ?? {}) as { device?: unknown; only?: unknown; exclude?: unknown };
  if (typeof b.device !== "string" || !b.device.trim())
    throw Object.assign(new Error("device fehlt"), { statusCode: 400 });
  const list = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : undefined;
  return { device: b.device.trim(), opts: { only: list(b.only), exclude: list(b.exclude) } };
}

export function buildServer(o: ServerOptions): FastifyInstance {
  const { app } = o;
  const progress = o.progress ?? new ProgressStore();
  const srv = Fastify({ logger: o.logger ?? false, bodyLimit: 1_000_000 });

  // JSON-Parser, der den rohen Body für die Signaturprüfung behält
  srv.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    (req as unknown as { rawBody: string }).rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(Object.assign(new Error("Ungültiges JSON"), { statusCode: 400 }), undefined);
    }
  });

  srv.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    if (path === "/webhooks/tagwerk" || path === "/healthz") return;
    if (path === "/" && o.accessToken) return; // die Seite selbst enthält nichts; die API dahinter ist geschützt
    if (!o.accessToken) return;
    const auth = req.headers.authorization ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!given || !same(given, o.accessToken))
      return reply.code(401).send({ error: "Zugriffstoken fehlt oder falsch" });
  });

  srv.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof TagwerkError) {
      return reply
        .code(err.status >= 400 && err.status < 600 ? 502 : 500)
        .send({ error: `Tagwerk: ${err.message}`, code: err.code });
    }
    const status = err.statusCode ?? 500;
    return reply.code(status).send({ error: err.message });
  });

  srv.get("/healthz", async () => ({ ok: true }));
  srv.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(INDEX_HTML));

  srv.get("/api/config", async () => ({ authRequired: Boolean(o.accessToken) }));

  srv.get<{ Params: { slug: string } }>("/api/device-type/:slug", async (req, reply) => {
    const t = deviceTypeFor(app.config, req.params.slug);
    if (!t) return reply.code(404).send({ error: `Gerätetyp „${req.params.slug}“ ist nicht konfiguriert` });
    return {
      description: t.description ?? null,
      labels: t.labels.map((l) => ({ kind: l.kind, title: l.title ?? l.kind, groups: l.groups })),
    };
  });

  srv.get<{ Querystring: { q?: string } }>("/api/devices", async (req) => ({
    devices: await app.search(req.query.q ?? ""),
  }));

  srv.post("/api/plan", async (req) => {
    const { device, opts } = selection(req.body);
    return summarize(await app.prepare(device, opts));
  });

  srv.post("/api/preview", async (req, reply) => {
    const { device, opts } = selection(req.body);
    const { prepared, pdf } = await app.preview(device, opts);
    if (!pdf) return reply.code(422).send(summarize(prepared));
    return reply
      .type("application/pdf")
      .header("Content-Disposition", `inline; filename="${device.replace(/[^\w.-]/g, "_")}.pdf"`)
      .send(Buffer.from(pdf));
  });

  srv.post("/api/print", async (req, reply) => {
    const { device, opts } = selection(req.body);
    const r = await app.print(device, opts);
    if (!r.batch) return reply.code(422).send(summarize(r.prepared));
    progress.set({
      id: r.batch.id,
      title: r.batch.title,
      state: r.batch.state,
      labelCount: r.batch.labelCount,
      labelsDone: r.batch.labelsDone,
      updatedAt: Date.now(),
    });
    return { ...summarize(r.prepared), batchId: r.batch.id, batchState: r.batch.state, existing: r.existing ?? false };
  });

  srv.get<{ Params: { id: string } }>("/api/batches/:id", async (req) => {
    const known = progress.get(req.params.id);
    // Fertige Sätze meldet der Webhook; sonst direkt bei Tagwerk nachfragen
    if (
      known &&
      (known.state === "completed" || known.state === "finished_with_errors") &&
      known.labelsDone !== undefined
    )
      return known;
    const b = await app.tagwerk.batch(req.params.id);
    progress.set({
      id: b.id,
      title: b.title,
      state: b.state,
      labelCount: b.labelCount,
      labelsDone: b.labelsDone,
      updatedAt: Date.now(),
    });
    return {
      id: b.id,
      title: b.title,
      state: b.state,
      labelCount: b.labelCount,
      labelsDone: b.labelsDone,
      counts: b.counts ?? null,
      jobs: b.jobs ?? [],
    };
  });

  srv.post<{ Params: { id: string } }>("/api/batches/:id/reprint", async (req) => {
    const b = await app.tagwerk.reprint(req.params.id);
    return { batchId: b.id, state: b.state };
  });

  srv.post<{ Params: { id: string } }>("/api/batches/:id/cancel", async (req) => app.tagwerk.cancel(req.params.id));

  srv.post("/webhooks/tagwerk", async (req, reply) => {
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? "";
    if (!o.webhookSecret) return reply.code(503).send({ error: "Webhook-Secret nicht konfiguriert" });
    if (!verifySignature(req.headers["tagwerk-signature"] as string | undefined, raw, o.webhookSecret)) {
      return reply.code(401).send({ error: "Signatur ungültig" });
    }
    const ev = req.body as WebhookEvent;
    if (!ev || typeof ev.type !== "string") return reply.code(400).send({ error: "Ereignis unlesbar" });
    progress.apply(ev);
    return { ok: true };
  });

  return srv;
}
