// Steckerfamilie aus dem NetBox-Typ eines Ports. Die Bauform entscheidet, welche Vorlage (Größe/Format) passt.

export interface ConnectorInfo {
  /** Feine Bauform: rj45, sfp, sfp+, sfp28, sfp56, qsfp+, qsfp28, qsfp56, qsfp-dd, osfp, c13, c14, … oder "other" */
  connector: string;
  /** Grobe Bauform: rj45, sfp, qsfp, power, console, other */
  form: string;
}

const OTHER: ConnectorInfo = { connector: "other", form: "other" };

/** @param type NetBox-`type.value` eines Interfaces (z. B. "100gbase-x-qsfp28") oder Power-Ports/-Outlets ("iec-60320-c14") */
export function connectorOf(type: string | null | undefined, objectType = "dcim.interface"): ConnectorInfo {
  if (!type) return OTHER;
  const t = type.toLowerCase();
  if (objectType.startsWith("dcim.power")) {
    const m = /(?:^|[-_])(c\d+[a-z]?)$/.exec(t) ?? /iec-60320-(c\d+[a-z]?)/.exec(t);
    return { connector: m?.[1] ?? t, form: "power" };
  }
  if (objectType.startsWith("dcim.console")) return { connector: t, form: "console" };
  if (/qsfp-?dd/.test(t)) return { connector: "qsfp-dd", form: "qsfp" };
  if (/qsfp56/.test(t)) return { connector: "qsfp56", form: "qsfp" };
  if (/qsfp28/.test(t)) return { connector: "qsfp28", form: "qsfp" };
  if (/qsfpp|qsfp\+/.test(t)) return { connector: "qsfp+", form: "qsfp" };
  if (/qsfp/.test(t)) return { connector: "qsfp", form: "qsfp" };
  if (/osfp/.test(t)) return { connector: "osfp", form: "other" };
  if (/sfp56/.test(t)) return { connector: "sfp56", form: "sfp" };
  if (/sfp28/.test(t)) return { connector: "sfp28", form: "sfp" };
  if (/sfpp|sfp\+/.test(t)) return { connector: "sfp+", form: "sfp" };
  if (/sfp/.test(t)) return { connector: "sfp", form: "sfp" };
  if (/base-t/.test(t) || /rj45/.test(t)) return { connector: "rj45", form: "rj45" };
  return OTHER;
}
