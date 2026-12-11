// Spielt Antworten einer ECHTEN NetBox (aufgezeichnet mit --record-fixtures aus der Docker-Instanz, siehe
// scripts/seed-netbox.ts) ab. Dateiname = Host + Pfad + Query; Snipe-IT kommt weiter aus dem Mock.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { collectDevice, type Sources } from "../../src/collect.ts";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseConfig, type Config } from "../../src/config.ts";
import { NetBoxClient } from "../../src/netbox/client.ts";
import { SnipeItClient } from "../../src/snipeit/client.ts";
import { mockFetch, SNIPE_TOKEN } from "./mock-sources.ts";

const DIR = fileURLToPath(new URL("../fixtures/real-netbox/", import.meta.url));
export const REAL_CONFIG_PATH = fileURLToPath(new URL("../fixtures/real-netbox.config.yaml", import.meta.url));
export const REAL_NETBOX = "http://127.0.0.1:18200";

export const replayFetch: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.port !== "18200") return mockFetch(input, init);
  const name = (url.pathname + url.search)
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 150);
  const file = `${DIR}${url.host.replace(/[:.]/g, "_")}__${name}.json`;
  if (!existsSync(file)) {
    throw new Error(
      `Fixture fehlt: ${file.slice(DIR.length)} – neu aufzeichnen (pnpm dev:netbox up, seed, --record-fixtures)`,
    );
  }
  return new Response(readFileSync(file, "utf8"), { status: 200, headers: { "Content-Type": "application/json" } });
};

export function realConfig(edit?: (raw: Record<string, any>) => void): Config {
  const text = readFileSync(REAL_CONFIG_PATH, "utf8");
  if (!edit) return parseConfig(text, "real-netbox.config.yaml");
  // gezielte Abwandlung: YAML → Objekt → ändern → Schema
  const raw = parseYaml(text) as Record<string, any>;
  edit(raw);
  return parseConfig(stringifyYaml(raw), "real-netbox.config.yaml (abgewandelt)");
}

export function realSources(config: Config = realConfig()): Sources {
  return {
    config,
    netbox: new NetBoxClient({ baseUrl: REAL_NETBOX, token: "nbt_test.test", fetch: replayFetch }),
    snipe: new SnipeItClient({ baseUrl: "http://127.0.0.1:18100", token: SNIPE_TOKEN, fetch: replayFetch }),
  };
}

export const realFacts = (name: string, config?: Config) => collectDevice(realSources(config), name);
