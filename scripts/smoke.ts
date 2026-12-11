// Schnelltest der Git-Abhängigkeit @tagwerk/api-client gegen einen Hub: Drucker und Ziele listen, eine Vorschau holen.
// Druckt nichts. Aufruf: pnpm smoke   (liest TAGWERK_URL/TAGWERK_TOKEN, sonst Entwicklungshub aus .env)
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createTagwerkClient } from "@tagwerk/api-client";

if (existsSync(".env")) process.loadEnvFile(".env");
const baseUrl = process.env.TAGWERK_URL ?? process.env.TAGWERK_DEV_URL ?? "http://127.0.0.1:18090";
const token = process.env.TAGWERK_TOKEN;
if (!token) throw new Error("TAGWERK_TOKEN fehlt (siehe .env.example)");

const tw = createTagwerkClient({ baseUrl, token });

const printers = await tw.api.GET("/printers", {});
console.log(
  "Drucker:",
  JSON.stringify(
    ((printers.data as unknown as { items?: { name: string; online?: boolean }[] })?.items ?? []).map(
      (p) => `${p.name}${p.online ? " (online)" : ""}`,
    ),
  ),
);
if (printers.response.status === 403)
  console.log("  (Schlüssel darf Drucker nicht lesen – für den Rack-Labeler nicht nötig, er nutzt Ziele)");

const targets = await tw.api.GET("/targets", {});
console.log(
  "Ziele:",
  JSON.stringify(((targets.data as unknown as { items?: { slug: string }[] })?.items ?? []).map((t) => t.slug)),
);

const templates = await tw.api.GET("/templates", { params: { query: { tag: "rack-labeler" } as never } });
console.log(
  "Vorlagen (Tag rack-labeler):",
  JSON.stringify(((templates.data as unknown as { items?: { id: string }[] })?.items ?? []).map((t) => t.id)),
);

const png = await tw.render({ template: "server-name@1", data: { name: "srv-r12-07", sub: "R12-U23" } }, "png");
mkdirSync("out", { recursive: true });
writeFileSync("out/smoke.png", png);
console.log(`Vorschau: out/smoke.png (${png.length} Bytes)`);
