import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The part of a Postgres client BOSS uses. Both `pg` and PGlite provide it. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run several statements with no parameters (migrations). */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Run fn in one transaction; rolled back if it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../db/migrations");

/** Production: PostgreSQL via `pg` (Cloudron's postgresql addon). */
export async function connectPostgres(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  // Return bigint ids and counts as JS numbers; BOSS ids stay far below 2^53.
  pg.types.setTypeParser(20, (v: string) => Number(v));
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    query: (sql, params) => pool.query(sql, params as unknown[]) as never,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({
          query: (sql, params) => client.query(sql, params as unknown[]) as never,
          exec: async (sql) => {
            await client.query(sql);
          },
        });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

/** Tests and local development: in-process PostgreSQL (PGlite). */
export async function connectPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite(dataDir);
  const fix = <T>(r: { rows: T[] }) => ({ rows: r.rows.map((row) => normalizeBigints(row)) as T[] });
  return {
    query: async (sql, params) => fix(await db.query(sql, params as unknown[])) as never,
    async tx(fn) {
      return db.transaction(async (t) =>
        fn({
          query: async (sql, params) => fix(await t.query(sql, params as unknown[])) as never,
          exec: async (sql) => {
            await t.exec(sql);
          },
        }),
      );
    },
    exec: async (sql) => {
      await db.exec(sql);
    },
    close: () => db.close(),
  };
}

function normalizeBigints<T>(row: T): T {
  if (!row || typeof row !== "object") return row;
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    if (typeof v === "bigint") (row as Record<string, unknown>)[k] = Number(v);
  }
  return row;
}

/** Apply db/migrations/NNN_*.sql files not yet applied, in order. */
export async function migrate(db: Db): Promise<string[]> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migration")).rows.map((r) => r.name));
  const files = readdirSync(MIGRATIONS).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(MIGRATIONS, f), "utf8");
    await db.tx(async (q) => {
      // Each migration file runs whole in one transaction.
      await q.exec(sql);
      await q.query("INSERT INTO schema_migration (name) VALUES ($1)", [f]);
    });
    applied.push(f);
  }
  return applied;
}
