// Gemeinsame HTTP-Helfer für die lesenden NetBox- und Snipe-IT-Clients.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type FetchLike = typeof globalThis.fetch;

export class SourceError extends Error {
  readonly status?: number;
  readonly system: "NetBox" | "Snipe-IT";
  constructor(system: "NetBox" | "Snipe-IT", message: string, status?: number) {
    super(`${system}: ${message}`);
    this.system = system;
    this.status = status;
  }
}

export function joinUrl(
  base: string,
  path: string,
  query?: Record<string, string | number | string[] | undefined>,
): string {
  const u = new URL(base.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) u.searchParams.append(k, String(x));
  }
  return u.toString();
}

/**
 * Zeichnet GET-Antworten auf, damit man Fixtures aus einer echten Instanz gewinnen kann:
 * `rack-labeler print … --record-fixtures ./test/fixtures/recorded`. Der Token steht nie in den Dateien
 * (nur Pfad und Antwortkörper); Antworten sollten vor dem Einchecken auf Personendaten geprüft werden.
 */
export function recordingFetch(dir: string, inner: FetchLike = globalThis.fetch): FetchLike {
  mkdirSync(dir, { recursive: true });
  return async (input, init) => {
    const res = await inner(input, init);
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const name = (url.pathname + url.search)
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 150);
    try {
      const body = await res.clone().text();
      writeFileSync(join(dir, `${url.host.replace(/[:.]/g, "_")}__${name}.json`), body);
    } catch {
      // Aufzeichnung ist nur Beiwerk
    }
    return res;
  };
}
