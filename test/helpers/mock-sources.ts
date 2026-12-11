// Stellt NetBox und Snipe-IT aus aufgezeichneten Fixtures nach (nur GET). Wird von den Tests als `fetch` benutzt und
// von scripts/mock-sources.ts als kleiner HTTP-Server (für CLI/Web-Oberfläche/Integrationstest ohne echte Instanzen).
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const NETBOX_TOKEN = "nb-test-token";
export const SNIPE_TOKEN = "snipe-test-token";

export interface MockResponse {
  status: number;
  body: unknown;
}

function load(rel: string): unknown | null {
  const p = `${FIXTURES}${rel}`;
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

const empty = { count: 0, next: null, previous: null, results: [] };

export function handle(method: string, rawUrl: string, headers: Record<string, string | undefined>): MockResponse {
  if (method !== "GET") return { status: 405, body: { detail: "Nur lesend" } };
  const u = new URL(rawUrl, "http://mock.local");
  const auth = headers.authorization ?? "";
  const p = u.pathname;

  if (p.startsWith("/api/dcim/")) {
    if (auth !== `Token ${NETBOX_TOKEN}`) return { status: 403, body: { detail: "Invalid token" } };
    const kind = p.replace("/api/dcim/", "").replace(/\/$/, "");
    if (kind === "devices") {
      const name = u.searchParams.get("name");
      if (name) return { status: 200, body: load(`netbox/devices_name_${name}.json`) ?? empty };
      const ids = u.searchParams.getAll("id");
      if (ids.length)
        return {
          status: 200,
          body: load(`netbox/devices_id_${[...ids].sort((a, b) => +a - +b).join("_")}.json`) ?? empty,
        };
      const q = u.searchParams.get("q");
      if (q !== null) {
        type Dev = { name: string; device_type: { slug: string } };
        const all = (load("netbox/devices_search_srv.json") as {
          count: number;
          next: null;
          previous: null;
          results: Dev[];
        } | null) ?? { ...empty, results: [] as Dev[] };
        const types = u.searchParams.getAll("device_type");
        const results = all.results.filter(
          (d) => d.name.includes(q) && (!types.length || types.includes(d.device_type.slug)),
        );
        return { status: 200, body: { ...all, count: results.length, results } };
      }
      return { status: 200, body: empty };
    }
    // Ports der Gegenstellen (nach ID): die handgeschriebenen Fixtures kennen deren Typen nicht
    if (["interfaces", "power-outlets", "power-ports"].includes(kind) && u.searchParams.has("id")) {
      return { status: 200, body: empty };
    }
    const dev = u.searchParams.get("device_id");
    if (dev && ["interfaces", "power-ports", "console-ports", "cables"].includes(kind)) {
      const off = Number(u.searchParams.get("offset") ?? 0);
      return { status: 200, body: load(`netbox/${kind}_device_${dev}${off ? `_offset_${off}` : ""}.json`) ?? empty };
    }
    return { status: 404, body: { detail: "Not found." } };
  }

  if (p.startsWith("/api/v1/")) {
    if (auth !== `Bearer ${SNIPE_TOKEN}`) return { status: 401, body: { message: "Unauthenticated." } };
    const path = p.replace("/api/v1", "");
    let m = /^\/hardware\/bytag\/(.+)$/.exec(path);
    if (m)
      return {
        status: 200,
        body:
          load(`snipeit/hardware_bytag_${decodeURIComponent(m[1]!)}.json`) ??
          load("snipeit/hardware_bytag_unknown.json"),
      };
    m = /^\/hardware\/byserial\/(.+)$/.exec(path);
    if (m)
      return {
        status: 200,
        body:
          load(`snipeit/hardware_byserial_${decodeURIComponent(m[1]!)}.json`) ??
          load("snipeit/hardware_byserial_none.json"),
      };
    m = /^\/hardware\/(\d+)\/assigned\/assets$/.exec(path);
    if (m) {
      const body = load(`snipeit/hardware_${m[1]}_assigned_assets.json`);
      return body ? { status: 200, body } : { status: 200, body: { total: 0, rows: [] } };
    }
    return { status: 404, body: { status: "error", messages: "Not found" } };
  }
  return { status: 404, body: {} };
}

/** `fetch`-Ersatz für Tests. */
export const mockFetch: typeof globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers = Object.fromEntries(
    Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const r = handle(init?.method ?? "GET", url, headers);
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
};

export function startMockServer(port = 0): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const r = handle(req.method ?? "GET", req.url ?? "/", { authorization: req.headers.authorization });
    res.writeHead(r.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r.body));
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}` });
    });
  });
}
