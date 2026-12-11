// Führt NetBox und Snipe-IT zu den Fakten eines Geräts zusammen (lesend).
import type { Config } from "./config.ts";
import { SourceError } from "./http.ts";
import type { DeviceFacts } from "./model.ts";
import type { NetBoxClient } from "./netbox/client.ts";
import { mapCables, mapDevice, mapPorts } from "./netbox/mapping.ts";
import type { SnipeItClient } from "./snipeit/client.ts";
import { mapAsset, mapDiskFields, mapDiskRows, type DiskMapResult } from "./snipeit/mapping.ts";

export interface Sources {
  netbox: NetBoxClient;
  snipe: SnipeItClient;
  config: Config;
}

/** Findet das Snipe-IT-Asset zu einem NetBox-Gerät in der konfigurierten Reihenfolge. */
async function findAsset(
  src: Sources,
  device: DeviceFacts["device"],
): Promise<{ raw: unknown; problem: string | null }> {
  const tried: string[] = [];
  for (const how of src.config.snipeit.lookup) {
    if (how === "assetTag") {
      if (!device.assetTag) {
        tried.push("Asset-Tag: in NetBox nicht gepflegt");
        continue;
      }
      const a = await src.snipe.assetByTag(device.assetTag);
      if (a) return { raw: a, problem: null };
      tried.push(`Asset-Tag ${device.assetTag}: nicht in Snipe-IT`);
    } else if (how === "serial") {
      if (!device.serial) {
        tried.push("Seriennummer: in NetBox nicht gepflegt");
        continue;
      }
      const rows = await src.snipe.assetsBySerial(device.serial);
      if (rows.length === 1) return { raw: rows[0], problem: null };
      if (rows.length > 1)
        return {
          raw: null,
          problem: `Seriennummer ${device.serial} ist in Snipe-IT mehrfach vergeben (${rows.length} Assets)`,
        };
      tried.push(`Seriennummer ${device.serial}: nicht in Snipe-IT`);
    } else {
      const rows = await src.snipe.assetsByName(device.name);
      if (rows.length === 1) return { raw: rows[0], problem: null };
      if (rows.length > 1)
        return { raw: null, problem: `Name ${device.name} ist in Snipe-IT mehrfach vergeben (${rows.length} Assets)` };
      tried.push(`Name ${device.name}: nicht in Snipe-IT`);
    }
  }
  return { raw: null, problem: tried.join("; ") };
}

async function loadDisks(src: Sources, assetRaw: { id: number }): Promise<DiskMapResult> {
  const cfg = src.config.snipeit.disks;
  switch (cfg.source) {
    case "none":
      return { disks: [], problem: null };
    case "custom-fields":
      return mapDiskFields(assetRaw, cfg);
    case "assigned-assets":
      return mapDiskRows(await src.snipe.rows(cfg.assignedAssetsPath.replace("{id}", String(assetRaw.id))), cfg);
    case "components":
      return mapDiskRows(await src.snipe.rows(cfg.componentsPath.replace("{id}", String(assetRaw.id))), cfg);
  }
}

export async function collectDevice(src: Sources, name: string): Promise<DeviceFacts> {
  const vc = src.config.netbox.virtualChassis;
  const bundle = await src.netbox.loadDevice(
    name,
    vc
      ? { virtualChassisTypes: vc.deviceTypes, memberDeviceTypes: vc.memberDeviceTypes, memberRoles: vc.memberRoles }
      : {},
  );
  const device = mapDevice(bundle.device, src.netbox.baseUrl);
  const base: DeviceFacts = {
    device,
    asset: null,
    assetProblem: null,
    disks: [],
    disksProblem: null,
    cables: mapCables(bundle, vc),
    ports: mapPorts(bundle),
  };

  try {
    const { raw, problem } = await findAsset(src, device);
    if (!raw) return { ...base, assetProblem: problem, disksProblem: `Snipe-IT-Asset fehlt (${problem})` };
    const a = raw as { id: number };
    base.asset = mapAsset(raw as never, src.snipe.baseUrl);
    try {
      const d = await loadDisks(src, a);
      base.disks = d.disks;
      base.disksProblem = d.problem;
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      base.disksProblem = e.message;
    }
  } catch (e) {
    if (!(e instanceof SourceError)) throw e;
    base.assetProblem = e.message;
    base.disksProblem = e.message;
  }
  return base;
}
