#!/usr/bin/env node
// Startet die TypeScript-Quellen über tsx (der Tagwerk-Client liefert .ts-Dateien aus node_modules,
// die Node selbst nicht strippt).
import { register } from "tsx/esm/api";

register();
await import("../src/bin.ts");
