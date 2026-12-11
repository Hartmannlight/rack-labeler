// Erzeugt die Beispiel-Vorlagen (templates/*.tagwerk.json) im Tagwerk-Importformat `tagwerk.template/1`.
// Maße sind Platzhalter, bis der Nutzer gemessen hat (siehe docs/decisions.md, O-1…O-3).
// Aufruf: pnpm exec tsx scripts/build-templates.ts
import { mkdirSync, writeFileSync } from "node:fs";

type Doc = Record<string, unknown>;

const FONT = { family: "Inter", weight: 700 };
const exportedAt = "2026-12-11T00:00:00.000Z";

function file(id: string, name: string, description: string, tags: string[], document: Doc) {
  return {
    format: "tagwerk.template/1",
    exportedAt,
    template: { id, kind: "template", name, description, tags, version: 1 },
    document,
    components: [],
  };
}

const text = (id: string, content: string, extra: Doc = {}) => ({ id, type: "text", content, ...extra });
const grow = { grow: 1, shrink: 1, basis: 0 };

// 1) Server-Name: so groß wie möglich, optional eine kleine Zeile darunter (Rack/Höheneinheit)
const serverName = file(
  "server-name",
  "Server-Name",
  "Servername/-nummer, so groß wie möglich (Vorder-/Rückseite, Plattenschächte).",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Server-Name" },
    size: { mode: "flexible", designWidthMm: 50, designHeightMm: 25 },
    orientation: "any",
    fields: [
      { key: "name", label: "Servername", type: "text", required: true, sample: "srv-r12-07" },
      { key: "sub", label: "Zusatzzeile", type: "text", required: false, sample: "R12-U23" },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 1,
          layout: { mode: "flow", direction: "column", gap: 0.5, align: "stretch" },
          children: [
            text("name", "{{name}}", {
              style: { sizeMm: 10, font: FONT },
              fit: { mode: "both", minSizeMm: 2, maxSizeMm: 40 },
              alignH: "center",
              alignV: "middle",
              maxLines: 1,
              flex: grow,
            }),
            text("sub", "{{sub}}", {
              style: { sizeMm: 3 },
              alignH: "center",
              maxLines: 1,
              visibleWhen: { field: "sub", op: "notEmpty" },
            }),
          ],
        },
      },
    ],
  },
);

// 2) Platten-Streifen: je Schacht eine ZEILE (Schachtnummer links, Servername klein + Seriennummer groß rechts),
// zwischen den Zeilen waagerechte Schnittlinien. Ein Streifen für alle Schächte = möglichst wenige Schnitte.
// Maße sind Platzhalter (62 mm breit, 6 mm je Zeile bei 12 Schächten); Höhe richtet sich nach der Rolle.
const platten = file(
  "platten-streifen",
  "Platten-Streifen",
  "Alle Schächte eines Servers auf einem Streifen: je Zeile Schacht + Servername + Seriennummer, Schnittlinien dazwischen.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Platten-Streifen" },
    size: { mode: "flexible", designWidthMm: 62, designHeightMm: 72 },
    orientation: "portrait",
    fields: [
      { key: "name", label: "Servername", type: "text", required: true, sample: "srv-r12-07" },
      {
        key: "bays",
        label: "Schächte",
        type: "list",
        required: true,
        min: 1,
        max: 24,
        itemFields: [
          { key: "bay", label: "Schacht", type: "text", required: true, sample: "0" },
          { key: "serial", label: "Seriennummer", type: "text", required: false, sample: "WD-WCC4N1234567" },
        ],
        sample: [
          { bay: "0", serial: "WD-WCC4N1234567" },
          { bay: "1", serial: "WD-WCC4N7654321" },
          { bay: "2", serial: "ZA1B2C3D" },
        ],
      },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 0.5,
          layout: {
            mode: "flow",
            direction: "column",
            gap: 0,
            align: "stretch",
            dividers: { widthMm: 0.3, role: "cut" },
          },
          repeat: { field: "bays" },
          children: [
            {
              id: "cell",
              type: "frame",
              padding: 0.6,
              flex: grow,
              layout: { mode: "flow", direction: "row", gap: 1.5, align: "stretch" },
              children: [
                text("bay", "{{item.bay}}", {
                  style: { sizeMm: 5, font: FONT },
                  fit: { mode: "both", minSizeMm: 1.5, maxSizeMm: 8 },
                  alignH: "center",
                  alignV: "middle",
                  maxLines: 1,
                  flex: { minWidth: 7, maxWidth: 7, shrink: 0 },
                }),
                {
                  id: "col",
                  type: "frame",
                  flex: grow,
                  layout: { mode: "flow", direction: "column", gap: 0.2, align: "stretch" },
                  children: [
                    text("name", "{{name}}", {
                      style: { sizeMm: 1.8 },
                      fit: { mode: "shrink", minSizeMm: 1.2 },
                      maxLines: 1,
                    }),
                    text("serial", "{{item.serial}}", {
                      style: { sizeMm: 4, font: FONT },
                      fit: { mode: "both", minSizeMm: 1.2, maxSizeMm: 6 },
                      alignV: "middle",
                      maxLines: 1,
                      flex: grow,
                    }),
                  ],
                },
              ],
            },
          ],
        },
      },
    ],
  },
);

// 3) Kabelfähnchen: zwei Zeilen "von → nach", beide Seiten der Fahne gleich
const fahne = file(
  "kabelfahne",
  "Kabelfahne",
  "Kabelfähnchen: Gegenstelle und eigener Port, so groß wie möglich. Kabeldurchmesser ist ein Platzhalter.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Kabelfahne" },
    size: { mode: "flexible", designWidthMm: 60, designHeightMm: 12 },
    orientation: "landscape",
    fields: [
      { key: "near", label: "Dieses Ende", type: "text", required: true, sample: "srv-r12-07 PSU1" },
      { key: "far", label: "Anderes Ende", type: "text", required: true, sample: "PDU-R12-A A7" },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 0,
          layout: { mode: "flow", direction: "row" },
          children: [
            {
              id: "flag",
              type: "cableFlag",
              cableDiameterMm: 6,
              flex: grow,
              face: {
                id: "face",
                type: "frame",
                padding: 0.8,
                layout: { mode: "flow", direction: "column", gap: 0.4, align: "stretch" },
                children: [
                  text("near", "{{near}}", {
                    style: { sizeMm: 4, font: FONT },
                    fit: { mode: "both", minSizeMm: 1.5, maxSizeMm: 8 },
                    maxLines: 1,
                    flex: grow,
                  }),
                  text("far", "→ {{far}}", {
                    style: { sizeMm: 4 },
                    fit: { mode: "both", minSizeMm: 1.5, maxSizeMm: 8 },
                    maxLines: 1,
                    flex: grow,
                  }),
                ],
              },
            },
          ],
        },
      },
    ],
  },
);

// 4) Steckersammler: mehrere kleine Beschriftungen (QSFP, Kaltgerät) auf einem Etikett, Schnittlinien dazwischen.
const sammel = file(
  "stecker-sammel",
  "Stecker-Sammeletikett",
  "Mehrere Steckerbeschriftungen nebeneinander auf einem Etikett, mit Schnittlinien; ein Rand bleibt als Abziehkante frei.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Stecker-Sammeletikett" },
    size: { mode: "flexible", designWidthMm: 80, designHeightMm: 10 },
    orientation: "landscape",
    fields: [
      {
        key: "flags",
        label: "Teile",
        type: "list",
        required: true,
        min: 1,
        max: 12,
        itemFields: [
          { key: "near", label: "Dieses Ende", type: "text", required: true, sample: "srv-r12-07 QSFP1" },
          { key: "far", label: "Anderes Ende", type: "text", required: true, sample: "sw-r12-01 Eth1/23" },
        ],
        sample: [
          { near: "srv-r12-07 QSFP1", far: "sw-r12-01 Eth1/23" },
          { near: "srv-r12-07 QSFP2", far: "sw-r12-01 Eth1/24" },
        ],
      },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: [0.5, 0.5, 0.5, 0.5],
          layout: { mode: "flow", direction: "row", gap: 0, align: "stretch", dividers: { widthMm: 0.3, role: "cut" } },
          repeat: { field: "flags" },
          children: [
            {
              id: "cell",
              type: "frame",
              padding: 0.6,
              flex: grow,
              layout: { mode: "flow", direction: "column", gap: 0.3, align: "stretch" },
              children: [
                text("near", "{{item.near}}", {
                  style: { sizeMm: 3, font: FONT },
                  fit: { mode: "both", minSizeMm: 1.2, maxSizeMm: 6 },
                  maxLines: 1,
                  alignH: "center",
                  flex: grow,
                }),
                text("far", "{{item.far}}", {
                  style: { sizeMm: 3 },
                  fit: { mode: "both", minSizeMm: 1.2, maxSizeMm: 6 },
                  maxLines: 1,
                  alignH: "center",
                  flex: grow,
                }),
              ],
            },
          ],
        },
      },
    ],
  },
);

// 5) Flaches Steckeretikett in fester Größe (winzige Etiketten: keine stille Skalierung)
const flach = file(
  "stecker-flach",
  "Stecker flach",
  "Ein flaches Steckeretikett in fester Größe (Platzhalter 30 × 8 mm): eigener Port oben, Gegenstelle darunter.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Stecker flach" },
    size: { mode: "fixed", widthMm: 30, heightMm: 8 },
    orientation: "landscape",
    fields: [
      { key: "near", label: "Dieses Ende", type: "text", required: true, sample: "QSFP1" },
      { key: "far", label: "Anderes Ende", type: "text", required: true, sample: "sw-r12-01 Eth1/23" },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 0.5,
          layout: { mode: "flow", direction: "column", gap: 0.3, align: "stretch" },
          children: [
            text("near", "{{near}}", {
              style: { sizeMm: 4, font: FONT },
              fit: { mode: "both", minSizeMm: 1.2, maxSizeMm: 6 },
              maxLines: 1,
              alignH: "center",
              flex: grow,
            }),
            text("far", "{{far}}", {
              style: { sizeMm: 3 },
              fit: { mode: "both", minSizeMm: 1.2, maxSizeMm: 5 },
              maxLines: 1,
              alignH: "center",
              flex: grow,
            }),
          ],
        },
      },
    ],
  },
);

// 6) Oberseite: großes Etikett mit Snipe-IT-ID, QR und Grunddaten
const row = (id: string, label: string, key: string) =>
  text(id, `${label}: {{${key}}}`, {
    style: { sizeMm: 3.2 },
    fit: { mode: "shrink", minSizeMm: 1.8 },
    maxLines: 1,
    visibleWhen: { field: key, op: "notEmpty" },
  });
const oben = file(
  "oberseite",
  "Server-Oberseite",
  "Großes Etikett für die Oberseite: Snipe-IT-ID groß, QR-Code zum Asset, Name, Modell, Seriennummer, Rack.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Server-Oberseite" },
    size: { mode: "flexible", designWidthMm: 100, designHeightMm: 50 },
    orientation: "landscape",
    fields: [
      { key: "tag", label: "Snipe-IT-ID (Asset-Tag)", type: "text", required: true, sample: "INV-004711" },
      { key: "name", label: "Servername", type: "text", required: true, sample: "srv-r12-07" },
      {
        key: "url",
        label: "QR-Inhalt (Asset-URL)",
        type: "text",
        required: true,
        sample: "https://snipeit.example.lan/hardware/77",
      },
      { key: "model", label: "Modell", type: "text", required: false, sample: "PowerEdge R750" },
      { key: "serial", label: "Seriennummer", type: "text", required: false, sample: "7XK2M93" },
      { key: "rack", label: "Rack/Position", type: "text", required: false, sample: "R12-U23" },
      { key: "purchased", label: "Kaufdatum", type: "text", required: false, sample: "2024-03-18" },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 2,
          layout: { mode: "flow", direction: "row", gap: 2, align: "stretch" },
          children: [
            { id: "qr", type: "barcode", symbology: "qr", value: "{{url}}", flex: { aspectRatio: 1, shrink: 0 } },
            {
              id: "col",
              type: "frame",
              flex: grow,
              layout: { mode: "flow", direction: "column", gap: 1, align: "stretch" },
              children: [
                text("tag", "{{tag}}", {
                  style: { sizeMm: 14, font: { family: "Inter", weight: 800 } },
                  fit: { mode: "both", minSizeMm: 4, maxSizeMm: 20 },
                  maxLines: 1,
                  flex: { grow: 3, shrink: 1, basis: 0 },
                }),
                text("name", "{{name}}", {
                  style: { sizeMm: 6, font: FONT },
                  fit: { mode: "both", minSizeMm: 2, maxSizeMm: 10 },
                  maxLines: 1,
                  flex: grow,
                }),
                row("model", "Modell", "model"),
                row("serial", "S/N", "serial"),
                row("rack", "Rack", "rack"),
                row("purchased", "Gekauft", "purchased"),
              ],
            },
          ],
        },
      },
    ],
  },
);

// ---------------------------------------------------------------------------------------------------------------
// Ein-Format-Satz: ALLES auf 70 × 50 mm (ein Drucker, eine eingelegte Rolle). Kleine Teile werden gesammelt auf ein
// Etikett gesetzt und an den Schnittlinien von Hand getrennt (`combine` in der Konfiguration bestimmt, wie viele).
// ---------------------------------------------------------------------------------------------------------------
const SIZE_70x50 = { mode: "fixed", widthMm: 70, heightMm: 50 };

// 7) Sammeletikett: n Zeilen übereinander (Teil = eigenes Ende groß, Gegenstelle darunter), waagerechte Schnittlinien.
// Die Zeilenhöhe ergibt sich aus der Teilezahl (50 mm / n); die Schrift füllt die Zeile.
const sammel70 = file(
  "sammel-70x50",
  "Sammeletikett 70×50",
  "70 × 50 mm: bis zu 12 Teile (Kabelfähnchen, Stecker, Namen) übereinander mit Schnittlinien; je Teil eigenes Ende groß, Gegenstelle darunter.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Sammeletikett 70×50" },
    size: SIZE_70x50,
    orientation: "landscape",
    fields: [
      {
        key: "parts",
        label: "Teile",
        type: "list",
        required: true,
        min: 1,
        max: 12,
        itemFields: [
          { key: "near", label: "Dieses Ende / Name", type: "text", required: true, sample: "srv-r12-07 QSFP1" },
          {
            key: "far",
            label: "Anderes Ende / Zusatz",
            type: "text",
            required: false,
            sample: "sw-r12-bottom Port 48",
          },
        ],
        sample: [
          { near: "srv-r12-07 QSFP1", far: "sw-r12-bottom Port 48" },
          { near: "srv-r12-07 QSFP2", far: "sw-r12-top Port 48" },
          { near: "srv-r12-07 SFP1", far: "sw-r12-bottom Port 8" },
          { near: "srv-r12-07 PSU1", far: "pdu-r12-a C1" },
        ],
      },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 1,
          layout: {
            mode: "flow",
            direction: "column",
            gap: 0,
            align: "stretch",
            dividers: { widthMm: 0.3, role: "cut" },
          },
          repeat: { field: "parts" },
          children: [
            {
              id: "cell",
              type: "frame",
              padding: 0.8,
              flex: grow,
              layout: { mode: "flow", direction: "column", gap: 0.4, align: "stretch" },
              children: [
                text("near", "{{item.near}}", {
                  style: { sizeMm: 8, font: FONT },
                  fit: { mode: "both", minSizeMm: 2, maxSizeMm: 22 },
                  maxLines: 1,
                  alignH: "center",
                  alignV: "middle",
                  flex: { grow: 3, shrink: 1, basis: 0 },
                }),
                text("far", "{{item.far}}", {
                  style: { sizeMm: 5 },
                  fit: { mode: "both", minSizeMm: 1.8, maxSizeMm: 12 },
                  maxLines: 1,
                  alignH: "center",
                  alignV: "middle",
                  flex: { grow: 2, shrink: 1, basis: 0 },
                }),
              ],
            },
          ],
        },
      },
    ],
  },
);

// 8) Plattenzeilen 70 × 50: je Schacht eine Zeile (Schachtnummer, Servername klein, Seriennummer groß)
const platten70 = file(
  "platten-70x50",
  "Plattenzeilen 70×50",
  "70 × 50 mm: bis zu 12 Schächte, je Zeile Schacht + Servername + Seriennummer, Schnittlinien dazwischen.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Plattenzeilen 70×50" },
    size: SIZE_70x50,
    orientation: "landscape",
    fields: [
      { key: "name", label: "Servername", type: "text", required: true, sample: "srv-r12-07" },
      {
        key: "bays",
        label: "Schächte",
        type: "list",
        required: true,
        min: 1,
        max: 12,
        itemFields: [
          { key: "bay", label: "Schacht", type: "text", required: true, sample: "0" },
          { key: "serial", label: "Seriennummer", type: "text", required: false, sample: "WD-WCC4N1234567" },
        ],
        sample: [
          { bay: "0", serial: "WD-WCC4N1234567" },
          { bay: "1", serial: "WD-WCC4N7654321" },
          { bay: "2", serial: "ZA1B2C3D" },
          { bay: "3", serial: "ZA1B2C3E" },
        ],
      },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 1,
          layout: {
            mode: "flow",
            direction: "column",
            gap: 0,
            align: "stretch",
            dividers: { widthMm: 0.3, role: "cut" },
          },
          repeat: { field: "bays" },
          children: [
            {
              id: "cell",
              type: "frame",
              padding: 0.6,
              flex: grow,
              layout: { mode: "flow", direction: "row", gap: 2, align: "stretch" },
              children: [
                text("bay", "{{item.bay}}", {
                  style: { sizeMm: 8, font: FONT },
                  fit: { mode: "both", minSizeMm: 2, maxSizeMm: 16 },
                  alignH: "center",
                  alignV: "middle",
                  maxLines: 1,
                  flex: { minWidth: 10, maxWidth: 10, shrink: 0 },
                }),
                {
                  id: "col",
                  type: "frame",
                  flex: grow,
                  layout: { mode: "flow", direction: "column", gap: 0.2, align: "stretch" },
                  children: [
                    text("name", "{{name}}", {
                      style: { sizeMm: 2.4 },
                      fit: { mode: "shrink", minSizeMm: 1.4 },
                      maxLines: 1,
                    }),
                    text("serial", "{{item.serial}}", {
                      style: { sizeMm: 7, font: FONT },
                      fit: { mode: "both", minSizeMm: 1.6, maxSizeMm: 14 },
                      alignV: "middle",
                      maxLines: 1,
                      flex: grow,
                    }),
                  ],
                },
              ],
            },
          ],
        },
      },
    ],
  },
);

// 9) Oberseite 70 × 50: Snipe-IT-ID groß über die ganze Breite, darunter QR und Daten
const oben70 = file(
  "oberseite-70x50",
  "Server-Oberseite 70×50",
  "70 × 50 mm: Snipe-IT-ID groß, darunter QR-Code zum Asset und Name, Modell, Seriennummer, Rack.",
  ["rack-labeler"],
  {
    format: "tagwerk.label/1",
    meta: { name: "Server-Oberseite 70×50" },
    size: SIZE_70x50,
    orientation: "landscape",
    fields: [
      { key: "tag", label: "Snipe-IT-ID (Asset-Tag)", type: "text", required: true, sample: "INV-004711" },
      { key: "name", label: "Servername", type: "text", required: true, sample: "srv-r12-07" },
      {
        key: "url",
        label: "QR-Inhalt (Asset-URL)",
        type: "text",
        required: true,
        sample: "https://snipeit.example.lan/hardware/77",
      },
      { key: "model", label: "Modell", type: "text", required: false, sample: "PowerEdge R750" },
      { key: "serial", label: "Seriennummer", type: "text", required: false, sample: "7XK2M93" },
      { key: "rack", label: "Rack/Position", type: "text", required: false, sample: "R12-U23" },
      { key: "purchased", label: "Kaufdatum", type: "text", required: false, sample: "2024-03-18" },
    ],
    pages: [
      {
        id: "p1",
        root: {
          id: "root",
          type: "frame",
          padding: 1.5,
          layout: { mode: "flow", direction: "column", gap: 1, align: "stretch" },
          children: [
            text("tag", "{{tag}}", {
              style: { sizeMm: 14, font: { family: "Inter", weight: 800 } },
              fit: { mode: "both", minSizeMm: 4, maxSizeMm: 20 },
              maxLines: 1,
              alignH: "center",
              alignV: "middle",
              flex: { grow: 3, shrink: 1, basis: 0 },
            }),
            {
              id: "lower",
              type: "frame",
              flex: { grow: 5, shrink: 1, basis: 0 },
              layout: { mode: "flow", direction: "row", gap: 2, align: "stretch" },
              children: [
                { id: "qr", type: "barcode", symbology: "qr", value: "{{url}}", flex: { aspectRatio: 1, shrink: 0 } },
                {
                  id: "col",
                  type: "frame",
                  flex: grow,
                  layout: { mode: "flow", direction: "column", gap: 0.6, align: "stretch" },
                  children: [
                    text("name", "{{name}}", {
                      style: { sizeMm: 6, font: FONT },
                      fit: { mode: "both", minSizeMm: 2, maxSizeMm: 9 },
                      maxLines: 1,
                      flex: grow,
                    }),
                    row("model", "Modell", "model"),
                    row("serial", "S/N", "serial"),
                    row("rack", "Rack", "rack"),
                    row("purchased", "Gekauft", "purchased"),
                  ],
                },
              ],
            },
          ],
        },
      },
    ],
  },
);

mkdirSync("templates", { recursive: true });
for (const f of [serverName, platten, fahne, sammel, flach, oben, sammel70, platten70, oben70]) {
  writeFileSync(`templates/${f.template.id}.tagwerk.json`, JSON.stringify(f, null, 2) + "\n");
  console.log(`templates/${f.template.id}.tagwerk.json`);
}
