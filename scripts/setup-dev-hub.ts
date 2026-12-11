// Richtet einen LOKALEN Tagwerk-Entwicklungshub ein (virtueller Testdrucker, nichts wird physisch gedruckt):
//   docker run -d --name tagwerk-dev -p 127.0.0.1:18090:8080 -v tagwerk-dev-data:/data tagwerk:dev
//   pnpm setup:hub            (Standard-URL http://127.0.0.1:18090)
// Legt Admin (zufälliges Passwort), API-Schlüssel (print, render, templates:read, mit Bestätigungspflicht),
// Ziele für die Beispielkonfiguration, einen Webhook und die Beispiel-Vorlagen an. Zugangsdaten landen NUR in `.env`
// (steht in .gitignore) – nie auf der Konsole. Mehrfaches Ausführen ist unschädlich.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const base = (process.env.TAGWERK_DEV_URL ?? "http://127.0.0.1:18090").replace(/\/+$/, "");
const api = `${base}/api/v1`;
const hostName = new URL(base).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostName)) {
  console.error(`Abbruch: ${base} ist kein lokaler Entwicklungshub. Dieses Skript ist nur für localhost gedacht.`);
  process.exit(2);
}

if (existsSync(".env")) process.loadEnvFile(".env");

function setEnv(key: string, value: string) {
  const lines = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/) : [];
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  writeFileSync(".env", lines.filter((l, n, a) => l !== "" || n < a.length - 1).join("\n") + "\n");
  process.env[key] = value;
}

let cookie = "";
async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Tagwerk-CSRF": "1",
      ...(cookie ? { Cookie: cookie } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { res, json: json as Record<string, any> };
}

// 1) Admin
const user = process.env.TAGWERK_DEV_ADMIN_USER ?? "rack-labeler-dev";
let password = process.env.TAGWERK_DEV_ADMIN_PASSWORD ?? "";
const status = await call("GET", "/setup/status");
if (status.json?.needsSetup) {
  password = randomBytes(18).toString("base64url");
  const r = await call("POST", "/setup", {
    username: user,
    password,
    displayName: "Rack-Labeler Entwicklung",
    hubName: "Tagwerk (Entwicklung)",
    locale: "de",
    timeZone: "Europe/Berlin",
  });
  if (!r.res.ok) throw new Error(`Setup fehlgeschlagen: HTTP ${r.res.status} ${JSON.stringify(r.json)}`);
  setEnv("TAGWERK_DEV_ADMIN_USER", user);
  setEnv("TAGWERK_DEV_ADMIN_PASSWORD", password);
  console.log("Admin angelegt (Zugangsdaten in .env).");
} else if (!password) {
  throw new Error(
    "Der Hub ist schon eingerichtet, aber TAGWERK_DEV_ADMIN_PASSWORD fehlt in .env. Volume löschen und neu starten.",
  );
}

const login = await call("POST", "/auth/login", { username: user, password });
if (!login.res.ok) throw new Error(`Login fehlgeschlagen: HTTP ${login.res.status}`);
cookie = (login.res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
if (!cookie) throw new Error("Keine Session erhalten");

// 2) Testdrucker + Ziele
const printers = await call("GET", "/printers");
const items = (printers.json?.items ?? []) as { id: string; name: string; driver?: string }[];
const test = items.find((p) => p.driver === "virtual" || /testdrucker/i.test(p.name));
if (!test)
  throw new Error(`Kein virtueller Testdrucker gefunden (Drucker: ${items.map((p) => p.name).join(", ") || "keine"})`);
console.log(`Testdrucker: ${test.name}`);

const targetSlugs = [
  "etikett-70x50",
  "flach-50x25",
  "flach-62",
  "fahne-12mm",
  "stecker-sammel",
  "stecker-flach",
  "gross-100x50",
];
const existingTargets = ((await call("GET", "/targets")).json?.items ?? []) as { slug: string }[];
for (const slug of targetSlugs) {
  if (existingTargets.some((t) => t.slug === slug)) continue;
  const r = await call("POST", "/targets", {
    slug,
    name: `${slug} (Entwicklung)`,
    description: "Entwicklungsziel auf dem virtuellen Testdrucker",
    printerIds: [test.id],
  });
  if (!r.res.ok) throw new Error(`Ziel ${slug}: HTTP ${r.res.status} ${JSON.stringify(r.json)}`);
}

// 3) Vorlagen
for (const f of readdirSync("templates").filter((n) => n.endsWith(".tagwerk.json"))) {
  const file = JSON.parse(readFileSync(`templates/${f}`, "utf8"));
  const exists = await call("GET", `/templates/${file.template.id}`);
  if (exists.res.ok) {
    console.log(
      `Vorlage ${file.template.id}: vorhanden (v${exists.json.version ?? exists.json.currentVersion ?? "?"})`,
    );
    continue;
  }
  const r = await call("POST", "/templates/import", file);
  if (!r.res.ok) throw new Error(`Import ${f}: HTTP ${r.res.status} ${JSON.stringify(r.json).slice(0, 800)}`);
  console.log(`Vorlage ${file.template.id}: importiert`);
}

// 4) API-Schlüssel (nur einmal anlegen; der Token steht in .env)
if (!process.env.TAGWERK_TOKEN) {
  const r = await call("POST", "/api-keys", {
    name: "rack-labeler (Entwicklung)",
    scopes: ["print", "render", "templates:read"],
    confirmPrints: true,
  });
  if (!r.res.ok) throw new Error(`API-Schlüssel: HTTP ${r.res.status} ${JSON.stringify(r.json)}`);
  const token = r.json.token ?? r.json.key?.token ?? r.json.secret;
  if (typeof token !== "string") throw new Error("Antwort enthielt keinen Token");
  setEnv("TAGWERK_TOKEN", token);
  console.log("API-Schlüssel angelegt (print, render, templates:read; Bestätigung im Studio nötig) – Token in .env.");
}

// 5) Webhook zu einem lokal laufenden `rack-labeler serve` (Port 8787)
const hookUrl = process.env.RACK_LABELER_WEBHOOK_URL ?? "http://host.docker.internal:8787/webhooks/tagwerk";
const hooks = ((await call("GET", "/webhooks")).json?.items ?? []) as { url: string }[];
if (!hooks.some((h) => h.url === hookUrl)) {
  const r = await call("POST", "/webhooks", {
    name: "rack-labeler (Entwicklung)",
    url: hookUrl,
    events: ["batch.created", "batch.completed", "job.updated"],
  });
  if (r.res.ok && typeof r.json.secret === "string") {
    setEnv("TAGWERK_WEBHOOK_SECRET", r.json.secret);
    console.log("Webhook angelegt (Secret in .env).");
  } else console.log(`Webhook nicht angelegt: HTTP ${r.res.status}`);
}
console.log("Fertig.");
