/**
 * BOSS server.
 *
 * Cloudron: CLOUDRON_POSTGRESQL_URL is provided by the postgresql addon and
 * /app/data is the persistent folder. Locally: `npm run dev` uses PGlite in
 * .local-data/ instead of PostgreSQL.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp } from "./app.ts";
import { ensureFirstManager } from "./auth.ts";
import { connectPglite, connectPostgres, migrate } from "./db.ts";
import { IntakeWorker } from "./jobs.ts";
import { lookupMetadata } from "./services/metadata.ts";
import { liveSources } from "./services/pricing.ts";

const dataDir = process.env.BOSS_DATA_DIR || (process.env.CLOUDRON ? "/app/data" : ".local-data");
mkdirSync(dataDir, { recursive: true });

const pgUrl = process.env.CLOUDRON_POSTGRESQL_URL || process.env.DATABASE_URL;
const db = pgUrl ? await connectPostgres(pgUrl) : await connectPglite(join(dataDir, "pglite"));

const applied = await migrate(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);

const managerEmail = process.env.BOSS_MANAGER_EMAIL || "manager@boss.local";
const temp = await ensureFirstManager(db, managerEmail);
if (temp) {
  const note = `BOSS first start: sign in as ${managerEmail} with temporary password ${temp} and set your own password.\n`;
  writeFileSync(join(dataDir, "FIRST-LOGIN.txt"), note, { mode: 0o600 });
  console.log(note.trim());
}

const worker = new IntakeWorker({ db, metadata: lookupMetadata, prices: liveSources, log: (m) => console.log(m) });
const app = await buildApp({ db, worker, photoDir: join(dataDir, "photos"), firstLoginFile: join(dataDir, "FIRST-LOGIN.txt"), logger: true });

const port = Number(process.env.PORT || 8000);
await app.listen({ port, host: "0.0.0.0" });
// Resume any lookups left pending by a restart.
worker.kick();

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
