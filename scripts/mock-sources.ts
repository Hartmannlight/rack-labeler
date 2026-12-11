// Startet NetBox- und Snipe-IT-Attrappen aus den Fixtures (http://127.0.0.1:18100) – für CLI/Oberfläche ohne echte Instanzen.
//   NETBOX_TOKEN=nb-test-token  SNIPEIT_TOKEN=snipe-test-token
import { NETBOX_TOKEN, SNIPE_TOKEN, startMockServer } from "../test/helpers/mock-sources.ts";

const { url } = await startMockServer(Number(process.env.MOCK_PORT ?? 18100));
console.log(`NetBox/Snipe-IT-Attrappe auf ${url}`);
console.log(`  NETBOX_TOKEN=${NETBOX_TOKEN}`);
console.log(`  SNIPEIT_TOKEN=${SNIPE_TOKEN}`);
