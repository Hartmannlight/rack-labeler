import { readFileSync } from "node:fs";

export const INDEX_HTML = readFileSync(new URL("./index.html", import.meta.url), "utf8");
