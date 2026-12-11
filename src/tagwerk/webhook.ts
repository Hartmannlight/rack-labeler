// Webhook-Empfang von Tagwerk: Signaturprüfung (HMAC-SHA256 über "<t>.<rawBody>") und ein kleiner Zustandsspeicher.
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_S = 300;

/** Prüft `Tagwerk-Signature: t=<unix>,v1=<hex>` gegen den rohen Body. */
export function verifySignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!header) return false;
  const m = /^t=(\d+),v1=([0-9a-f]+)$/.exec(header.trim());
  if (!m) return false;
  const t = m[1]!;
  const given = Buffer.from(m[2]!, "hex");
  if (Math.abs(nowMs / 1000 - Number(t)) > TOLERANCE_S) return false;
  const want = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return given.length === want.length && timingSafeEqual(want, given);
}

/** Zum Testen und für Absender-Skripte. */
export function signPayload(secret: string, rawBody: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

export interface WebhookEvent {
  id: string;
  type: string;
  createdAt?: string;
  data: Record<string, unknown>;
}

export interface BatchProgress {
  id: string;
  title?: string;
  state: string;
  labelCount?: number;
  labelsDone?: number;
  updatedAt: number;
}

/** Merkt sich den letzten bekannten Stand je Satz; Ereignis-IDs werden dedupliziert (Zustellung ist „mindestens einmal“). */
export class ProgressStore {
  private batches = new Map<string, BatchProgress>();
  private seen = new Set<string>();
  private listeners = new Set<(p: BatchProgress) => void>();

  /** @returns true, wenn das Ereignis neu war */
  apply(ev: WebhookEvent): boolean {
    if (ev.id && this.seen.has(ev.id)) return false;
    if (ev.id) {
      this.seen.add(ev.id);
      if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value as string);
    }
    const d = ev.data as Record<string, unknown>;
    if (ev.type === "batch.created" || ev.type === "batch.completed") {
      this.set({
        id: String(d.id),
        title: typeof d.title === "string" ? d.title : undefined,
        state: String(d.state ?? (ev.type === "batch.completed" ? "completed" : "active")),
        labelCount: num(d.labelCount),
        labelsDone: num(d.labelsDone),
        updatedAt: Date.now(),
      });
      return true;
    }
    if (ev.type === "job.updated" && typeof d.batchId === "string") {
      const cur = this.batches.get(d.batchId);
      if (cur) this.set({ ...cur, updatedAt: Date.now() });
      return true;
    }
    return true;
  }

  set(p: BatchProgress): void {
    this.batches.set(p.id, p);
    for (const l of this.listeners) l(p);
  }

  get(id: string): BatchProgress | undefined {
    return this.batches.get(id);
  }

  onChange(fn: (p: BatchProgress) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

const num = (v: unknown) => (typeof v === "number" ? v : undefined);
