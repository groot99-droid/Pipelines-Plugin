// The service as a real process: node server.js with settings from the environment.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import net from "node:net";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {freshPool, testDatabaseUrl, assertTestDatabase} from "./testing/pg.js";

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.js");
const SECRET = "test-secret-not-a-real-one-0123456789abcdef";
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

// Starts the process with only the settings given (nothing of this machine's environment that the service reads).
function start(env) {
  const clean = {...process.env};
  for (const k of ["PUBLIC_ORIGIN", "SESSION_SECRET", "SIGNUPS_OPEN", "DATABASE_URL", "PORT", "HUB_STORE", "BOOTSTRAP_ADMIN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "MAIL_API_URL", "MAIL_API_KEY", "MAIL_FROM", "MAIL_DAILY_CAP", "SESSION_DAYS"]) delete clean[k];
  const p = spawn(process.execPath, [entry], {env: {...clean, ...env}});
  const lines = [];
  let err = "", buf = "";
  p.stdout.on("data", d => { buf += d; const parts = buf.split("\n"); buf = parts.pop(); lines.push(...parts.filter(Boolean)); });
  p.stderr.on("data", d => err += d);
  const exited = new Promise(r => p.on("exit", code => r(code)));
  const listening = (async () => {
    for (let i = 0; i < 300; i++) {
      const l = lines.find(x => x.includes('"event":"listening"'));
      if (l) return JSON.parse(l);
      if (p.exitCode !== null) return null;
      await new Promise(r => setTimeout(r, 50));
    }
    return null;
  })();
  return {p, lines, err: () => err, exited, listening, stop: async () => { p.kill(); await exited; }};
}

test("server.js: refuses to start without its settings, and says which one", async () => {
  const cases = [
    [{}, /PUBLIC_ORIGIN is not set/],
    [{PUBLIC_ORIGIN: "http://localhost:8787"}, /SESSION_SECRET must be 32 bytes or more/],
    [{PUBLIC_ORIGIN: "http://hub.example", SESSION_SECRET: SECRET}, /must be https, or http on localhost/],
    [{PUBLIC_ORIGIN: "http://localhost:8787", SESSION_SECRET: SECRET}, /DATABASE_URL is not set/],
    [{PUBLIC_ORIGIN: "https://hub.example", SESSION_SECRET: SECRET, HUB_STORE: "memory"}, /DATABASE_URL is not set/],
    [{PUBLIC_ORIGIN: "http://localhost:8787", SESSION_SECRET: SECRET, HUB_STORE: "memory", MAIL_API_URL: "https://mail.example/send"}, /set all of MAIL_API_URL, MAIL_API_KEY and MAIL_FROM, or none/],
  ];
  for (const [env, why] of cases) {
    const s = start(env);
    assert.notEqual(await s.exited, 0);
    assert.match(s.err(), why);
    assert.ok(!s.err().includes(SECRET), "the secret is not printed");
  }
});

test("server.js on the memory store: serves the pages on a laptop, with sign-up closed by default and a first admin from BOOTSTRAP_ADMIN", async () => {
  const port = await freePort(), base = `http://localhost:${port}`;
  const s = start({PUBLIC_ORIGIN: base, SESSION_SECRET: SECRET, PORT: String(port), HUB_STORE: "memory", BOOTSTRAP_ADMIN: "discord:123456789012345678"});
  try {
    assert.deepEqual(await s.listening, {event: "listening", port, signupsOpen: false, email: false, discord: false, store: "memory"});
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), {ok: true});
    assert.deepEqual(await (await fetch(`${base}/api/config`)).json(), {signupsOpen: false, providers: {email: false, discord: false}});
    const page = await fetch(`${base}/signin`);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(await page.text(), /New accounts are closed/);
    assert.equal((await fetch(`${base}/admin`)).status, 404);
    assert.ok(s.lines.some(l => l.includes("first admin made")) && !s.lines.join("").includes("123456789012345678"));
  } finally { await s.stop(); }
});

if (!testDatabaseUrl()) {
  test("server.js on Postgres: skipped (set TEST_DATABASE_URL, or run npm run test:pg)", {skip: true}, () => {});
} else {
  test("server.js on Postgres: brings an empty database up to date, listens, answers, and a second start applies nothing", async () => {
    const pool = await freshPool();
    await pool.query("drop schema public cascade; create schema public");
    const port = await freePort(), base = `http://localhost:${port}`;
    const env = {PUBLIC_ORIGIN: base, SESSION_SECRET: SECRET, PORT: String(port), DATABASE_URL: assertTestDatabase(testDatabaseUrl()), SIGNUPS_OPEN: "TRUE"};
    const s = start(env);
    try {
      assert.deepEqual(await s.listening, {event: "listening", port, signupsOpen: false, email: false, discord: false, store: "postgres"}, 'SIGNUPS_OPEN="TRUE" does not open sign-up');
      assert.equal(s.lines.filter(l => l.includes('"event":"migrate"')).length, 4);
      assert.deepEqual(await (await fetch(`${base}/health`)).json(), {ok: true});
      assert.equal((await fetch(`${base}/api/me`)).status, 401);
      const post = await fetch(`${base}/auth/logout`, {method: "POST"});
      assert.equal(post.status, 403, "a post with no Origin is refused");
    } finally { await s.stop(); }
    const again = start({...env, SIGNUPS_OPEN: "true"});
    try {
      assert.equal((await again.listening).signupsOpen, true);
      assert.equal(again.lines.filter(l => l.includes('"event":"migrate"')).length, 0);
      assert.equal((await pool.query("select count(*)::int as n from schema_migrations")).rows[0].n, 4);
    } finally { await again.stop(); await pool.end(); }
  });
}
