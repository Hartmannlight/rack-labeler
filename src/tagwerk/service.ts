// Tagwerk-Anbindung: Satz bauen, Daten gegen den Feldvertrag prüfen, PDF-Vorschau, Druck, Status.
// Nutzt den typisierten @tagwerk/api-client (api.POST/GET) für alles, was der Helfer-Client nicht kennt.
import { createHash } from "node:crypto";
import { createTagwerkClient, TagwerkError, type TagwerkClient } from "@tagwerk/api-client";
import { Ajv, type ValidateFunction } from "ajv";
import type { Problem } from "../model.ts";
import type { PlanItem } from "../plan/index.ts";

export interface BatchJobSummary {
  id: string;
  state: string;
  labelCount: number;
  labelsDone: number;
  title?: string;
  holdReason?: string | null;
  [k: string]: unknown;
}

/** Antwort von POST /print/batch und GET /batches/{id} (kompakt). */
export interface BatchInfo {
  id: string;
  title: string;
  state: "active" | "held" | "completed" | "finished_with_errors" | string;
  jobCount: number;
  labelCount: number;
  labelsDone: number;
  counts?: Record<string, number>;
  jobs?: BatchJobSummary[];
  [k: string]: unknown;
}

export class BatchInvalidError extends Error {
  readonly items: { index: number; code: string; message: string }[];
  constructor(items: { index: number; code: string; message: string }[], detail: string) {
    super(detail);
    this.items = items;
  }
}

export interface TagwerkOptions {
  baseUrl: string;
  token: string;
  confirmWarnings?: boolean;
  fetch?: typeof globalThis.fetch;
}

/** Tagwerk-PrintBody für einen Plan-Eintrag. `target` entfällt in der Vorschau (RenderBody kennt es nicht). */
export function printItem(i: PlanItem) {
  return {
    template: i.template,
    data: i.data,
    target: i.target,
    copies: i.copies,
    policy: i.policy,
    title: i.title,
  };
}

export function renderItem(i: PlanItem) {
  return { template: i.template, data: i.data, copies: i.copies, policy: i.policy };
}

/**
 * Idempotency-Key aus Server + Auswahl + Datenhash: ein Neustart nach einem Netzfehler druckt nicht doppelt,
 * geänderte Quelldaten ergeben einen neuen Schlüssel. Absichtliches Nachdrucken läuft über /batches/{id}/reprint.
 */
export function idempotencyKey(device: string, selection: string[], items: PlanItem[]): string {
  const h = createHash("sha256");
  h.update(JSON.stringify({ device, selection: [...selection].sort(), items: items.map(printItem) }));
  return `rl-${device.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40)}-${h.digest("hex").slice(0, 32)}`;
}

type JsonSchema = Record<string, unknown>;

export class TagwerkService {
  readonly tw: TagwerkClient;
  private confirmWarnings: boolean;
  private schemas = new Map<string, JsonSchema | null>();
  private ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });

  constructor(o: TagwerkOptions) {
    this.tw = createTagwerkClient({ baseUrl: o.baseUrl, token: o.token, fetch: o.fetch });
    this.confirmWarnings = o.confirmWarnings ?? false;
  }

  private fail(res: Response, error: unknown): never {
    throw new TagwerkError(res.status, (error ?? {}) as Record<string, unknown>);
  }

  /** Feldvertrag einer (gepinnten) Vorlage als JSON-Schema; null, wenn die Vorlage nicht existiert. */
  async fieldSchema(ref: string): Promise<JsonSchema | null> {
    if (this.schemas.has(ref)) return this.schemas.get(ref)!;
    const { data, error, response } = await this.tw.api.GET("/templates/{id}/fields", {
      params: { path: { id: ref }, query: { format: "jsonschema" } },
    });
    if (response.status === 404) {
      this.schemas.set(ref, null);
      return null;
    }
    if (!response.ok) this.fail(response, error);
    const s = data as unknown as JsonSchema;
    this.schemas.set(ref, s);
    return s;
  }

  /** Prüft die Daten aller Einträge gegen den Feldvertrag der Vorlage, bevor etwas gedruckt wird. */
  async validateItems(device: string, items: PlanItem[]): Promise<Problem[]> {
    const problems: Problem[] = [];
    for (const it of items) {
      const schema = await this.fieldSchema(it.template);
      if (!schema) {
        problems.push({
          device,
          kind: it.kind,
          code: "template_invalid",
          message: `Vorlage ${it.template} gibt es in Tagwerk nicht (Version und Kennung prüfen)`,
        });
        continue;
      }
      const validate = this.ajv.compile({ ...schema, $schema: undefined });
      const errs = this.dataErrors(validate, schema, it.data);
      for (const message of errs) {
        problems.push({ device, kind: it.kind, code: "data_invalid", message: `${it.template}: ${message}` });
      }
    }
    return dedupe(problems);
  }

  private dataErrors(validate: ValidateFunction, schema: JsonSchema, data: Record<string, unknown>): string[] {
    const out: string[] = [];
    if (!validate(data)) {
      for (const e of validate.errors ?? []) {
        const where = e.instancePath ? e.instancePath.slice(1).replace(/\//g, ".") : "";
        if (e.keyword === "required")
          out.push(`Pflichtfeld „${(e.params as { missingProperty: string }).missingProperty}“ fehlt`);
        else if (e.keyword === "additionalProperties")
          out.push(`Feld „${(e.params as { additionalProperty: string }).additionalProperty}“ kennt die Vorlage nicht`);
        else if (e.keyword === "anyOf" || e.keyword === "type") out.push(`Feld „${where}“ hat einen unpassenden Wert`);
        else out.push(`Feld „${where}“: ${e.message}`);
      }
    }
    // Tagwerk ignoriert unbekannte Felder still; hier ist es fast immer ein Tippfehler in der Konfiguration
    const props = (schema.properties ?? {}) as Record<string, { items?: { properties?: Record<string, unknown> } }>;
    for (const [k, v] of Object.entries(data)) {
      const def = props[k];
      if (!def) {
        out.push(`Feld „${k}“ kennt die Vorlage nicht (bekannt: ${Object.keys(props).join(", ")})`);
        continue;
      }
      const itemProps = def.items?.properties;
      if (itemProps && Array.isArray(v)) {
        for (const key of new Set(v.flatMap((el) => (el && typeof el === "object" ? Object.keys(el) : [])))) {
          if (!(key in itemProps))
            out.push(
              `Listenfeld „${k}“: Eintragsfeld „${key}“ kennt die Vorlage nicht (bekannt: ${Object.keys(itemProps).join(", ")})`,
            );
        }
      }
    }
    // Pflichtfelder dürfen auch nicht leer sein (Tagwerk meldet sonst `required` erst beim Rendern)
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const k of required) {
      const v = data[k];
      if (typeof v === "string" && v.trim() === "") out.push(`Pflichtfeld „${k}“ ist leer`);
    }
    return [...new Set(out)];
  }

  /** Alle Etiketten des Satzes als ein PDF in echter Größe (ohne Druck). */
  async preview(items: PlanItem[]): Promise<Uint8Array> {
    const { error, response } = await this.tw.api.POST("/render/batch", {
      body: { items: items.map(renderItem) } as never,
      params: { query: { format: "pdf" } },
      parseAs: "stream",
    });
    if (!response.ok) this.rethrowBatchInvalid(response, error);
    return new Uint8Array(await response.arrayBuffer());
  }

  private rethrowBatchInvalid(response: Response, error: unknown): never {
    const body = (error ?? {}) as {
      code?: string;
      detail?: string;
      items?: { index: number; code: string; message: string }[];
    };
    if (response.status === 422 && body.code === "batch_invalid") {
      throw new BatchInvalidError(body.items ?? [], String(body.detail ?? "Satz ungültig"));
    }
    this.fail(response, error);
  }

  /** Legt den Satz an (Alles-oder-nichts). Mit Freigabe im Studio, wenn der API-Schlüssel das verlangt. */
  async print(title: string, items: PlanItem[], key: string): Promise<{ batch: BatchInfo; existing: boolean }> {
    const { data, error, response } = await this.tw.api.POST("/print/batch", {
      body: { title, items: items.map(printItem), confirmWarnings: this.confirmWarnings } as never,
      headers: { "Idempotency-Key": key },
    });
    if (!response.ok) this.rethrowBatchInvalid(response, error);
    return { batch: data as unknown as BatchInfo, existing: response.status === 200 };
  }

  async batch(id: string): Promise<BatchInfo> {
    const { data, error, response } = await this.tw.api.GET("/batches/{id}", { params: { path: { id } } });
    if (!response.ok) this.fail(response, error);
    return data as unknown as BatchInfo;
  }

  async reprint(id: string): Promise<BatchInfo> {
    const { data, error, response } = await this.tw.api.POST("/batches/{id}/reprint", {
      params: { path: { id } },
      body: { confirm: true } as never,
    });
    if (!response.ok) this.fail(response, error);
    return data as unknown as BatchInfo;
  }

  async cancel(id: string): Promise<unknown> {
    const { data, error, response } = await this.tw.api.POST("/batches/{id}/cancel", {
      params: { path: { id } },
    } as never);
    if (!response.ok) this.fail(response, error);
    return data;
  }

  async targets(): Promise<{ slug: string; name?: string }[]> {
    const { data, error, response } = await this.tw.api.GET("/targets", {});
    if (!response.ok) this.fail(response, error);
    const d = data as unknown as { items?: { slug: string; name?: string }[] } | { slug: string }[];
    return Array.isArray(d) ? d : (d.items ?? []);
  }

  /** Wartet, bis der Satz fertig oder angehalten ist (Rückfall, wenn kein Webhook eingerichtet ist). */
  async waitForBatch(
    id: string,
    opts: { timeoutMs?: number; intervalMs?: number; onUpdate?: (b: BatchInfo) => void } = {},
  ): Promise<BatchInfo> {
    const until = Date.now() + (opts.timeoutMs ?? 120_000);
    for (;;) {
      const b = await this.batch(id);
      opts.onUpdate?.(b);
      if (b.state === "completed" || b.state === "finished_with_errors") return b;
      if (Date.now() > until) return b;
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 1000));
    }
  }
}

function dedupe(ps: Problem[]): Problem[] {
  const seen = new Set<string>();
  return ps.filter((p) => {
    const k = `${p.kind}|${p.code}|${p.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Übersetzt Fehler von Tagwerk in Probleme je Etikett-Art (Eintragsindex → kind). */
export function batchInvalidToProblems(device: string, items: PlanItem[], e: BatchInvalidError): Problem[] {
  return e.items.map((x) => ({
    device,
    kind: items[x.index]?.kind ?? "batch",
    code: "data_invalid" as const,
    message: `Tagwerk lehnt Eintrag ${x.index + 1} (${items[x.index]?.summary ?? "?"}) ab: ${x.message} [${x.code}]`,
  }));
}
