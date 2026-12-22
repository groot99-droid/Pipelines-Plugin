// The three conditions that define done for the accounts backend. Each is one named test, run on the memory
// store and, when a test database is given, on PostgreSQL.
import test from "node:test";
import assert from "node:assert/strict";
import {STORES, world, signedInAdmin, signedInUser, signInDiscord, signInEmail, lastLink, DISCORD_USER} from "./testing/world.js";

const DAY = 86400000;
// what a visitor can see of an answer: the status, the body, and every header but the date
const seen = r => ({status: r.status, body: r.body, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => k !== "date"))});

for (const kind of STORES) {
  test(`DONE 1 (${kind}): a user session gets nothing from any admin route or method, and a made-up admin path looks the same`, async () => {
    const w = await world({kind, limits: {deniedPerMinute: 1000}});
    try {
      const admin = await signedInAdmin(w), user = await signedInUser(w, 1), stranger = w.browser();
      const before = {accounts: await w.store.listAccounts(), counts: await w.store.counts()};
      const madeUp = seen(await user.b.get("/api/admin/no-such-thing")), elsewhere = seen(await user.b.get("/no-such-thing"));
      assert.equal(madeUp.status, 404);
      assert.deepEqual(madeUp, elsewhere, "a made-up admin path is the same 404 as any path that is not there");
      const paths = ["/admin", "/admin/", "/admin/accounts", "/administrator", "/api/admin", "/api/admin/", "/api/admin/accounts", "/api/admin/log",
        `/api/admin/accounts/${user.id}/role`, `/api/admin/accounts/${admin.id}/role`, `/api/admin/accounts/${user.id}/ban`, `/api/admin/accounts/${admin.id}/ban`,
        "/api/admin/accounts?limit=1", "/API/ADMIN/accounts", "/api/admin/../admin/accounts"];
      let tried = 0;
      for (const who of [user.b, stranger]) {
        for (const path of paths) {
          for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
            const bodies = method === "GET" ? [{}] : [{json: {role: "admin", banned: true}}, {form: {role: "admin", banned: "true"}}, {}];
            for (const body of bodies) {
              const r = seen(await who.req(method, path, body));
              assert.deepEqual(r, madeUp, `${method} ${path}`);
              tried++;
            }
          }
          const head = await who.req("HEAD", path);
          assert.deepEqual([head.status, head.body, head.headers["content-type"]], [404, "", madeUp.headers["content-type"]], `HEAD ${path}`);
        }
      }
      assert.ok(tried > 300);
      // a request with no Origin is refused before any route is looked at, the same for a real path and a made-up one
      const noOrigin = seen(await user.b.post(`/api/admin/accounts/${user.id}/role`, {json: {role: "admin"}, origin: null}));
      assert.equal(noOrigin.status, 403);
      assert.deepEqual(noOrigin, seen(await user.b.post("/api/admin/no-such-thing", {json: {role: "admin"}, origin: null})));
      // nothing changed: the same accounts with the same roles, nobody banned, no new session
      assert.deepEqual(await w.store.listAccounts(), before.accounts);
      const after = await w.store.counts();
      assert.deepEqual({...after, adminLog: 0}, {...before.counts, adminLog: 0});
      assert.equal((await user.b.me()).role, "user");
      // every try by the signed-in user is in the admin log as denied; the stranger's are not in the table
      const log = await w.store.listAdminLog({limit: 1000});
      const denied = log.filter(r => r.outcome === "denied");
      assert.equal(denied.length, after.adminLog - before.counts.adminLog);
      assert.ok(denied.length >= tried / 2 && denied.every(r => r.actorAccountId === user.id && r.action === "gate"));
      assert.equal(log.filter(r => r.outcome === "ok" && r.action.startsWith("account.")).length, 0, "no change was made");
      // and the admin still gets in, so the routes above are real
      assert.equal((await admin.b.get("/api/admin/accounts")).status, 200);
      assert.equal((await admin.b.get("/admin")).status, 200);
    } finally { await w.close(); }
  });

  test(`DONE 2 (${kind}): a session past its expiry fails on a user route and an admin route and is not renewed`, async () => {
    const w = await world({kind});
    try {
      const {b} = await signedInAdmin(w);
      const cookie = b.cookie("hub_session");
      const first = await b.me();
      assert.equal(first.role, "admin");
      assert.equal(Date.parse(first.sessionExpiresAt), w.clock() + 30 * DAY, "30 days from sign-in");
      assert.equal((await b.get("/api/admin/accounts")).status, 200);
      // one second before the end it still works, and using it has not moved the end
      w.clock.advance(30 * DAY - 1000);
      assert.equal((await b.me()).sessionExpiresAt, first.sessionExpiresAt);
      assert.equal((await b.get("/api/admin/accounts")).status, 200);
      const sessionsBefore = (await w.store.counts()).sessions;
      // at the end it is nobody's session
      w.clock.advance(1000);
      const answers = [await b.get("/api/me"), await b.req("PATCH", "/api/me", {json: {displayName: "Late"}}), await b.req("DELETE", "/api/me", {json: {confirm: "delete"}}),
        await b.get("/api/admin/accounts"), await b.get("/api/admin/log"), await b.get("/admin"), await b.post(`/api/admin/accounts/${first.id}/role`, {json: {role: "admin"}}), await b.get("/signin")];
      assert.deepEqual(answers.map(r => r.status), [401, 401, 401, 404, 404, 404, 404, 200]);
      assert.deepEqual(answers[0].json(), {error: "signed_out"});
      assert.equal(answers[3].body, (await b.get("/no-such-thing")).body, "the admin route answers as a path that is not there");
      assert.match(answers[7].body, /<h1>Sign in<\/h1>/, "the sign-in page shows nobody signed in");
      // not renewed: no answer set a cookie, the browser holds the same dead cookie, and no session was made
      for (const r of answers) assert.equal(r.headers["set-cookie"], undefined);
      assert.equal(b.cookie("hub_session"), cookie);
      assert.equal((await w.store.counts()).sessions, sessionsBefore);
      w.clock.advance(DAY);
      assert.equal(await b.me(), null, "and it stays dead");
      assert.equal((await w.store.listAccounts())[0].displayName, null, "the late change did nothing");
      // signing in again is the only way back, and it is a new session
      await signInDiscord(w, b, DISCORD_USER(9));
      assert.notEqual(b.cookie("hub_session"), cookie);
      assert.equal((await b.me()).role, "admin");
    } finally { await w.close(); }
  });

  test(`DONE 3 (${kind}): with sign-up closed a new email and a new Discord identity create no account, identity, token or mail, while an existing account signs in by both flows`, async () => {
    const w = await world({kind, signupsOpen: false});
    try {
      // two accounts from before: one that signs in by email (the first admin), one by Discord
      await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
      const known = DISCORD_USER(1), seed = "f".repeat(64);
      await w.store.signIn({provider: "discord", providerUserId: known.id}, {allowCreate: true, sessionKey: seed, sessionTtlMs: 1000});
      await w.store.endSession(seed);
      const before = await w.store.counts();
      assert.deepEqual([before.accounts, before.identities, before.sessions, before.loginTokens], [2, 2, 0, 0]);
      assert.deepEqual((await w.browser().get("/api/config")).json(), {signupsOpen: false, providers: {email: true, discord: true}});
      assert.match((await w.browser().get("/signin")).body, /New accounts are closed/, "the page says so plainly");

      // a new email address: the same answer as for a known one, and nothing written or sent
      const a = w.browser();
      const refused = await a.post("/auth/email/start", {json: {email: "New.Person@Example.test"}});
      assert.deepEqual([refused.status, refused.json()], [202, {ok: true}]);
      assert.deepEqual(await w.store.counts(), before, "no account, identity, session or token");
      assert.equal(w.mailer.sent.length, 0, "no mail");
      assert.equal((await a.post("/auth/email/verify", {json: {token: "A".repeat(43)}})).status, 400);
      assert.equal(await a.me(), null);

      // a new Discord identity: Discord says yes, the hub says no
      const d = w.browser();
      const hops = await signInDiscord(w, d, DISCORD_USER(2));
      assert.equal(hops.at(-1).url, `${w.base}/signin?e=closed`);
      assert.match(hops.at(-1).body, /New accounts are closed, and that Discord account does not have one here/);
      assert.equal(d.cookie("hub_session"), undefined);
      assert.equal(await d.me(), null);
      assert.deepEqual(await w.store.counts(), before, "still nothing written");
      assert.equal(w.mailer.sent.length, 0);

      // the existing account signs in by email
      const e = w.browser();
      const asked = await e.post("/auth/email/start", {json: {email: "Owner@Example.test"}});
      assert.deepEqual([asked.status, asked.json()], [refused.status, refused.json()], "the answer does not tell a known address from an unknown one");
      assert.equal(w.mailer.sent.length, 1);
      assert.equal(w.mailer.sent[0].to, "owner@example.test");
      const link = new URL(lastLink(w));
      await e.walk(link.pathname + link.search);
      const done = await e.post("/auth/email/verify", {form: {}});
      assert.deepEqual([done.status, done.headers.location], [303, "/signin"]);
      assert.equal((await e.me()).role, "admin");

      // the existing account signs in by Discord
      const k = w.browser();
      assert.equal((await signInDiscord(w, k, known)).at(-1).url, `${w.base}/signin`);
      assert.equal((await k.me()).role, "user");

      const after = await w.store.counts();
      assert.deepEqual([after.accounts, after.identities, after.sessions, after.loginTokens], [2, 2, 2, 1], "the same two accounts, now with a session each");
      // the helper used elsewhere agrees: a new address ends with no session
      assert.equal((await signInEmail(w, w.browser(), "another@example.test")).status, 202);
      assert.equal((await w.store.counts()).accounts, 2);
    } finally { await w.close(); }
  });
}
