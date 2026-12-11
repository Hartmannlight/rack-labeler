// Lesender Snipe-IT-Client (REST /api/v1, Bearer-Token). Nur GET.
// Snipe-IT meldet „nicht gefunden“ oft mit HTTP 200 und {"status":"error"}; das wird hier einheitlich zu `null`.
import { joinUrl, SourceError, type FetchLike } from "../http.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any;

export interface SnipeItOptions {
  baseUrl: string;
  token: string;
  fetch?: FetchLike;
}

export class SnipeItClient {
  readonly baseUrl: string;
  private token: string;
  private f: FetchLike;

  constructor(o: SnipeItOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, "");
    this.token = o.token;
    this.f = o.fetch ?? globalThis.fetch;
  }

  async get(path: string, query: Record<string, string | number | undefined> = {}): Promise<Json | null> {
    const url = joinUrl(this.baseUrl, `/api/v1${path}`, query);
    let res: Response;
    try {
      res = await this.f(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" } });
    } catch (e) {
      throw new SourceError("Snipe-IT", `nicht erreichbar (${this.baseUrl}): ${(e as Error).message}`);
    }
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403)
      throw new SourceError("Snipe-IT", `Zugriff verweigert (HTTP ${res.status}); API-Token prüfen`, res.status);
    if (!res.ok) throw new SourceError("Snipe-IT", `HTTP ${res.status} bei /api/v1${path}`, res.status);
    const body: Json = await res.json();
    if (body && body.status === "error") return null;
    return body;
  }

  async assetByTag(tag: string): Promise<Json | null> {
    return this.get(`/hardware/bytag/${encodeURIComponent(tag)}`);
  }

  /** Mehrere Treffer möglich (Seriennummern sind in Snipe-IT nicht zwingend eindeutig). */
  async assetsBySerial(serial: string): Promise<Json[]> {
    const r = await this.get(`/hardware/byserial/${encodeURIComponent(serial)}`);
    return r?.rows ?? [];
  }

  async assetsByName(name: string): Promise<Json[]> {
    const r = await this.get(`/hardware`, { search: name, limit: 50 });
    return (r?.rows ?? []).filter((a: Json) => String(a.name).toLowerCase() === name.toLowerCase());
  }

  /** Eine Liste mit {total, rows} vollständig lesen. */
  async rows(path: string, query: Record<string, string | number | undefined> = {}): Promise<Json[]> {
    const out: Json[] = [];
    const limit = 100;
    for (let offset = 0; offset < 10_000; offset += limit) {
      const page = await this.get(path, { ...query, limit, offset });
      if (!page)
        throw new SourceError("Snipe-IT", `${path} nicht gefunden (HTTP 404); Pfad in der Konfiguration prüfen`, 404);
      const rows: Json[] = page.rows ?? [];
      out.push(...rows);
      if (rows.length < limit || out.length >= (page.total ?? out.length)) break;
    }
    return out;
  }
}
