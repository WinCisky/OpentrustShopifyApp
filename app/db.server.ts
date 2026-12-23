import pg from "pg";
import supabaseCa from "./supabase-ca.crt?raw";

export interface Db {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs `fn` in a transaction: everything is saved, or nothing is. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

// Started with `npm run dev:db`.
const DEV_DATABASE = "postgres://postgres@127.0.0.1:55432/postgres";

let instance: Db | undefined;

export function getDb(): Db {
  return (instance ??= createDb());
}

/** Tests use this to run against an in-memory database. */
export function setDb(db: Db) {
  instance = db;
}

function createDb(): Db {
  const connectionString = process.env.DATABASE_URL ?? (process.env.NODE_ENV === "production" ? "" : DEV_DATABASE);
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const pool = new pg.Pool({
    connectionString,
    // Encrypted, and only to a server that proves it is Supabase.
    ssl: process.env.DATABASE_URL?.includes(".supabase.com") ? { ca: supabaseCa } : undefined,
    max: 5,
    connectionTimeoutMillis: 4_000,
    idleTimeoutMillis: 30_000,
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (error) => console.error("[db] idle connection:", error.message));

  return {
    query: (text, params) => pool.query(text, params) as never,
    async tx(fn) {
      const client = await pool.connect();
      const db: Db = {
        query: (text, params) => client.query(text, params) as never,
        tx: (inner) => inner(db),
      };
      try {
        await client.query("begin");
        const result = await fn(db);
        await client.query("commit");
        client.release();
        return result;
      } catch (error) {
        // If even the rollback fails the connection is broken: discard it.
        const broken = await client.query("rollback").then(() => false, () => true);
        client.release(broken);
        throw error;
      }
    },
  };
}
