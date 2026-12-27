import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import { config } from "./config.ts";

pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v); // keep calendar dates as YYYY-MM-DD
pg.types.setTypeParser(pg.types.builtins.INT8, Number); // money columns are capped well below 2^53

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: 30_000 });
// A connection lost while in use also fails the query on it. Without a listener here, Node would stop the whole app.
pool.on("connect", (client) => client.on("error", () => {}));
pool.on("error", (err) => console.error("database connection lost:", err.message));

export type Db = pg.ClientBase;

async function transaction<T>(setting: "app.org_id" | "app.system", value: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config($1, $2, true)", [setting, value]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch((e: Error) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}

/** Every query inside sees only this contractor's rows. The database enforces it. */
export const withOrg = <T>(orgId: string, fn: (db: Db) => Promise<T>) => transaction("app.org_id", orgId, fn);

/** Sees all contractors. Only for the job queue and the operator's own overview. */
export const withSystem = <T>(fn: (db: Db) => Promise<T>) => transaction("app.system", "on", fn);

export async function rows<T>(db: Db | pg.Pool, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

export async function one<T>(db: Db | pg.Pool, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(db, sql, params))[0];
}

/** Row-level security does not apply to superusers, so refuse to run as one. */
export async function assertIsolationEnforced(): Promise<void> {
  const role = await one<{ bypass: boolean }>(pool,
    "SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user");
  if (role?.bypass) {
    throw new Error("DATABASE_URL uses a superuser or BYPASSRLS role, which switches off customer isolation. Use an ordinary role.");
  }
}

export async function migrate(): Promise<void> {
  const dir = new URL("../migrations/", import.meta.url);
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727401)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query("BEGIN");
      try {
        await client.query(await readFile(new URL(name, dir), "utf8"));
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
        console.log(`applied ${name}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727401)").catch(() => {});
    client.release();
  }
}
