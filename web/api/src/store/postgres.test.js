// The PostgreSQL store against a real database. Runs only when TEST_DATABASE_URL is set.
// These tests drop and remake the schema `public`, so testing/pg.js refuses any database that is not
// on localhost or 127.0.0.1 with a name ending in "_test".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createPgStore, migrate} from "./index.js";
import {storeContract} from "./contract.js";
import {assertTestDatabase, testDatabaseUrl, freshPool} from "../testing/pg.js";

test("test database guard: only localhost or 127.0.0.1, and only a name ending in _test", () => {
  const ok = ["postgres://postgres:postgres@localhost:5432/hub_test", "postgres://u:p@127.0.0.1:6543/hub_test", "postgresql://u@localhost/anything_test"];
  for (const url of ok) assert.equal(assertTestDatabase(url), url);
  const refused = [
    "postgres://u:p@db.example.com:5432/hub_test", "postgres://u:p@localhost.example.com/hub_test", "postgres://u:p@10.0.0.5/hub_test",
    "postgres://u:p@localhost:5432/hub", "postgres://u:p@localhost:5432/hub_test_copy", "postgres://u:p@localhost:5432/", "postgres://u:p@localhost:5432/postgres",
    "postgres://u:p@localhost:5432/hub_test?host=db.example.com", "postgres://u:p@localhost/hub_test?dbname=hub",
    "mysql://u:p@localhost/hub_test", "not an address", "", null, undefined,
  ];
  for (const url of refused) assert.throws(() => assertTestDatabase(url), /refused|not an address|must start/, `refused: ${url}`);
});

if (!testDatabaseUrl()) {
  test("postgres store: skipped (set TEST_DATABASE_URL, or run npm run test:pg)", {skip: true}, () => {});
} else {
  storeContract(test, "postgres store", async ({clock}) => createPgStore(await freshPool(), {clock}));

  test("postgres: migrations apply once, in order, and a second run applies nothing", async () => {
    const pool = await freshPool();
    await pool.query("drop schema public cascade; create schema public");
    const first = await migrate(pool);
    assert.deepEqual(first, ["001_accounts.sql", "002_login_tokens.sql", "003_user_data.sql", "004_admin_log.sql"]);
    assert.deepEqual(await migrate(pool), []);
    assert.deepEqual((await pool.query("select name from schema_migrations order by name")).rows.map(r => r.name), first);
    await pool.end();
  });

  test("postgres: two processes migrating at once apply each file once", async () => {
    const pool = await freshPool();
    await pool.query("drop schema public cascade; create schema public");
    const out = await Promise.all([migrate(pool), migrate(pool), migrate(pool)]);
    assert.deepEqual(out.map(a => a.length).sort(), [0, 0, 4]);
    await pool.end();
  });

  test("postgres: a failing migration changes nothing and says which file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-mig-"));
    fs.writeFileSync(path.join(dir, "001_ok.sql"), "create table t1 (a int)");
    fs.writeFileSync(path.join(dir, "002_bad.sql"), "create table t2 (a int); select nothing_here()");
    const pool = await freshPool();
    await pool.query("drop schema public cascade; create schema public");
    await assert.rejects(migrate(pool, {dir}), /002_bad\.sql/);
    assert.deepEqual((await pool.query("select name from schema_migrations")).rows.map(r => r.name), ["001_ok.sql"]);
    assert.equal((await pool.query("select to_regclass('public.t2') as t")).rows[0].t, null, "the failed file left no table");
    await pool.end();
    fs.rmSync(dir, {recursive: true});
  });

  test("postgres: the admin log cannot be changed, deleted from or truncated", async () => {
    const pool = await freshPool(), s = createPgStore(pool);
    await s.appendAdminLog({actor: "cli", action: "test", outcome: "ok"});
    await assert.rejects(pool.query("update admin_log set outcome = 'failed'"), /append-only/);
    await assert.rejects(pool.query("delete from admin_log"), /append-only/);
    await assert.rejects(pool.query("truncate admin_log"), /append-only/);
    assert.equal((await s.listAdminLog()).length, 1);
    await s.close();
  });

  test("postgres: the tables themselves refuse a banned admin, an unknown role, a mixed-case address and a short session key", async () => {
    const pool = await freshPool();
    const id = "00000000-0000-4000-8000-000000000001";
    await assert.rejects(pool.query("insert into accounts (id, role, banned_at) values ($1, 'admin', now())", [id]), /check/);
    await assert.rejects(pool.query("insert into accounts (id, role) values ($1, 'owner')", [id]), /check/);
    await pool.query("insert into accounts (id) values ($1)", [id]);
    await assert.rejects(pool.query("insert into identities (id, account_id, provider, provider_user_id) values ($1, $1, 'email', 'Ann@Example.test')", [id]), /check/);
    await assert.rejects(pool.query("insert into sessions (id, account_id, expires_at) values ('abc', $1, now())", [id]), /check/);
    await assert.rejects(pool.query("insert into identities (id, account_id, provider, provider_user_id) values ($1, $1, 'github', 'x')", [id]), /check/);
    await pool.end();
  });

  test("postgres: removing an account removes its identities and sessions, and the log row stays", async () => {
    const pool = await freshPool(), s = createPgStore(pool);
    const r = await s.signIn({provider: "discord", providerUserId: "100000000000000001"}, {allowCreate: true, sessionKey: "a".repeat(64), sessionTtlMs: 1000});
    await s.appendAdminLog({actor: "account", actorAccountId: r.accountId, action: "test", outcome: "ok", targetAccountId: r.accountId});
    await pool.query("delete from accounts where id = $1", [r.accountId]);
    assert.deepEqual(await s.counts(), {accounts: 0, identities: 0, sessions: 0, loginTokens: 0, adminLog: 1});
    await s.close();
  });
}
