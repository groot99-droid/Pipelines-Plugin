#!/usr/bin/env node
// Makes the first admin. See src/bootstrap.js for the rules and the README for how to run it.
// Needs DATABASE_URL. Brings the database up to date first, so it can run before the server ever has.
import pg from "pg";
import {migrate} from "../src/migrate.js";
import {createPgStore} from "../src/store/postgres.js";
import {runBootstrap} from "../src/bootstrap.js";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 2});
let code = 1;
try {
  await migrate(pool);
  const out = await runBootstrap({argv: process.argv.slice(2), env: process.env, store: createPgStore(pool)});
  (out.code === 0 ? console.log : console.error)(out.message);
  code = out.code;
} catch (e) {
  console.error(`failed: ${e.code || e.constructor.name}`);
} finally {
  await pool.end().catch(() => {});
}
process.exitCode = code;
