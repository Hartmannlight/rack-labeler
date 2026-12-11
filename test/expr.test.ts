import { describe, expect, it } from "vitest";
import { evalExpr, evalTemplate, ExpressionError, MissingValueError } from "../src/plan/expr.ts";

const scope = { device: { name: "srv-1", rack: "R12", position: 23, empty: "" }, list: [{ a: 1 }], none: null };

describe("Ausdrücke", () => {
  it("setzt Pfade ein und behält bei einem einzelnen Platzhalter den Typ", () => {
    expect(evalTemplate("{{device.name}}", scope)).toBe("srv-1");
    expect(evalTemplate("{{device.position}}", scope)).toBe(23);
    expect(evalTemplate("{{list}}", scope)).toEqual([{ a: 1 }]);
    expect(evalTemplate("{{device.rack}}-U{{device.position}}", scope)).toBe("R12-U23");
  });

  it("wendet Filter an, auch mit | in Zeichenketten", () => {
    expect(evalTemplate("{{device.name | upper}}", scope)).toBe("SRV-1");
    expect(evalTemplate("{{device.position | pad(4, '0')}}", scope)).toBe("0023");
    expect(evalTemplate("{{device.name | prefix('a|b ') | suffix('!')}}", scope)).toBe("a|b srv-1!");
    expect(evalTemplate('{{device.name | replace("-", "_")}}', scope)).toBe("srv_1");
    expect(evalTemplate("{{device.name | truncate(4, '…')}}", scope)).toBe("srv…");
    expect(evalTemplate("{{device.position | number(1)}}", scope)).toBe("23.0");
  });

  it("meldet fehlende Werte mit dem Pfad", () => {
    for (const t of ["{{device.serial}}", "{{device.empty}}", "{{none}}", "{{nope.x}}"]) {
      expect(() => evalTemplate(t, scope)).toThrow(MissingValueError);
    }
    try {
      evalTemplate("U{{device.serial}}", scope);
    } catch (e) {
      expect((e as MissingValueError).path).toBe("device.serial");
    }
  });

  it("default fängt fehlende Werte ab, auch zu leerem Text", () => {
    expect(evalTemplate("{{device.serial | default('–')}}", scope)).toBe("–");
    expect(evalTemplate("{{device.serial | default('')}}", scope)).toBe("");
    expect(evalTemplate("{{device.name | default('x')}}", scope)).toBe("srv-1");
  });

  it("prefix/suffix lassen leere Werte leer (und damit fehlend)", () => {
    expect(() => evalTemplate("{{device.serial | prefix('S/N ')}}", scope)).toThrow(MissingValueError);
  });

  it("lehnt unbekannte Filter und kaputte Syntax ab", () => {
    expect(() => evalExpr("device.name | wat", scope)).toThrow(ExpressionError);
    expect(() => evalExpr("device name", scope)).toThrow(ExpressionError);
    expect(() => evalExpr("device.name | prefix('x", scope)).toThrow(ExpressionError);
  });

  it("liest Listenelemente per Index", () => {
    expect(evalTemplate("{{list.0.a}}", scope)).toBe(1);
  });
});
