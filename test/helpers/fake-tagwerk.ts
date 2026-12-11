// Minimaler Tagwerk-Hub als `fetch`-Ersatz: Feldverträge aus den Beispielvorlagen, Satz-Anlage mit Idempotency-Key.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TEMPLATES = fileURLToPath(new URL("../../templates/", import.meta.url));

type Field = { key: string; type: string; required: boolean; itemFields?: Field[] };

function schemaFor(fields: Field[]): Record<string, unknown> {
  const str = { anyOf: [{ type: "string" }, { type: "number" }] };
  const props: Record<string, unknown> = {};
  for (const f of fields) {
    props[f.key] =
      f.type === "list"
        ? {
            type: "array",
            items: {
              type: "object",
              properties: Object.fromEntries((f.itemFields ?? []).map((i) => [i.key, str])),
              required: (f.itemFields ?? []).filter((i) => i.required).map((i) => i.key),
              additionalProperties: true,
            },
          }
        : str;
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: props,
    required: fields.filter((f) => f.required).map((f) => f.key),
    additionalProperties: true,
  };
}

export function templateSchemas(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const f of readdirSync(TEMPLATES).filter((n) => n.endsWith(".tagwerk.json"))) {
    const t = JSON.parse(readFileSync(`${TEMPLATES}${f}`, "utf8"));
    out[t.template.id] = schemaFor(t.document.fields);
  }
  return out;
}

export interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: any;
}

export class FakeTagwerk {
  calls: Recorded[] = [];
  schemas = templateSchemas();
  batches = new Map<string, { key: string; body: string; batch: Record<string, unknown> }>();
  /** Wenn gesetzt, lehnt /print/batch und /render/batch den Eintrag mit diesem Index ab */
  rejectIndex: number | null = null;
  batchStates: string[] = ["active", "active", "completed"];
  private polls = 0;

  fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers: Record<string, string> = {};
    const h = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    if (h) new Headers(h as ConstructorParameters<typeof Headers>[0]).forEach((v, k) => (headers[k.toLowerCase()] = v));
    let raw = init?.body;
    if (raw === undefined && input instanceof Request) raw = await input.clone().text();
    const body = typeof raw === "string" && raw ? JSON.parse(raw) : undefined;
    const path = url.pathname.replace("/api/v1", "");
    this.calls.push({ method, path, query: url.searchParams, headers, body });
    const json = (status: number, b: unknown) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { "Content-Type": status >= 400 ? "application/problem+json" : "application/json" },
      });

    let m = /^\/templates\/([^/@]+)@(\d+)\/fields$/.exec(decodeURIComponent(path));
    if (m && method === "GET") {
      const s = this.schemas[m[1]!];
      return s ? json(200, s) : json(404, { status: 404, code: "not_found", title: "Vorlage nicht gefunden" });
    }
    if (path === "/render/batch" && method === "POST") {
      if (this.rejectIndex !== null)
        return json(422, {
          status: 422,
          code: "batch_invalid",
          detail: "Satz ungültig",
          items: [{ index: this.rejectIndex, code: "template_not_found", message: "Vorlage unbekannt" }],
        });
      return new Response(new Uint8Array(Buffer.from("%PDF-1.4 fake")), {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      });
    }
    if (path === "/print/batch" && method === "POST") {
      if (this.rejectIndex !== null)
        return json(422, {
          status: 422,
          code: "batch_invalid",
          detail: "Satz ungültig",
          items: [{ index: this.rejectIndex, code: "validation_failed", message: "Pflichtfeld fehlt" }],
        });
      const key = headers["idempotency-key"] ?? "";
      const bodyText = JSON.stringify(body);
      const known = [...this.batches.values()].find((b) => b.key === key);
      if (known) {
        if (known.body !== bodyText) return json(409, { status: 409, code: "idempotency_conflict" });
        return json(200, known.batch);
      }
      const id = `bat_${this.batches.size + 1}`;
      const batch = {
        id,
        title: body.title,
        state: "held",
        jobCount: body.items.length,
        labelCount: body.items.reduce((n: number, i: { copies?: number }) => n + (i.copies ?? 1), 0),
        labelsDone: 0,
      };
      this.batches.set(id, { key, body: bodyText, batch });
      return json(201, batch);
    }
    m = /^\/batches\/([^/]+)$/.exec(path);
    if (m && method === "GET") {
      const b = [...this.batches.values()].find((x) => x.batch.id === m![1]);
      if (!b) return json(404, { status: 404, code: "not_found" });
      const state = this.batchStates[Math.min(this.polls++, this.batchStates.length - 1)]!;
      return json(200, { ...b.batch, state, labelsDone: state === "completed" ? b.batch.labelCount : 0 });
    }
    return json(404, { status: 404, code: "not_found", detail: `${method} ${path}` });
  };

  posts(path: string) {
    return this.calls.filter((c) => c.method === "POST" && c.path === path);
  }
}
