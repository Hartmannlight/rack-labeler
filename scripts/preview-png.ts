// Rendert jedes Etikett eines Servers als PNG (nur Vorschau über den Hub, druckt nichts).
//   pnpm exec tsx scripts/preview-png.ts <config> <server> [ausgabeordner]
import { mkdirSync, writeFileSync } from "node:fs";
import { createTagwerkClient } from "@tagwerk/api-client";
import { RackLabeler } from "../src/app.ts";
import { loadConfig, readSecret } from "../src/config.ts";
import { renderItem } from "../src/tagwerk/service.ts";

process.loadEnvFile(".env");
const [configPath, device, outDir = "out/png"] = process.argv.slice(2);
if (!configPath || !device) throw new Error("Aufruf: preview-png.ts <config> <server> [ordner]");
const config = loadConfig(configPath);
const app = RackLabeler.fromEnv(config, process.env);
const prepared = await app.prepare(device);
if (prepared.plan.problems.length)
  console.log(
    "Probleme:",
    prepared.plan.problems.map((p) => p.message),
  );
const tw = createTagwerkClient({
  baseUrl: config.tagwerk.url,
  token: readSecret(config.tagwerk.tokenEnv, process.env),
});
mkdirSync(outDir, { recursive: true });
let n = 0;
for (const item of prepared.plan.items) {
  const r = renderItem(item);
  const png = await tw.render({ template: r.template, data: r.data } as never, "png");
  const file = `${outDir}/${String(++n).padStart(2, "0")}-${item.kind}${item.partCount > 1 ? `-${item.part + 1}` : ""}.png`;
  writeFileSync(file, png);
  console.log(file);
}
