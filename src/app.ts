// Ablauf: Gerät lesen (NetBox + Snipe-IT) → planen → gegen Tagwerk prüfen → Vorschau / Druck.
import { collectDevice, type Sources } from "./collect.ts";
import { deviceTypeFor, readSecret, type Config } from "./config.ts";
import { recordingFetch, SourceError, type FetchLike } from "./http.ts";
import type { DeviceFacts, Problem } from "./model.ts";
import { NetBoxClient } from "./netbox/client.ts";
import { buildPlan, isPrintable, type Plan, type PlanOptions } from "./plan/index.ts";
import { SnipeItClient } from "./snipeit/client.ts";
import {
  batchInvalidToProblems,
  BatchInvalidError,
  idempotencyKey,
  TagwerkService,
  type BatchInfo,
} from "./tagwerk/service.ts";

export interface Prepared {
  facts: DeviceFacts | null;
  plan: Plan;
  /** Planprobleme plus Prüfung gegen die Tagwerk-Feldverträge */
  problems: Problem[];
  printable: boolean;
}

export class RackLabeler {
  readonly config: Config;
  readonly sources: Sources;
  readonly tagwerk: TagwerkService;

  constructor(config: Config, sources: Sources, tagwerk: TagwerkService) {
    this.config = config;
    this.sources = sources;
    this.tagwerk = tagwerk;
  }

  /** Bequemer Aufbau aus Konfiguration und Umgebungsvariablen. */
  static fromEnv(
    config: Config,
    env: NodeJS.ProcessEnv = process.env,
    opts: { recordFixtures?: string; fetch?: FetchLike } = {},
  ): RackLabeler {
    const base = opts.fetch ?? globalThis.fetch;
    const f = opts.recordFixtures ? recordingFetch(opts.recordFixtures, base) : base;
    const netbox = new NetBoxClient({
      baseUrl: config.netbox.url,
      token: readSecret(config.netbox.tokenEnv, env),
      fetch: f,
    });
    const snipe = new SnipeItClient({
      baseUrl: config.snipeit.url,
      token: readSecret(config.snipeit.tokenEnv, env),
      fetch: f,
    });
    const tagwerk = new TagwerkService({
      baseUrl: config.tagwerk.url,
      token: readSecret(config.tagwerk.tokenEnv, env),
      confirmWarnings: config.tagwerk.confirmWarnings,
    });
    return new RackLabeler(config, { netbox, snipe, config }, tagwerk);
  }

  async prepare(deviceName: string, opts: PlanOptions = {}): Promise<Prepared> {
    let facts: DeviceFacts;
    try {
      facts = await collectDevice(this.sources, deviceName);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      const problem: Problem = { device: deviceName, kind: "source", code: "source_error", message: e.message };
      return {
        facts: null,
        plan: {
          device: deviceName,
          deviceType: "?",
          selected: [],
          items: [],
          problems: [problem],
          skipped: [],
          warnings: [],
        },
        problems: [problem],
        printable: false,
      };
    }
    const plan = buildPlan(facts, this.config, opts);
    const problems = [...plan.problems];
    if (!problems.length && plan.items.length)
      problems.push(...(await this.tagwerk.validateItems(deviceName, plan.items)));
    return { facts, plan, problems, printable: problems.length === 0 && isPrintable(plan) };
  }

  /** PDF-Vorschau des ganzen Satzes. Wirft bei Problemen nicht, sondern liefert sie zurück. */
  async preview(deviceName: string, opts: PlanOptions = {}): Promise<{ prepared: Prepared; pdf?: Uint8Array }> {
    const prepared = await this.prepare(deviceName, opts);
    if (!prepared.printable) return { prepared };
    try {
      return { prepared, pdf: await this.tagwerk.preview(prepared.plan.items) };
    } catch (e) {
      if (e instanceof BatchInvalidError) {
        const ps = batchInvalidToProblems(deviceName, prepared.plan.items, e);
        return { prepared: { ...prepared, problems: ps, printable: false } };
      }
      throw e;
    }
  }

  /** Legt genau einen Satz in Tagwerk an. Ohne druckbaren Plan wird nichts gesendet. */
  async print(
    deviceName: string,
    opts: PlanOptions = {},
  ): Promise<{ prepared: Prepared; batch?: BatchInfo; existing?: boolean }> {
    const prepared = await this.prepare(deviceName, opts);
    if (!prepared.printable) return { prepared };
    const key = idempotencyKey(deviceName, prepared.plan.selected, prepared.plan.items);
    try {
      const { batch, existing } = await this.tagwerk.print(deviceName, prepared.plan.items, key);
      return { prepared, batch, existing };
    } catch (e) {
      if (e instanceof BatchInvalidError) {
        return {
          prepared: {
            ...prepared,
            problems: batchInvalidToProblems(deviceName, prepared.plan.items, e),
            printable: false,
          },
        };
      }
      throw e;
    }
  }

  async search(q: string): Promise<{ name: string; type: string; rack: string | null; configured: boolean }[]> {
    // Glob-Muster (`match`) kann NetBox nicht filtern; dann alle Typen holen und hier prüfen
    const exact = Object.values(this.config.deviceTypes).every((t) => !t.match?.length);
    const found = await this.sources.netbox.searchDevices(q, {
      typeSlugs: exact ? Object.keys(this.config.deviceTypes) : undefined,
    });
    return found
      .map((d) => ({
        name: String(d.name),
        type: String(d.device_type?.slug ?? ""),
        rack: d.rack?.name ? `${d.rack.name}${typeof d.position === "number" ? `-U${d.position}` : ""}` : null,
        configured: Boolean(deviceTypeFor(this.config, String(d.device_type?.slug ?? ""))),
      }))
      .filter((d) => d.configured || exact);
  }
}
