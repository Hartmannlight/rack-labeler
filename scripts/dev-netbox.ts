// Lokale NetBox (Docker) für Entwicklung und Tests – nur auf 127.0.0.1:18200.
//   pnpm dev:netbox up      startet (beim ersten Mal: erzeugt zufällige Zugangsdaten in dev/netbox/env/, gitignored)
//   pnpm dev:netbox down    stoppt (Daten bleiben)
// Schreibt NETBOX_DEV_URL und NETBOX_TOKEN in .env (nichts davon wird ausgegeben).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const dir = "dev/netbox";
const url = "http://127.0.0.1:18200";
const rnd = (n: number) => randomBytes(n).toString("base64url").replace(/[-_]/g, "x").slice(0, n);

function envFiles() {
  if (existsSync(`${dir}/env/netbox.env`)) return;
  mkdirSync(`${dir}/env`, { recursive: true });
  const db = rnd(24);
  const redis = rnd(24);
  const cache = rnd(24);
  writeFileSync(`${dir}/env/postgres.env`, `POSTGRES_DB=netbox\nPOSTGRES_USER=netbox\nPOSTGRES_PASSWORD=${db}\n`);
  writeFileSync(`${dir}/env/redis.env`, `REDIS_PASSWORD=${redis}\n`);
  writeFileSync(`${dir}/env/redis-cache.env`, `REDIS_PASSWORD=${cache}\n`);
  writeFileSync(
    `${dir}/env/netbox.env`,
    [
      "CORS_ORIGIN_ALLOW_ALL=False",
      "DB_HOST=postgres",
      "DB_NAME=netbox",
      "DB_USER=netbox",
      `DB_PASSWORD=${db}`,
      "REDIS_HOST=redis",
      `REDIS_PASSWORD=${redis}`,
      "REDIS_DATABASE=0",
      "REDIS_CACHE_HOST=redis-cache",
      `REDIS_CACHE_PASSWORD=${cache}`,
      "REDIS_CACHE_DATABASE=1",
      `SECRET_KEY=${rnd(60)}`,
      `API_TOKEN_PEPPER_1=${rnd(60)}`,
      "SKIP_SUPERUSER=false",
      "SUPERUSER_NAME=rack-labeler-dev",
      "SUPERUSER_EMAIL=dev@example.invalid",
      `SUPERUSER_PASSWORD=${rnd(24)}`,
      `SUPERUSER_API_KEY=${rnd(12)}`,
      `SUPERUSER_API_TOKEN=${rnd(40)}`,
      "RELEASE_CHECK_URL=",
      "WEBHOOKS_ENABLED=false",
      "",
    ].join("\n"),
  );
}

function setEnv(k: string, v: string) {
  const lines = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/).filter(Boolean) : [];
  const i = lines.findIndex((l) => l.startsWith(`${k}=`));
  if (i >= 0) lines[i] = `${k}=${v}`;
  else lines.push(`${k}=${v}`);
  writeFileSync(".env", lines.join("\n") + "\n");
}

const compose = (...args: string[]) =>
  spawnSync("docker", ["compose", "-f", `${dir}/docker-compose.yml`, ...args], { stdio: "inherit" });
const cmd = process.argv[2] ?? "up";

if (cmd === "up") {
  envFiles();
  const env = readFileSync(`${dir}/env/netbox.env`, "utf8");
  const get = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(env)?.[1] ?? "";
  setEnv("NETBOX_DEV_URL", url);
  setEnv("NETBOX_TOKEN", `nbt_${get("SUPERUSER_API_KEY")}.${get("SUPERUSER_API_TOKEN")}`);
  const r = compose("up", "-d");
  if (r.status !== 0) process.exit(r.status ?? 1);
  console.log(
    `NetBox startet auf ${url} (erster Start: einige Minuten für die Migrationen). Admin-Zugang: ${dir}/env/netbox.env.`,
  );
} else if (cmd === "down") {
  compose("down");
} else {
  console.error("pnpm dev:netbox up|down");
  process.exit(2);
}
