import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { collectDevice, type Sources } from "../../src/collect.ts";
import { configSchema, parseConfig, type Config } from "../../src/config.ts";
import { NetBoxClient } from "../../src/netbox/client.ts";
import { SnipeItClient } from "../../src/snipeit/client.ts";
import { mockFetch, NETBOX_TOKEN, SNIPE_TOKEN } from "./mock-sources.ts";

export const EXAMPLE_CONFIG_PATH = fileURLToPath(new URL("../fixtures/multi-size.config.yaml", import.meta.url));

export function exampleConfig(): Config {
  return parseConfig(readFileSync(EXAMPLE_CONFIG_PATH, "utf8"), "Beispielkonfiguration");
}

/** Konfiguration aus Rohobjekt (für gezielte Fälle), über das Schema geprüft. */
export function cfg(overrides: (raw: Record<string, any>) => void): Config {
  const raw = structuredClone(exampleConfig()) as unknown as Record<string, any>;
  overrides(raw);
  return configSchema.parse(raw);
}

export function sources(config: Config = exampleConfig()): Sources {
  return {
    config,
    netbox: new NetBoxClient({ baseUrl: "https://netbox.example.lan", token: NETBOX_TOKEN, fetch: mockFetch }),
    snipe: new SnipeItClient({ baseUrl: "https://snipeit.example.lan", token: SNIPE_TOKEN, fetch: mockFetch }),
  };
}

export const facts = (name: string, config?: Config) => collectDevice(sources(config), name);
