import { beforeEach, describe, expect, it } from "vitest";
import { RackLabeler } from "../src/app.ts";
import { buildPlan } from "../src/plan/index.ts";
import { batchInvalidToProblems, BatchInvalidError, idempotencyKey, TagwerkService } from "../src/tagwerk/service.ts";
import { FakeTagwerk } from "./helpers/fake-tagwerk.ts";
import { exampleConfig, facts, sources } from "./helpers/setup.ts";

let hub: FakeTagwerk;
let svc: TagwerkService;
const config = exampleConfig();

beforeEach(() => {
  hub = new FakeTagwerk();
  svc = new TagwerkService({ baseUrl: "http://hub.test", token: "tw_test", fetch: hub.fetch });
});

const planFor = async (name: string, only?: string[]) => buildPlan(await facts(name), config, { only });

describe("Tagwerk – Prüfung gegen den Feldvertrag", () => {
  it("lässt den vollständigen Satz zu", async () => {
    const p = await planFor("srv-r12-07");
    expect(await svc.validateItems("srv-r12-07", p.items)).toEqual([]);
  });

  it("fragt den Vertrag der gepinnten Version ab und cached ihn je Vorlage", async () => {
    const p = await planFor("srv-r12-07");
    await svc.validateItems("srv-r12-07", p.items);
    const fieldCalls = hub.calls.filter((c) => c.path.endsWith("/fields"));
    expect(fieldCalls.map((c) => decodeURIComponent(c.path))).toEqual([
      "/templates/server-name@1/fields",
      "/templates/platten-streifen@1/fields",
      "/templates/oberseite@1/fields",
      "/templates/kabelfahne@1/fields",
      "/templates/stecker-sammel@1/fields",
    ]);
    expect(fieldCalls[0]!.query.get("format")).toBe("jsonschema");
    expect(fieldCalls[0]!.headers.authorization).toBe("Bearer tw_test");
  });

  it("meldet fehlende Pflichtfelder, leere Pflichtfelder und unbekannte Felder", async () => {
    const p = await planFor("srv-r12-07", ["name-front"]);
    const item = p.items[0]!;
    item.data = { sub: "R12-U23", nam: "tippfehler" };
    let msgs = (await svc.validateItems("srv-r12-07", [item])).map((x) => x.message);
    expect(msgs.join("\n")).toMatch(/Pflichtfeld „name“ fehlt/);
    expect(msgs.join("\n")).toMatch(/Feld „nam“ kennt die Vorlage nicht \(bekannt: name, sub\)/);
    item.data = { name: "  " };
    msgs = (await svc.validateItems("srv-r12-07", [item])).map((x) => x.message);
    expect(msgs.join("\n")).toMatch(/Pflichtfeld „name“ ist leer/);
  });

  it("prüft Listen-Elemente (Pflichtfeld und unbekannte Elementfelder)", async () => {
    const p = await planFor("srv-r12-07", ["disks"]);
    const item = p.items[0]!;
    item.data = { name: "x", bays: [{ serial: "A" }, { bay: "1", sn: "B" }] };
    const msgs = (await svc.validateItems("srv-r12-07", [item])).map((x) => x.message).join("\n");
    expect(msgs).toMatch(/bays/);
    expect(msgs).toMatch(/Eintragsfeld „sn“ kennt die Vorlage nicht/);
  });

  it("meldet eine Vorlage, die es in Tagwerk nicht gibt", async () => {
    const p = await planFor("srv-r12-07", ["name-front"]);
    p.items[0]!.template = "gibts-nicht@3";
    const ps = await svc.validateItems("srv-r12-07", p.items);
    expect(ps[0]).toMatchObject({ code: "template_invalid", kind: "name-front" });
  });
});

describe("Tagwerk – Satz, Vorschau, Status", () => {
  it("sendet genau einen Satz mit allen Etiketten in Plan-Reihenfolge, Ziel und gepinnter Vorlage", async () => {
    const p = await planFor("srv-r12-07");
    const { batch, existing } = await svc.print("srv-r12-07", p.items, "k1");
    expect(existing).toBe(false);
    expect(batch.id).toBe("bat_1");
    const [call] = hub.posts("/print/batch");
    expect(call!.headers["idempotency-key"]).toBe("k1");
    expect(call!.body.title).toBe("srv-r12-07");
    expect(call!.body.items).toHaveLength(12);
    expect(call!.body.items.map((i: { template: string }) => i.template).slice(0, 4)).toEqual([
      "server-name@1",
      "server-name@1",
      "platten-streifen@1",
      "oberseite@1",
    ]);
    expect(call!.body.items[0]).toMatchObject({
      target: "flach-50x25",
      policy: "hold",
      copies: 1,
      title: "srv-r12-07 · Name Vorderseite",
    });
    expect(hub.posts("/print/batch")).toHaveLength(1);
  });

  it("wiederholt man denselben Satz (Neustart nach Netzfehler), entsteht kein zweiter", async () => {
    const p = await planFor("srv-r12-07");
    const key = idempotencyKey("srv-r12-07", p.selected, p.items);
    const a = await svc.print("srv-r12-07", p.items, key);
    const b = await svc.print("srv-r12-07", p.items, key);
    expect(b.existing).toBe(true);
    expect(b.batch.id).toBe(a.batch.id);
    expect(hub.batches.size).toBe(1);
  });

  it("Idempotency-Key hängt von Server, Auswahl und Daten ab, nicht von der Reihenfolge der Auswahl", async () => {
    const p = await planFor("srv-r12-07");
    const k = idempotencyKey("srv-r12-07", ["a", "b"], p.items);
    expect(idempotencyKey("srv-r12-07", ["b", "a"], p.items)).toBe(k);
    expect(idempotencyKey("srv-r12-08", ["a", "b"], p.items)).not.toBe(k);
    const changed = structuredClone(p.items);
    changed[0]!.data = { ...changed[0]!.data, name: "anders" };
    expect(idempotencyKey("srv-r12-07", ["a", "b"], changed)).not.toBe(k);
    expect(k).toMatch(/^rl-srv-r12-07-[0-9a-f]{32}$/);
  });

  it("Vorschau schickt alle Einträge ohne Ziel an /render/batch?format=pdf", async () => {
    const p = await planFor("srv-r12-07", ["cables"]);
    const pdf = await svc.preview(p.items);
    expect(Buffer.from(pdf).toString().startsWith("%PDF")).toBe(true);
    const [call] = hub.posts("/render/batch");
    expect(call!.query.get("format")).toBe("pdf");
    expect(call!.body.items).toHaveLength(p.items.length);
    expect(call!.body.items[0]).not.toHaveProperty("target");
  });

  it("übersetzt 422 batch_invalid in Probleme je Etikett-Art", async () => {
    const p = await planFor("srv-r12-07");
    hub.rejectIndex = 3;
    const err = await svc.print("srv-r12-07", p.items, "k").catch((e) => e);
    expect(err).toBeInstanceOf(BatchInvalidError);
    const ps = batchInvalidToProblems("srv-r12-07", p.items, err);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ kind: "top", device: "srv-r12-07" });
    expect(ps[0]!.message).toMatch(/Eintrag 4/);
  });

  it("fragt den Fortschritt ab, bis der Satz fertig ist", async () => {
    const p = await planFor("srv-r12-07");
    const { batch } = await svc.print("srv-r12-07", p.items, "k");
    const seen: string[] = [];
    const done = await svc.waitForBatch(batch.id, { intervalMs: 1, onUpdate: (b) => seen.push(b.state) });
    expect(seen).toEqual(["active", "active", "completed"]);
    expect(done).toMatchObject({ state: "completed", labelsDone: 12 });
  });
});

describe("RackLabeler – alles oder nichts", () => {
  const app = () => new RackLabeler(config, sources(config), svc);

  it("druckt einen vollständigen Server als einen Satz", async () => {
    const r = await app().print("srv-r12-07");
    expect(r.batch?.id).toBe("bat_1");
    expect(r.prepared.printable).toBe(true);
    expect(hub.posts("/print/batch")).toHaveLength(1);
  });

  it("sendet bei fehlenden Quelldaten NICHTS (auch keine Vorschau)", async () => {
    const r = await app().print("srv-r03-02");
    expect(r.batch).toBeUndefined();
    expect(r.prepared.printable).toBe(false);
    expect(r.prepared.problems.map((p) => `${p.kind}: ${p.message}`)).toContain(
      "cable-flags: PSU2 hat kein Kabel in NetBox",
    );
    expect(hub.posts("/print/batch")).toHaveLength(0);
    expect(hub.posts("/render/batch")).toHaveLength(0);
    const pv = await app().preview("srv-r03-02");
    expect(pv.pdf).toBeUndefined();
    expect(hub.posts("/render/batch")).toHaveLength(0);
  });

  it("Auswahl 'nur Namen' geht auch bei einem sonst unvollständigen Server", async () => {
    const r = await app().print("srv-r03-02", { only: ["names"] });
    expect(r.batch).toBeDefined();
    expect(hub.posts("/print/batch")[0]!.body.items).toHaveLength(2);
  });

  it("unbekanntes Gerät: Quellfehler als Problem, kein Absturz, kein Druck", async () => {
    const r = await app().print("gibt-es-nicht");
    expect(r.prepared.problems[0]).toMatchObject({ code: "source_error" });
    expect(r.prepared.problems[0]!.message).toMatch(/nicht gefunden/);
    expect(hub.posts("/print/batch")).toHaveLength(0);
  });

  it("Vorlagenfehler aus Tagwerk verhindern den Druck", async () => {
    hub.schemas = { ...hub.schemas };
    delete hub.schemas["server-name"];
    const r = await app().print("srv-r12-07", { only: ["name-front"] });
    expect(r.batch).toBeUndefined();
    expect(r.prepared.problems[0]).toMatchObject({ code: "template_invalid" });
  });
});
