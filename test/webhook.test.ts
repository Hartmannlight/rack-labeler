import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ProgressStore, signPayload, verifySignature } from "../src/tagwerk/webhook.ts";

const secret = "whsec_test";
const body = JSON.stringify({
  id: "evt_1",
  type: "batch.completed",
  data: { id: "bat_1", state: "completed", labelCount: 3, labelsDone: 3 },
});

describe("Webhook-Signatur", () => {
  it("akzeptiert eine gültige Signatur (Format wie in der Tagwerk-Doku)", () => {
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(verifySignature(`t=${t},v1=${v1}`, body, secret)).toBe(true);
    expect(verifySignature(signPayload(secret, body), body, secret)).toBe(true);
  });

  it("lehnt veränderten Body, falsches Secret, alte Zeit und kaputten Header ab", () => {
    const good = signPayload(secret, body);
    expect(verifySignature(good, body + " ", secret)).toBe(false);
    expect(verifySignature(good, body, "whsec_anders")).toBe(false);
    expect(verifySignature(signPayload(secret, body, Date.now() - 10 * 60_000), body, secret)).toBe(false);
    expect(verifySignature("müll", body, secret)).toBe(false);
    expect(verifySignature(undefined, body, secret)).toBe(false);
    expect(verifySignature("t=1,v1=zz", body, secret)).toBe(false);
    expect(verifySignature(`t=${Math.floor(Date.now() / 1000)},v1=ab`, body, secret)).toBe(false);
  });
});

describe("ProgressStore", () => {
  it("übernimmt batch.completed und dedupliziert Wiederholungen", () => {
    const s = new ProgressStore();
    const seen: string[] = [];
    s.onChange((p) => seen.push(p.state));
    const ev = {
      id: "evt_1",
      type: "batch.completed",
      data: { id: "bat_1", state: "completed", labelCount: 3, labelsDone: 3 },
    };
    expect(s.apply(ev)).toBe(true);
    expect(s.apply(ev)).toBe(false);
    expect(s.get("bat_1")).toMatchObject({ state: "completed", labelsDone: 3 });
    expect(seen).toEqual(["completed"]);
  });
});
