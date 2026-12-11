// Lesender NetBox-Client (REST, Token). Nur GET. Unterstützt NetBox ≥ 3.3 (Kabel-Terminierungen als Listen).
import { joinUrl, SourceError, type FetchLike } from "../http.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any;

export interface NetBoxBundle {
  device: Json;
  interfaces: Json[];
  powerPorts: Json[];
  consolePorts: Json[];
  cables: Json[];
  /** Geräte an den Gegenstellen (für Rack und Höheneinheit), nach ID */
  farDevices: Json[];
  /** Ports an den Gegenstellen (für den Steckertyp), je Objekttyp */
  farPorts: { interfaces: Json[]; powerOutlets: Json[]; powerPorts: Json[] };
  /** Echte Switches im Rack des Geräts (nur wenn eine Gegenstelle ein Virtual-Chassis-Gerät ist) */
  vcMembers: Json[];
}

export interface LoadOptions {
  /** Gerätetyp-Slugs, die als Virtual-Chassis-Sammelgeräte gelten (siehe Konfiguration netbox.virtualChassis) */
  virtualChassisTypes?: string[];
  memberDeviceTypes?: string[];
  memberRoles?: string[];
}

export interface NetBoxOptions {
  baseUrl: string;
  token: string;
  fetch?: FetchLike;
}

const PAGE = 200;

export class NetBoxClient {
  readonly baseUrl: string;
  private token: string;
  private f: FetchLike;

  constructor(o: NetBoxOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, "");
    this.token = o.token;
    this.f = o.fetch ?? globalThis.fetch;
  }

  /** NetBox ≥ 4.5: Token der Version 2 (`nbt_<key>.<token>`) mit `Bearer`; ältere Tokens mit `Token`. */
  private authHeader(): string {
    return this.token.startsWith("nbt_") ? `Bearer ${this.token}` : `Token ${this.token}`;
  }

  private async getUrl(url: string): Promise<Json> {
    let res: Response;
    try {
      res = await this.f(url, { headers: { Authorization: this.authHeader(), Accept: "application/json" } });
    } catch (e) {
      throw new SourceError("NetBox", `nicht erreichbar (${this.baseUrl}): ${(e as Error).message}`);
    }
    if (res.status === 401 || res.status === 403)
      throw new SourceError(
        "NetBox",
        `Zugriff verweigert (HTTP ${res.status}); API-Token und Leserechte prüfen`,
        res.status,
      );
    if (!res.ok) throw new SourceError("NetBox", `HTTP ${res.status} bei ${new URL(url).pathname}`, res.status);
    return res.json();
  }

  /** Alle Seiten einer Liste (folgt `next`). */
  async list(path: string, query: Record<string, string | number | string[] | undefined> = {}): Promise<Json[]> {
    let url: string | null = joinUrl(this.baseUrl, `/api${path}`, { limit: PAGE, ...query });
    const out: Json[] = [];
    for (let guard = 0; url && guard < 100; guard++) {
      const page: Json = await this.getUrl(url);
      out.push(...(page.results ?? []));
      // `next` enthält u. U. eine andere Basis-URL (Proxy); nur Pfad + Query übernehmen
      if (page.next) {
        const n = new URL(page.next);
        url = joinUrl(this.baseUrl, n.pathname.replace(/^.*?(\/api\/)/, "/api/"), Object.fromEntries(n.searchParams));
      } else url = null;
    }
    return out;
  }

  /** Geräte suchen (Teil des Namens); optional nur bestimmte Gerätetypen (Slugs). */
  async searchDevices(q: string, opts: { typeSlugs?: string[]; limit?: number } = {}): Promise<Json[]> {
    const page: Json = await this.getUrl(
      joinUrl(this.baseUrl, "/api/dcim/devices/", {
        q: q || undefined,
        device_type: opts.typeSlugs?.length ? opts.typeSlugs : undefined,
        limit: opts.limit ?? 30,
        ordering: "name",
      }),
    );
    return page.results ?? [];
  }

  async deviceByName(name: string): Promise<Json> {
    const found = await this.list("/dcim/devices/", { name });
    if (found.length === 0) throw new SourceError("NetBox", `Gerät „${name}“ nicht gefunden`, 404);
    if (found.length > 1) {
      throw new SourceError(
        "NetBox",
        `Gerätename „${name}“ ist nicht eindeutig (${found.length} Treffer in: ${found.map((d) => d.site?.name ?? "?").join(", ")})`,
      );
    }
    return found[0];
  }

  private async byIds(path: string, ids: Set<number>): Promise<Json[]> {
    const all = [...ids];
    const out: Json[] = [];
    for (let i = 0; i < all.length; i += 50)
      out.push(...(await this.list(path, { id: all.slice(i, i + 50).map(String) })));
    return out;
  }

  /** Alles, was für ein Gerät gebraucht wird. */
  async loadDevice(name: string, opts: LoadOptions = {}): Promise<NetBoxBundle> {
    const device = await this.deviceByName(name);
    const q = { device_id: device.id };
    const [interfaces, powerPorts, consolePorts, cables] = await Promise.all([
      this.list("/dcim/interfaces/", q),
      this.list("/dcim/power-ports/", q),
      this.list("/dcim/console-ports/", q),
      this.list("/dcim/cables/", q),
    ]);
    const farIds = new Set<number>();
    const ifIds = new Set<number>();
    const outletIds = new Set<number>();
    const pportIds = new Set<number>();
    for (const c of cables) {
      for (const t of [...(c.a_terminations ?? []), ...(c.b_terminations ?? [])]) {
        const id = t.object?.device?.id;
        if (typeof id === "number" && id !== device.id) {
          farIds.add(id);
          if (t.object_type === "dcim.interface") ifIds.add(t.object_id);
          else if (t.object_type === "dcim.poweroutlet") outletIds.add(t.object_id);
          else if (t.object_type === "dcim.powerport") pportIds.add(t.object_id);
        }
      }
    }
    const [farDevices, fi, fo, fp] = await Promise.all([
      this.byIds("/dcim/devices/", farIds),
      this.byIds("/dcim/interfaces/", ifIds),
      this.byIds("/dcim/power-outlets/", outletIds),
      this.byIds("/dcim/power-ports/", pportIds),
    ]);
    let vcMembers: Json[] = [];
    const vcTypes = opts.virtualChassisTypes ?? [];
    if (vcTypes.length && device.rack?.id && farDevices.some((d) => vcTypes.includes(d.device_type?.slug))) {
      vcMembers = await this.list("/dcim/devices/", {
        rack_id: device.rack.id,
        device_type: opts.memberDeviceTypes?.length ? opts.memberDeviceTypes : undefined,
        role: opts.memberRoles?.length ? opts.memberRoles : undefined,
      });
    }
    return {
      device,
      interfaces,
      powerPorts,
      consolePorts,
      cables,
      farDevices,
      farPorts: { interfaces: fi, powerOutlets: fo, powerPorts: fp },
      vcMembers,
    };
  }
}
