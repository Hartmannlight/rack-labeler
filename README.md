# Rack-Labeler

Beschriftung von Server-Racks aus **NetBox** und **Snipe-IT** über den Etikettendruck-Hub **Tagwerk**.

Man wählt Server aus (Web-Oberfläche oder CLI). Der Rack-Labeler

1. liest aus NetBox Gerät, Gerätetyp, Rack/Höheneinheit, Interfaces, Power-Ports und **Kabel mit beiden Enden**,
2. liest aus Snipe-IT Asset-Tag, Grunddaten und die **Seriennummern der Platten je Schacht**,
3. schlägt in **seiner Konfiguration** nach, welche Etiketten der Gerätetyp braucht (Vorlage, Ziel, Datenzuordnung,
   was auf ein Etikett zusammengelegt wird),
4. zeigt vorher eine **PDF-Vorschau des ganzen Satzes** und legt dann **pro Server genau einen Satz** in Tagwerk an
   (`POST /api/v1/print/batch`), alles oder nichts,
5. meldet den Fortschritt (Webhook `batch.completed` oder Abfrage `GET /api/v1/batches/{id}`).

Gestaltet werden die Etiketten im Tagwerk-Designer. Der Rack-Labeler liefert nur Daten und entscheidet, was in welcher
Reihenfolge gedruckt wird. Er greift auf NetBox und Snipe-IT **nur lesend** zu.

```
NetBox ─┐                                    ┌─ PDF-Vorschau  (POST /render/batch?format=pdf)
        ├─► collect ─► plan (rein) ─► prüfen ┤
Snipe-IT┘                       ▲            └─ Satz drucken  (POST /print/batch, Idempotency-Key)
                      Konfiguration (YAML)
```

## Voraussetzungen

- **Node ≥ 24** und **pnpm 10** (`corepack enable` oder `corepack pnpm …`).
- Lesezugriff auf das **private** Repository `Hartmannlight/Tagwerk`: `@tagwerk/api-client` kommt als Git-Abhängigkeit
  (gepinnt auf Commit `a44ff68`, Unterordner `packages/api-client`). In `package.json` steht die HTTPS-Form; sie nutzt
  die Git-Anmeldung der Maschine (z. B. `gh auth login` mit eingerichtetem Credential-Helper). Mit SSH-Schlüssel stattdessen
  `git+ssh://git@github.com/Hartmannlight/Tagwerk.git#a44ff68c37ef4ad98cb72d0de143932a180965e0&path:/packages/api-client`.
  Für CI: Deploy-Key oder Token als `git+https://<token>@github.com/…` – den Token **nie** committen.
- Ein Tagwerk-Hub (Version ab Commit `a44ff68`, d. h. mit Sätzen, Listen und Schnittlinien).

> Der Tagwerk-Client liefert TypeScript-Quellen aus `node_modules`, die Node nicht selbst „strippt“. Deshalb läuft der
> Rack-Labeler über `tsx` (Abhängigkeit; `bin/rack-labeler.mjs` und die pnpm-Skripte starten damit).

## Einrichtung

```powershell
corepack pnpm install
Copy-Item .env.example .env                    # Zugangsdaten eintragen, nie committen
Copy-Item examples/rack-labeler.config.example.yaml rack-labeler.config.yaml   # anpassen
corepack pnpm cli check-config
```

### Zugangsdaten

Nur über Umgebungsvariablen (`.env` wird beim Start gelesen) oder `NAME_FILE` (Docker-/Kubernetes-Secrets). Nie in der
Konfiguration, in Tests oder Logs. Die Namen stehen in `.env.example`:

| Variable                    | Zweck                                                                             |
| --------------------------- | --------------------------------------------------------------------------------- |
| `TAGWERK_TOKEN`             | API-Schlüssel des Rack-Labelers                                                   |
| `TAGWERK_WEBHOOK_SECRET`    | Geheimnis des Tagwerk-Webhooks (nur `serve`)                                      |
| `NETBOX_TOKEN`              | NetBox-API-Token mit **Lese**rechten auf `dcim`                                   |
| `SNIPEIT_TOKEN`             | Snipe-IT-API-Schlüssel (nur lesen)                                                |
| `RACK_LABELER_ACCESS_TOKEN` | Zugriffsschutz der Oberfläche; Pflicht, wenn nicht auf `127.0.0.1` gelauscht wird |

### Rechte des Tagwerk-API-Schlüssels

Studio → Integrationen → API-Schlüssel: Scopes **`print`**, **`render`**, **`templates:read`** – mehr nicht.
Empfohlen: **„Jeder Druck muss im Studio bestätigt werden“** einschalten. Dann wartet jeder Satz im Studio unter
_Aufträge → Sätze_ auf Freigabe (Zustand `held`, Grund `needs_confirmation`); erst dort wird gedruckt.
Der Schlüssel kann auf bestimmte Ziele beschränkt werden.

### Tagwerk vorbereiten

1. **Vorlagen** importieren: `templates/*.tagwerk.json` (Beispiele für Server-Name, Platten-Streifen, Kabelfahne,
   Steckersammler, flaches Stecker-Etikett, Oberseite) im Studio über _Vorlagen → Import_ oder
   `POST /api/v1/templates/import`. Die Maße sind **Platzhalter**, bis gemessen wurde; im Designer anpassen und die neue
   Version in der Konfiguration pinnen (`kabelfahne@2`).
2. **Ziele** anlegen (Studio → Integrationen → Ziele): ein Ziel ist eine benannte Gruppe von Druckern plus Medienprofil
   (z. B. `fahne-12mm`). Die Slugs stehen in der Konfiguration bei `target`. Tagwerk wählt den Drucker, in dem die passende
   Rolle liegt.
3. Optional **Webhook** (Ereignisse `batch.created`, `batch.completed`, `job.updated`) auf
   `http://<rack-labeler>:8787/webhooks/tagwerk`; das angezeigte Secret als `TAGWERK_WEBHOOK_SECRET` eintragen.
   Ohne Webhook fragt die Oberfläche den Fortschritt ab.

## Benutzung

```powershell
corepack pnpm cli search srv                                   # Geräte suchen
corepack pnpm cli plan  --device srv-r12-07                    # Plan + Quelldaten-Probleme, ohne Tagwerk-Druck
corepack pnpm cli print --device srv-r12-07 --dry-run          # PDF-Vorschau des ganzen Satzes nach out/srv-r12-07.pdf
corepack pnpm cli print --device srv-r12-07                    # genau ein Satz in Tagwerk
corepack pnpm cli print --device srv-r12-07 --only cables,disks            # nur Kabel und Platten
corepack pnpm cli print --device srv-r12-07 --exclude plugs --wait         # ohne Stecker, auf Abschluss warten
corepack pnpm cli print --device srv-r12-07,srv-r12-08 --skip-broken       # mehrere Server, je einer ein Satz
corepack pnpm cli status bat_… --wait
corepack pnpm serve                                            # Web-Oberfläche auf http://127.0.0.1:8787
```

Auch direkt: `node bin/rack-labeler.mjs print --device …`. Mit `--config` bzw. `RACK_LABELER_CONFIG` eine andere
Konfiguration wählen, `--json` für maschinenlesbare Ausgabe.

**Exit-Codes:** `0` in Ordnung · `1` Quelldaten unvollständig, nichts gedruckt · `2` Aufruf-, Konfigurations- oder Netzfehler.

**Alles oder nichts:** Fehlen Daten (`PSU2 hat kein Kabel in NetBox`, kein Snipe-IT-Asset, Platte ohne Schachtangabe,
Vorlage unbekannt, Pflichtfeld der Vorlage leer, …), meldet das Tool sie **je Server und Etikett-Art** und sendet nichts
– weder Satz noch Vorschau. Bei mehreren Servern wird ebenfalls nichts gedruckt, solange einer unvollständig ist
(`--skip-broken` druckt die vollständigen und meldet die übrigen). Eine Auswahl (`--only`) prüft nur die gewählten Arten.

**Idempotenz:** Der `Idempotency-Key` besteht aus Server, Auswahl und Hash der Daten. Wiederholt man denselben Druck
(Neustart nach Netzfehler), liefert Tagwerk den vorhandenen Satz zurück (`Satz bestand bereits`). Ändern sich Daten,
entsteht ein neuer Satz. Bewusstes Nachdrucken: Web-Oberfläche „Nachdruck“ bzw. `POST /api/v1/batches/{id}/reprint`.

### Web-Oberfläche

Server suchen und anklicken, je Server die Etikett-Arten abhaken, Plan und Probleme ansehen, **Vorschau (PDF)**,
**Drucken** (Rückfrage), Fortschrittsbalken. Standardmäßig nur auf `127.0.0.1`. Für das Netz
`--host 0.0.0.0` und zwingend `RACK_LABELER_ACCESS_TOKEN` setzen; die Oberfläche fragt dann nach dem Token. Der Dienst
gehört hinter einen TLS-Proxy, wenn er über das Netz erreichbar ist.

## Konfiguration

Eine YAML-Datei, mit zod geprüft (Fehler nennen den Pfad, unbekannte Schlüssel werden abgelehnt). Das **kommentierte
Beispiel** `examples/rack-labeler.config.example.yaml` ist die Referenz; hier der Aufbau.

```yaml
tagwerk: { url, tokenEnv, policy: hold, confirmWarnings: false }
netbox: { url, tokenEnv }
snipeit: { url, tokenEnv, lookup: [assetTag, serial], disks: { … } }
deviceTypes:
  dell-r750: # NetBox device_type slug
    bays: { count: 12, first: 0 } # Plattenschächte
    labels:
      - kind: cable-flags # frei benannt, eindeutig je Gerätetyp
        groups: [cables] # für --only/--exclude (kind selbst ist auch auswählbar)
        template: kabelfahne@1 # GEPINNT; ungepinnte Angaben lehnt die Konfiguration ab
        target: fahne-12mm # Tagwerk-Ziel (Drucker + Rolle)
        copies: 1
        policy: hold # hold | fit | fill | ignore (Standard aus tagwerk.policy)
        optional: false # true: bei fehlenden Daten überspringen statt den Satz zu verhindern
        when: "{{asset.tag}}" # Art nur drucken, wenn der Ausdruck einen Wert liefert
        forEach: { source: cables, ports: [PSU1, PSU2, IPMI], ends: both, endOrder: byCable }
        combine: { field: flags, perLabel: 4, itemData: { … } } # mehrere Teile auf ein Etikett (siehe unten)
        data: { near: "{{cable.near.text}}", far: "{{cable.far.text}}" }
```

**Datenzuordnung.** `data`-Werte sind Texte mit `{{ausdruck}}`. Ein einzelner Platzhalter behält den Typ (Listen!);
`{ each: bays, map: { bay: "{{item.bay}}", … } }` baut Listenfelder. Fehlende Werte sind ein Fehler, außer
`default('…')` fängt sie ab (auch `default('')` für bewusst leere Felder). Variablen: `device.*`, `asset.*`, `disks`,
`bays`, `cables`, in `forEach`-Arten `cable.*` bzw. `disk.*`, `item`, `index`, `count`, `today`; Filter `upper lower trim
default prefix suffix pad truncate slice replace number join first length`. Die vollständige Liste steht im Kopf der
Beispielkonfiguration.

**Kabel und Enden.** `forEach: { source: cables }` wählt Kabel nach Portnamen: `ports` (jeder muss ein Kabel haben,
sonst Fehler), `optionalPorts`, `portMatch` (Regex) mit `min`, `category` (`power|network|console`). `ends` bestimmt, an
welchem Ende beschriftet wird: `here` (Server), `there` (Gegenstelle, z. B. Switch/PDU) oder `both`. `cable.near` ist
das Ende an dem Etikett, `cable.far` das andere, `cable.here`/`cable.there` Server bzw. Gegenstelle. Bei `both` ordnet
`endOrder: byCable` je Kabel beide Enden hintereinander, `byEnd` erst alle Server-Enden, dann alle Gegenstellen (praktisch,
wenn die Teile auf einem Etikett landen und der Mitarbeiter sie nach Ort sortiert).

**Ein Drucker, eine Rolle (70 × 50 mm) – das mitgelieferte Beispiel.** `examples/rack-labeler.config.example.yaml` setzt
alles auf ein Ziel (`etikett-70x50`) und drei **feste** 70×50-Vorlagen (`templates/`): `sammel-70x50` (bis 12 Zeilen
übereinander, je Teil „dieses Ende“ groß + Gegenstelle darunter), `platten-70x50` (Schacht, Name, Seriennummer je Zeile),
`oberseite-70x50` (Snipe-IT-ID, QR, Daten). Kleine Teile werden mit `combine` gesammelt; `perLabel` legt fest, wie viele
Zeilen ein Etikett hat (Zeilenhöhe = 50 mm / Zeilen; je weniger Zeilen, desto größer die Schrift, je mehr, desto weniger
Schnitte und Etiketten). Voreinstellung: Name vorn+hinten 2 je Etikett, Platten 6, Kabelfähnchen 3, Stecker 4, Kaltgerät 2.
Für einen Dell mit 12 Schächten und voller Verkabelung sind das 9 Etiketten. Wer mehrere Formate/Rollen hat, findet ein
Beispiel in `test/fixtures/multi-size.config.yaml`. Vorschau je Etikett als PNG:
`pnpm exec tsx scripts/preview-png.ts <config> <server> out/png` (nur Vorschau, druckt nichts). Für das Ziel
`etikett-70x50` richtet `pnpm setup:hub` im Entwicklungshub den virtuellen Testdrucker ein; im echten Tagwerk legst du ein
Ziel mit diesem Slug an, das auf deinen Drucker mit der 70×50-Rolle zeigt.

**Steckertyp bestimmt die Vorlage (`variants`).** Statt `ports: [QSFP1, QSFP2]` zu fest zu verdrahten, wählt man die
Kabel allgemein (`category: network`, `portMatch`) und lässt je Steckertyp eine andere Vorlage nehmen. Der Typ kommt aus
NetBox (`type` des Interfaces bzw. Power-Ports am **beschrifteten** Ende, `cable.near`); die erste passende Variante gilt:

```yaml
- kind: network-plugs
  forEach: { source: cables, category: network, portMatch: "^(QSFP|SFP|eth)", ends: both, endOrder: byEnd }
  combine: { field: flags, perLabel: 4, itemData: { near: "{{cable.near.text}}", far: "{{cable.far.text}}" } }
  variants:
    - { name: QSFP, match: { form: qsfp }, template: stecker-sammel@1, target: stecker-sammel } # zusammengefasst
    - name: SFP
      match: { form: sfp }
      template: stecker-flach@1
      target: stecker-flach
      combine: false # je Stecker ein eigenes Etikett …
      data: { near: "{{cable.near.text}}", far: "{{cable.far.text}}" } # … mit diesen Daten
    - {
        name: RJ45,
        match: { connector: rj45 },
        template: kabelfahne@1,
        target: fahne-12mm,
        combine: false,
        data: { … },
      }
```

`match` (alle Angaben müssen passen): `form` (`rj45|sfp|qsfp|power|console|other`), `connector` (fein: `rj45 sfp sfp+
sfp28 sfp56 qsfp+ qsfp28 qsfp56 qsfp-dd osfp c13 c14 …`), `portType` (Regex auf den NetBox-Typ, z. B. `^100gbase`), `port`
(Regex auf den Portnamen), `category`, `cableType` (Regex, z. B. `^dac`). Eine Variante darf `template`, `target`,
`copies`, `policy`, `perLabel`, `field`, `itemData`, `data` überschreiben. Teile mit gleicher Vorlage kommen auf gleiche
Etiketten. Passt keine Variante und gibt es kein `template`/`target` als Rückfall, ist das ein **Fehler** mit dem
Steckertyp im Text (kein Raten). Die Typen kennt `src/netbox/connector.ts`; unbekannte Typen werden `other`.

**Gerätetyp wählt die Konfiguration.** Der NetBox-Gerätetyp (`device_type` slug) bestimmt den Eintrag in `deviceTypes`.
`match: ["dell-r7*"]` lässt mehrere Slugs denselben Eintrag nutzen; `extends: dell-r750` erbt Schächte und Arten, eigene
Arten mit gleichem `kind` ersetzen die geerbten.

**Eigenheit: „virtual chassi“ statt NetBox-Virtual-Chassis.** Stehen die echten Switches mit 0 Interfaces im Rack und
trägt ein Sammelgerät (Gerätetyp z. B. `virtual-chassi`, nicht im Rack) die Interfaces beider Switches, enden alle Kabel
auf dem Sammelgerät. Mit `netbox.virtualChassis` wird das Ende zurück auf den echten Switch aufgelöst:

```yaml
netbox:
  virtualChassis:
    deviceTypes: [virtual-chassi] # Gerätetyp-Slugs der Sammelgeräte
    memberDeviceTypes: [juniper-ex4650] # Gerätetyp der echten Switches (und/oder memberRoles: [switch])
    interfacePattern: "^[a-z]+-(\\d+)/(\\d+)/(\\d+)$" # xe-1/0/8 → Gruppe 1 = Mitglied (FPC), Gruppe 3 = Port
    order: top-first # FPC 0 = oberster Switch im Rack des Servers, FPC 1 = der nächste darunter
    text: "{{member}} Port {{portNumber}}" # Text für cable.far.text / cable.near.text
```

`xe-1/0/8` wird so zu „sw-r12-bottom Port 8“ (Rack/U des echten Switches stehen in `cable.there.rack/rackU`),
`xe-0/0/8` zu „sw-r12-top Port 8“. Die Mitglieder sind die Geräte der `memberDeviceTypes`/`memberRoles` **im Rack des
Servers**, nach Höheneinheit sortiert. Passt der Interfacename nicht oder fehlt ein Mitglied, ist das ein Fehler mit dem
Interfacenamen, es wird nicht geraten. In `cable.near/far/here/there` stehen zusätzlich `portType`, `connector`, `form`,
`portNumber`, `chassis`, `chassisPort`, `memberIndex`.

**Zusammenlegen („Sammeletikett“).** Per Hand je Gerätetyp, nicht automatisch: `combine` sammelt die Teile einer
`forEach`-Art als Liste in das Listenfeld `field` einer Tagwerk-Vorlage mit `repeat` und Schnittlinien (Beispiel:
`stecker-sammel`, `platten-streifen`). `perLabel` begrenzt die Teile je Etikett (mehr → weitere Etiketten). So entscheidet
man selbst: möglichst wenige Schnitte, eine Seite als Abziehkante frei (Rand in der Vorlage, siehe offene Punkte).

**Platten aus Snipe-IT** (`snipeit.disks.source`), je nachdem, wie ihr sie pflegt:

| source            | Bedeutung                                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assigned-assets` | Platten sind Assets, dem Server-Asset zugewiesen; Schacht aus Name/Notizen/Custom Field per Regex (`bayFrom`, `bayRegex`); optional nur Kategorie `category`     |
| `components`      | Platten sind Komponenten des Servers (Pfad `componentsPath`)                                                                                                     |
| `custom-fields`   | je Schacht ein Feld am Server (`serialFieldPattern`, Standard `Disk <n> Serial`) oder ein Mehrzeilenfeld (`serialListField`, Zeilen `<schacht>: <seriennummer>`) |
| `none`            | keine Plattendaten                                                                                                                                               |

Die Pfade für `assigned-assets` und `components` sind aus Snipe-IT-Wissen abgeleitet und noch **nicht an einer echten
Instanz geprüft** (siehe `docs/decisions.md`, O-7).

## Tests

```powershell
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test                    # Einheitstests (ohne Netz): plan, Konfiguration, NetBox/Snipe-IT-Zuordnung, Tagwerk-Anbindung, Web-API
```

Die Tests laufen gegen **aufgezeichnete Fixtures** und einen Tagwerk-Attrappen-Hub (`test/helpers/fake-tagwerk.ts`).
`test/fixtures/real-netbox/` sind **Antworten einer echten NetBox 4.7** (Docker, siehe unten); `test/fixtures/netbox`
und `…/snipeit` sind nach der API-Form von Hand geschrieben (Snipe-IT gab es noch nie echt). Echte Antworten zeichnet man auf mit
`--record-fixtures test/fixtures/recorded` (speichert Pfad und Antwortkörper, nie den Token; vor dem Einchecken auf
Personendaten prüfen) und ersetzt/ergänzt damit die Fixtures.

### Echte NetBox lokal (Docker)

```powershell
corepack pnpm dev:netbox up            # NetBox 4.7 auf 127.0.0.1:18200 (eigene Container/Volumes „rl-netbox“; erster Start dauert Minuten)
corepack pnpm exec tsx scripts/seed-netbox.ts   # Testdaten: Rack R12, 2 Switches mit 0 Interfaces, Sammelgerät „vc-r12“, 2 Server
$env:RACK_LABELER_INTEGRATION="1"; $env:NETBOX_DEV_URL="http://127.0.0.1:18200"
corepack pnpm exec vitest run test/integration/netbox
corepack pnpm dev:netbox down          # stoppen (Daten bleiben)
```

Zugangsdaten erzeugt `dev:netbox` zufällig (`dev/netbox/env/`, nicht im Git; Token landet in `.env`). Der Seed schreibt
nur in diese lokale Instanz (er verweigert andere Adressen); der Rack-Labeler selbst liest nur. Neu aufzeichnen:
`pnpm cli plan --device srv-r12-07 --config .rack-labeler/netbox.config.yaml --record-fixtures test/fixtures/real-netbox`.

### Integrationstest gegen den Tagwerk-Hub (Docker, virtueller Testdrucker)

Nichts wird physisch gedruckt: der Hub enthält einen virtuellen Testdrucker. NetBox/Snipe-IT kommen aus den Fixtures
(`scripts/mock-sources.ts`, auch einzeln startbar für CLI/Oberfläche).

```powershell
# 1. Hub bauen (aus einem Checkout von Hartmannlight/Tagwerk, Commit a44ff68) und mit EIGENEM Volume starten
docker build -f deploy/Dockerfile -t tagwerk:dev .
docker run -d --name tagwerk-dev -p 127.0.0.1:18090:8080 --add-host host.docker.internal:host-gateway -v tagwerk-dev-data:/data tagwerk:dev
# 2. Admin (zufälliges Passwort), Ziele, Vorlagen, API-Schlüssel, Webhook anlegen – Zugangsdaten landen nur in .env
corepack pnpm setup:hub
# 3. Test
corepack pnpm test:integration        # setzt RACK_LABELER_INTEGRATION=1
```

Der Test prüft: PDF-Vorschau mit 12 Seiten, **genau ein Satz** mit 12 Aufträgen in Konfigurationsreihenfolge im Zustand
`held` (wartet auf Bestätigung), kein Satz bei fehlenden Quelldaten, keine Dopplung bei Wiederholung, Freigabe →
`completed`, signierter Webhook `batch.completed` (der Container erreicht den Test per `host.docker.internal`) und Nachdruck.
Er braucht einen **frischen Hub** (Vorlagen in Version 1). `scripts/setup-dev-hub.ts` bricht ab, wenn die URL nicht lokal ist.
`pnpm smoke` prüft nur die Git-Abhängigkeit (Ziele, Vorlagen, eine Vorschau).

> Läuft auf dem Rechner bereits ein Tagwerk-Hub mit echten Druckern, **nicht** dessen Port/Volume verwenden.

## Projektaufbau

| Pfad                          | Inhalt                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `src/plan/`                   | `plan` (rein, keine I/O) und die Ausdruckssprache                                        |
| `src/netbox/`, `src/snipeit/` | lesende REST-Clients + Zuordnung der Rohdaten in `src/model.ts`                          |
| `src/collect.ts`              | NetBox + Snipe-IT → `DeviceFacts`                                                        |
| `src/tagwerk/`                | Satz bauen, Feldvertrag prüfen, Vorschau, Druck, Status; Webhook (Signatur, Fortschritt) |
| `src/app.ts`                  | Ablauf prepare → preview → print                                                         |
| `src/cli.ts`, `src/web/`      | CLI, HTTP-Dienst und Oberfläche                                                          |
| `templates/`                  | Beispiel-Vorlagen `*.tagwerk.json` (erzeugt von `scripts/build-templates.ts`)            |
| `examples/`                   | kommentierte Beispielkonfiguration                                                       |
| `docs/decisions.md`           | Entscheidungen und **offene Punkte**                                                     |

## Bekannte Grenzen

- Offen beim Nutzer (als Konfiguration vorgesehen, nicht geraten): Maße der QSFP-/Kaltgeräte-Etiketten, Fahne oder flach
  (`kabelfahne` vs. `stecker-flach`), welche Drucker/Rollen (Ziele). Beispielmaße sind Platzhalter.
- Die Vorschau (`/render/batch`) kennt kein Ziel; flexible Vorlagen erscheinen in Designgröße, nicht in der Größe der
  Zielrolle. Winzige Etiketten daher mit fester Größe (`size.mode: "fixed"`) anlegen.
- Kabel: Es wird die **direkte** Gegenstelle gezeigt (`link_peers`), nicht die Kette über Patchfelder.
- Noch nicht in Tagwerk (hier nicht nachgebaut): Schneidwerk-Option pro Auftrag, Ansetzmarken statt durchgehender
  Schnittlinie, „Abziehkante“-Hinweis im Designer, UND-Filter über mehrere Tags, Bilder aus Listenelementen.
- Snipe-IT-Endpunkte für zugewiesene Assets/Komponenten und echte NetBox-/Snipe-IT-Antworten sind noch nicht an realen
  Instanzen geprüft (siehe `docs/decisions.md`).
