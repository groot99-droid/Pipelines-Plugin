// The first-admin command: by argument, by BOOTSTRAP_ADMIN, and as a real process against the test database.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {runBootstrap, parseIdentity} from "./bootstrap.js";
import {createMemoryStore, createPgStore} from "./store/index.js";
import {freshPool, testDatabaseUrl, assertTestDatabase} from "./testing/pg.js";

test("first admin by argument: a Discord id or an email address; a second run is refused and changes nothing", async () => {
  const store = createMemoryStore();
  const first = await runBootstrap({argv: ["--discord-id", "123456789012345678"], store});
  assert.equal(first.code, 0);
  assert.match(first.message, /^first admin made: a new account/);
  assert.ok(!first.message.includes("123456789012345678"), "the id is not printed");
  const again = await runBootstrap({argv: ["--email", "Owner@Example.test"], store});
  assert.deepEqual(again, {code: 1, message: "refused: an admin already exists. Nothing was changed."});
  assert.deepEqual(await store.counts(), {accounts: 1, identities: 1, sessions: 0, loginTokens: 0, adminLog: 1});
  const [row] = await store.listAdminLog();
  assert.deepEqual([row.actor, row.action, row.outcome], ["cli", "admin.bootstrap", "ok"]);
  const byEmail = createMemoryStore();
  assert.equal((await runBootstrap({argv: ["--email", " Owner@Example.test "], store: byEmail})).code, 0);
  assert.deepEqual((await byEmail.listAccounts())[0].identities, [{provider: "email", providerUserId: "owner@example.test"}]);
  assert.equal((await byEmail.listAccounts())[0].role, "admin");
});

test("first admin from BOOTSTRAP_ADMIN: makes one; does nothing and exits 0 when unset or when an admin exists", async () => {
  const store = createMemoryStore();
  assert.deepEqual(await runBootstrap({env: {}, store}), {code: 0, message: "BOOTSTRAP_ADMIN is not set: nothing to do"});
  assert.equal((await store.counts()).accounts, 0);
  assert.equal((await runBootstrap({env: {BOOTSTRAP_ADMIN: "discord:123456789012345678"}, store})).code, 0);
  assert.deepEqual(await runBootstrap({env: {BOOTSTRAP_ADMIN: "discord:123456789012345678"}, store}), {code: 0, message: "an admin already exists: nothing to do"});
  assert.deepEqual(await runBootstrap({env: {BOOTSTRAP_ADMIN: "email:other@example.test"}, store}), {code: 0, message: "an admin already exists: nothing to do"});
  assert.deepEqual(await store.counts(), {accounts: 1, identities: 1, sessions: 0, loginTokens: 0, adminLog: 1});
  const byEmail = createMemoryStore();
  assert.equal((await runBootstrap({env: {BOOTSTRAP_ADMIN: "email:Owner@Example.test"}, store: byEmail})).code, 0);
  assert.deepEqual((await byEmail.listAccounts())[0].identities, [{provider: "email", providerUserId: "owner@example.test"}]);
});

test("first admin: a bad id, address, setting or argument changes nothing and exits 2", async () => {
  const store = createMemoryStore();
  const bad = [
    {argv: ["--discord-id", "ann"]}, {argv: ["--discord-id", "12"]}, {argv: ["--email", "not-an-address"]}, {argv: ["--email"]}, {argv: ["--role", "admin"]},
    {argv: ["--discord-id", "123456789012345678", "--email", "a@example.test"]}, {env: {BOOTSTRAP_ADMIN: "123456789012345678"}}, {env: {BOOTSTRAP_ADMIN: "github:ann"}},
    {env: {BOOTSTRAP_ADMIN: "discord:"}}, {env: {BOOTSTRAP_ADMIN: "email:nope"}}, {env: {BOOTSTRAP_ADMIN: ":x"}},
  ];
  for (const b of bad) assert.equal((await runBootstrap({...b, store})).code, 2, JSON.stringify(b));
  assert.equal((await store.counts()).accounts, 0);
  assert.throws(() => parseIdentity("discord", "1e5"), /digits/);
});

if (!testDatabaseUrl()) {
  test("first admin as a process on Postgres: skipped (set TEST_DATABASE_URL, or run npm run test:pg)", {skip: true}, () => {});
} else {
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "create-admin.js");
  const run = (args, env = {}) => new Promise(resolve => {
    const clean = {...process.env, DATABASE_URL: assertTestDatabase(testDatabaseUrl()), ...env};
    if (!("BOOTSTRAP_ADMIN" in env)) delete clean.BOOTSTRAP_ADMIN;
    const p = spawn(process.execPath, [bin, ...args], {env: clean});
    let out = "", err = "";
    p.stdout.on("data", d => out += d); p.stderr.on("data", d => err += d);
    p.on("exit", code => resolve({code, out: out.trim(), err: err.trim()}));
  });

  test("first admin as a process on Postgres: migrates an empty database, makes the admin once, and five at once make one", async () => {
    const pool = await freshPool();
    await pool.query("drop schema public cascade; create schema public");          // empty: the command must bring it up to date itself
    assert.deepEqual(await run([]), {code: 0, out: "BOOTSTRAP_ADMIN is not set: nothing to do", err: ""});
    const all = await Promise.all(Array.from({length: 5}, (_, i) => run([], {BOOTSTRAP_ADMIN: `discord:10000000000000000${i}`})));
    assert.deepEqual(all.map(r => r.code), [0, 0, 0, 0, 0]);
    assert.equal(all.filter(r => /^first admin made/.test(r.out)).length, 1);
    assert.equal(all.filter(r => r.out === "an admin already exists: nothing to do").length, 4);
    const refused = await run(["--email", "owner@example.test"]);
    assert.deepEqual(refused, {code: 1, out: "", err: "refused: an admin already exists. Nothing was changed."});
    assert.equal((await run(["--email", "nope"])).code, 2);
    const store = createPgStore(pool);
    assert.deepEqual(await store.counts(), {accounts: 1, identities: 1, sessions: 0, loginTokens: 0, adminLog: 1});
    const [row] = await store.listAdminLog();
    assert.deepEqual([row.actor, row.action, row.outcome, row.detail], ["cli", "admin.bootstrap", "ok", {provider: "discord", how: "created"}]);
    await store.close();
  });

  test("first admin as a process: with no DATABASE_URL it stops with exit 2", async () => {
    assert.deepEqual(await run(["--email", "owner@example.test"], {DATABASE_URL: ""}), {code: 2, out: "", err: "DATABASE_URL is not set"});
  });
}
