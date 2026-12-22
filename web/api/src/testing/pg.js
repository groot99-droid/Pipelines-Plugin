// The test database. The Postgres tests drop and remake the schema `public`, so they refuse any database
// that is not plainly a throwaway: the host must be localhost or 127.0.0.1 and the name must end in "_test".
import {migrate} from "../migrate.js";

export function assertTestDatabase(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error("TEST_DATABASE_URL is not an address"); }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("TEST_DATABASE_URL must start with postgres://");
  if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error("refused: the test database host must be localhost or 127.0.0.1");
  const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!name.endsWith("_test")) throw new Error('refused: the test database name must end in "_test"');
  // a host given again in the query string would win over the one checked above
  for (const k of ["host", "hostaddr", "dbname", "service"]) if (u.searchParams.has(k)) throw new Error(`refused: the test database address must not carry "${k}"`);
  return url;
}

export const testDatabaseUrl = () => process.env.TEST_DATABASE_URL || null;

// A pool on an emptied and migrated test database.
export async function freshPool({max = 12} = {}) {
  const url = assertTestDatabase(testDatabaseUrl());
  const {default: pg} = await import("pg");
  const pool = new pg.Pool({connectionString: url, max});
  await pool.query("drop schema public cascade; create schema public");
  await migrate(pool);
  // Open every connection now. A pool opens them one by one as they are needed, and opening is slow next to
  // a query, so without this the first connection would finish a whole "race" alone before a second exists.
  await Promise.all(Array.from({length: max}, () => pool.query("select pg_sleep(0.03)")));
  return pool;
}
