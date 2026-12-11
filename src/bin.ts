import { explain, main } from "./cli.ts";

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`Fehler: ${explain(e)}`);
    process.exit(2);
  },
);
