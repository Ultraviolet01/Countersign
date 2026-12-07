import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

/** Something that runs SQL: the database itself or an open transaction. */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Sql {
  /** Run `fn` in one transaction; it commits if `fn` resolves and rolls back if it throws. */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  /** Run a script of several statements (migrations). */
  exec(text: string): Promise<void>;
  close(): Promise<void>;
}

// BIGINT columns hold kobo; every amount we store fits in a JS number exactly.
pg.types.setTypeParser(20, (v) => Number(v));

/** Postgres in production (Supabase or any Postgres 13+). */
export function postgres(connectionString: string): Db {
  const pool = new pg.Pool({
    connectionString,
    ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? undefined : { rejectUnauthorized: false },
    max: 10,
  });
  const run = async <T>(c: pg.Pool | pg.PoolClient, text: string, params?: unknown[]) =>
    (await c.query(text, params as unknown[])).rows as T[];
  return {
    query: (text, params) => run(pool, text, params),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: (t, p) => run(client, t, p) });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(text) {
      await pool.query(text);
    },
    close: () => pool.end(),
  };
}

/** In-process Postgres (PGlite) for tests and local demos: no server needed. */
export async function embedded(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  const norm = <T>(rows: unknown[]) =>
    rows.map((r) => {
      const o = r as Record<string, unknown>;
      for (const k in o) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
      return o;
    }) as T[];
  // PGlite has one connection, so transactions must not interleave: queue them.
  let chain: Promise<unknown> = Promise.resolve();
  return {
    query: async (text, params) => norm((await db.query(text, params)).rows),
    tx(fn) {
      const run = chain.then(() =>
        db.transaction(async (t) => fn({ query: async (text, params) => norm((await t.query(text, params)).rows) })),
      );
      chain = run.catch(() => {});
      return run;
    },
    async exec(text) {
      await db.exec(text);
    },
    close: () => db.close(),
  };
}

export const schemaSql = () => readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export async function migrate(db: Db) {
  await db.exec(schemaSql());
}
