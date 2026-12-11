// Kommandozeile: rack-labeler <plan|print|search|status|serve|check-config> …
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { RackLabeler, type Prepared } from "./app.ts";
import { ConfigError, loadConfig, readOptionalSecret, resolvedTypes } from "./config.ts";
import type { Problem } from "./model.ts";
import type { PlanOptions } from "./plan/index.ts";
import { SourceError } from "./http.ts";
import { BatchInvalidError } from "./tagwerk/service.ts";
import { TagwerkError } from "@tagwerk/api-client";

const USAGE = `rack-labeler – Server-Etiketten aus NetBox und Snipe-IT über Tagwerk

Verwendung:
  rack-labeler print  --device <name>[,<name>…] [--only a,b] [--exclude x] [--dry-run] [--out datei.pdf]
  rack-labeler plan   --device <name> [--only …]        Plan und Quelldaten-Probleme anzeigen
  rack-labeler search <text>                           Geräte suchen
  rack-labeler status <satz-id> [--wait]               Fortschritt eines Satzes
  rack-labeler serve  [--host 127.0.0.1] [--port 8787] Web-Oberfläche + Webhook-Empfang
  rack-labeler check-config                            Konfiguration prüfen

Optionen (überall):
  --config <datei>        Konfiguration (Standard: $RACK_LABELER_CONFIG oder rack-labeler.config.yaml)
  --record-fixtures <dir> Antworten von NetBox/Snipe-IT als Fixtures aufzeichnen (Token wird nie gespeichert)
  --json                  maschinenlesbare Ausgabe

print:
  --dry-run               nur planen und PDF-Vorschau schreiben, nichts an Tagwerk senden
  --out <datei|ordner>    Ziel der PDF-Vorschau (Standard: ./out/<gerät>.pdf)
  --skip-broken           bei mehreren Geräten die vollständigen drucken und die unvollständigen melden
  --wait                  nach dem Drucken auf den Abschluss des Satzes warten
Arten/Gruppen für --only/--exclude stehen je Gerätetyp in der Konfiguration (kind bzw. groups).

Exit-Codes: 0 ok · 1 Quelldaten unvollständig, nichts gedruckt · 2 Aufruf-/Konfigurations-/Netzfehler`;

const csv = (v: string | undefined) =>
  v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

function printProblems(ps: Problem[], out = console.error) {
  for (const p of ps) out(`  ✗ ${p.device} · ${p.kind}: ${p.message}`);
}

function describePlan(p: Prepared, json: boolean) {
  if (json) return;
  const pl = p.plan;
  console.log(
    `${pl.device} (${pl.deviceType}${p.facts?.device.rackU ? `, ${p.facts.device.rackU}` : ""}${p.facts?.asset?.tag ? `, ${p.facts.asset.tag}` : ""})`,
  );
  for (const i of pl.items) {
    console.log(
      `  • ${i.kind}${i.partCount > 1 ? ` ${i.part + 1}/${i.partCount}` : ""}  ${i.template} → ${i.target} ×${i.copies}  ${i.summary}`,
    );
  }
  for (const s of pl.skipped) console.log(`  – ${s.kind} übersprungen: ${s.reason}`);
  for (const w of pl.warnings) console.log(`  ⚠ ${w}`);
}

function configPath(v: string | undefined): string {
  return resolve(v ?? process.env.RACK_LABELER_CONFIG ?? "rack-labeler.config.yaml");
}

export async function main(argv: string[]): Promise<number> {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      device: { type: "string", short: "d" },
      only: { type: "string" },
      exclude: { type: "string" },
      "dry-run": { type: "boolean" },
      out: { type: "string" },
      json: { type: "boolean" },
      wait: { type: "boolean" },
      "skip-broken": { type: "boolean" },
      "record-fixtures": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 2;
  }

  const config = loadConfig(configPath(values.config));
  if (cmd === "check-config") {
    const types = Object.entries(resolvedTypes(config)).map(
      ([slug, t]) => `${slug}: ${t.labels.map((l) => l.kind).join(", ")}`,
    );
    console.log(`Konfiguration in Ordnung.\n  ${types.join("\n  ")}`);
    return 0;
  }

  const app = RackLabeler.fromEnv(config, process.env, { recordFixtures: values["record-fixtures"] });
  const opts: PlanOptions = { only: csv(values.only), exclude: csv(values.exclude) };

  switch (cmd) {
    case "search": {
      const found = await app.search(rest.join(" "));
      if (values.json) console.log(JSON.stringify(found, null, 2));
      else for (const d of found) console.log(`${d.name}\t${d.rack ?? "-"}\t${d.type}`);
      return 0;
    }
    case "status": {
      const id = rest[0];
      if (!id) throw new ConfigError("Satz-ID fehlt");
      const b = values.wait ? await app.tagwerk.waitForBatch(id) : await app.tagwerk.batch(id);
      if (values.json) console.log(JSON.stringify(b, null, 2));
      else
        console.log(
          `Satz ${b.id} „${b.title}“: ${b.state}, ${b.labelsDone}/${b.labelCount} Etiketten, ${b.jobCount} Aufträge`,
        );
      return b.state === "finished_with_errors" ? 1 : 0;
    }
    case "plan":
    case "print": {
      const devices = csv(values.device);
      if (!devices?.length) throw new ConfigError("--device <name> fehlt");
      const dry = cmd === "plan" || values["dry-run"] === true;
      const prepared: Prepared[] = [];
      for (const d of devices) prepared.push(await app.prepare(d, opts));
      const broken = prepared.filter((p) => !p.printable);
      for (const p of prepared) describePlan(p, values.json === true);
      if (broken.length) {
        console.error(`\nQuelldaten unvollständig – ${broken.length} von ${prepared.length} Gerät(en) nicht druckbar:`);
        for (const p of broken) printProblems(p.problems);
      }
      if (values.json) {
        console.log(
          JSON.stringify(
            prepared.map((p) => ({
              device: p.plan.device,
              printable: p.printable,
              items: p.plan.items,
              problems: p.problems,
              skipped: p.plan.skipped,
            })),
            null,
            2,
          ),
        );
      }
      if (cmd === "plan") return broken.length ? 1 : 0;
      if (broken.length && !values["skip-broken"]) {
        console.error(
          "Nichts gedruckt (alles oder nichts; mit --skip-broken die vollständigen Geräte trotzdem drucken).",
        );
        return 1;
      }
      let exit = broken.length ? 1 : 0;
      for (const p of prepared.filter((x) => x.printable)) {
        const name = p.plan.device;
        if (dry) {
          const { prepared: pp, pdf } = await app.preview(name, opts);
          if (!pdf) {
            printProblems(pp.problems);
            exit = 1;
            continue;
          }
          const target = values.out ? resolve(values.out) : resolve("out");
          const file =
            /\.pdf$/i.test(target) && devices.length === 1
              ? target
              : resolve(target, `${name.replace(/[^\w.-]/g, "_")}.pdf`);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, pdf);
          console.log(
            `Vorschau: ${file} (${pp.plan.items.length} Aufträge, ${pp.plan.items.reduce((n, i) => n + i.copies, 0)} Etiketten)`,
          );
          continue;
        }
        const r = await app.print(name, opts);
        if (!r.batch) {
          printProblems(r.prepared.problems);
          exit = 1;
          continue;
        }
        console.log(
          `${r.existing ? "Satz bestand bereits (gleiche Daten)" : "Satz angelegt"}: ${r.batch.id} – ${r.batch.labelCount} Etiketten in ${r.batch.jobCount} Aufträgen, Zustand ${r.batch.state}`,
        );
        if (values.wait) {
          const b = await app.tagwerk.waitForBatch(r.batch.id, {
            onUpdate: (x) => process.stderr.write(`\r  ${x.state} ${x.labelsDone}/${x.labelCount}   `),
          });
          process.stderr.write("\n");
          console.log(`Satz ${b.id}: ${b.state}, ${b.labelsDone}/${b.labelCount}`);
          if (b.state === "finished_with_errors") exit = 1;
        }
      }
      return exit;
    }
    case "serve": {
      const { buildServer } = await import("./web/server.ts");
      const host = values.host ?? "127.0.0.1";
      const port = Number(values.port ?? process.env.PORT ?? 8787);
      const accessToken = readOptionalSecret("RACK_LABELER_ACCESS_TOKEN") ?? null;
      const loopback = ["127.0.0.1", "::1", "localhost"].includes(host);
      if (!loopback && !accessToken) {
        throw new ConfigError(
          "Außerhalb von Loopback muss RACK_LABELER_ACCESS_TOKEN (oder _FILE) gesetzt sein, sonst kann jeder drucken",
        );
      }
      const srv = buildServer({
        app,
        accessToken,
        webhookSecret: readOptionalSecret(config.tagwerk.webhookSecretEnv),
        logger: true,
      });
      await srv.listen({ host, port });
      return await new Promise<number>(() => undefined);
    }
    default:
      console.error(`Unbekannter Befehl „${cmd}“.\n\n${USAGE}`);
      return 2;
  }
}

export function explain(e: unknown): string {
  if (e instanceof ConfigError || e instanceof SourceError) return e.message;
  if (e instanceof BatchInvalidError) return `Tagwerk lehnt den Satz ab: ${e.message}`;
  if (e instanceof TagwerkError) return `Tagwerk: ${e.message} [${e.code}]`;
  if (e instanceof TypeError && /fetch failed/.test(e.message))
    return `Netzwerkfehler: ${(e.cause as Error | undefined)?.message ?? e.message}`;
  return e instanceof Error ? e.message : String(e);
}
