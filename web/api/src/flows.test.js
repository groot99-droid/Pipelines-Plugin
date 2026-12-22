// Signing in by email link and by Discord, the admin routes and their log, and what the log lines hold.
import test from "node:test";
import assert from "node:assert/strict";
import {STORES, world, signedInAdmin, signedInUser, signInDiscord, signInEmail, lastLink, DISCORD_USER} from "./testing/world.js";

const each = (name, fn, opts = {}) => {
  for (const kind of STORES) test(`${name} (${kind})`, async () => {
    const w = await world({kind, ...opts});
    try { await fn(w); } finally { await w.close(); }
  });
};
const MIN = 60000;
const ask = (b, email) => b.post("/auth/email/start", {json: {email}});
const open = async (w, b) => { const link = new URL(lastLink(w)); return b.walk(link.pathname + link.search); };
const press = b => b.post("/auth/email/verify", {form: {}});

// ---- email link ----
each("email link, sign-up open: a new address gets a link and an account; the page flow works end to end", async w => {
  const b = w.browser();
  const page = await b.get("/signin");
  assert.match(page.body, /<form class="card" method="post" action="\/auth\/email\/start">/);
  assert.ok(!page.body.includes("New accounts are closed"));
  const start = await b.post("/auth/email/start", {form: {email: "  Ann@Example.Test "}});
  assert.deepEqual([start.status, start.headers.location], [303, "/signin?e=sent"]);
  assert.match((await b.get("/signin?e=sent")).body, /If that address can sign in, a link is on its way/);
  assert.equal(w.mailer.sent.length, 1);
  const mail = w.mailer.sent[0];
  assert.equal(mail.to, "ann@example.test");
  assert.equal(mail.subject, "Your sign-in link");
  assert.match(mail.text, new RegExp(`^Open this link to sign in\\. It works once, for 15 minutes, in the browser you asked from\\.\\n\\n${w.base}/auth/email/verify\\?token=[\\w-]{43}\\n\\n`));
  const hops = await open(w, b);
  assert.deepEqual(hops.map(h => h.status), [303, 200]);
  assert.match(hops[1].body, /Confirm sign-in/);
  assert.equal(await b.me(), null, "opening the link signs nobody in");
  const done = await press(b);
  assert.deepEqual([done.status, done.headers.location], [303, "/signin"]);
  const me = await b.me();
  assert.deepEqual([me.role, me.displayName], ["user", null]);
  assert.match((await b.get("/signin")).body, /You are signed in/);
  assert.equal(b.cookie("hub_link"), undefined, "the link cookie is gone");
  assert.deepEqual(await w.store.counts(), {accounts: 1, identities: 1, sessions: 1, loginTokens: 1, adminLog: 0});
  // the same address again is the same account
  const other = w.browser();
  await signInEmail(w, other, "ANN@example.test");
  assert.equal((await other.me()).id, me.id);
  assert.equal((await w.store.counts()).accounts, 1);
}, {signupsOpen: true});

each("email link: used twice, expired, opened in another browser, or made up, it signs nobody in", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  const b = w.browser();
  // another browser: the thief has the link but not the cookie of the browser that asked
  await ask(b, "owner@example.test");
  const thief = w.browser();
  await open(w, thief);
  const stolen = await press(thief);
  assert.equal(stolen.status, 400);
  assert.match(stolen.body, /This link does not work/);
  assert.equal(await thief.me(), null);
  // even holding a browser cookie of its own
  const thief2 = w.browser();
  await ask(thief2, "nobody@example.test");
  const link = new URL(lastLink(w));
  assert.equal((await thief2.post("/auth/email/verify", {json: {token: link.searchParams.get("token")}})).status, 400);
  // the thief's tries did not use the link up: the right browser still gets in, once
  await open(w, b);
  assert.equal((await press(b)).status, 303);
  assert.equal((await b.me()).role, "admin");
  const again = await b.post("/auth/email/verify", {json: {token: link.searchParams.get("token")}});
  assert.deepEqual([again.status, again.json()], [400, {error: "invalid_link"}], "a second use");
  assert.equal((await w.store.counts()).sessions, 1);
  // expired: 15 minutes
  const late = w.browser();
  await ask(late, "owner@example.test");
  w.clock.advance(15 * MIN);
  await open(w, late);
  assert.equal((await press(late)).status, 400);
  assert.equal(await late.me(), null);
  // made up, cut, or nothing at all
  const c = w.browser();
  await ask(c, "owner@example.test");
  for (const token of ["A".repeat(43), "", "x", "A".repeat(44), link.searchParams.get("token").slice(1)]) {
    assert.equal((await c.post("/auth/email/verify", {json: {token}})).status, 400);
    assert.deepEqual((await c.get(`/auth/email/verify?token=${token}`)).headers.location, "/auth/email/verify");
  }
  assert.equal((await press(w.browser())).status, 400);
  assert.equal((await w.browser().get("/auth/email/verify")).status, 400, "the confirm page with no link opened");
  assert.equal((await w.store.counts()).sessions, 1);
});

each("email link: a mail scanner that fetches the link uses nothing up", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  const b = w.browser();
  await ask(b, "owner@example.test");
  const link = new URL(lastLink(w));
  for (let i = 0; i < 3; i++) {
    const scanner = w.browser();
    const hops = await scanner.walk(link.pathname + link.search);
    assert.deepEqual(hops.map(h => h.status), [303, 200]);
    await scanner.req("HEAD", link.pathname + link.search);
  }
  assert.equal((await w.store.counts()).sessions, 0);
  await open(w, b);
  assert.equal((await press(b)).status, 303);
  assert.equal((await b.me()).role, "admin");
});

each("email link: a forged Host header or a next value never changes the link or where sign-in lands", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  const b = w.browser();
  const r = await b.post("/auth/email/start?next=https://evil.example/", {json: {email: "owner@example.test", next: "https://evil.example/", redirect: "//evil.example"}, headers: {host: "evil.example", "x-forwarded-host": "evil.example"}});
  assert.equal(r.status, 202);
  assert.ok(lastLink(w).startsWith(`${w.base}/auth/email/verify?token=`));
  assert.ok(!w.mailer.sent[0].text.includes("evil"));
  const link = new URL(lastLink(w));
  const opened = await b.get(`${link.pathname}${link.search}&next=https://evil.example/`, {headers: {host: "evil.example"}});
  assert.equal(opened.headers.location, "/auth/email/verify");
  const done = await b.post("/auth/email/verify?next=//evil.example", {form: {next: "https://evil.example/"}, headers: {host: "evil.example"}});
  assert.deepEqual([done.status, done.headers.location], [303, "/signin"]);
});

each("email link limits: a stranger cannot lock an address out; the daily cap holds; nobody is told which happened", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  // a stranger asks again and again for the owner's address from one browser: three mails, then silence, always 202
  const stranger = w.browser();
  for (let i = 0; i < 6; i++) assert.deepEqual([(await ask(stranger, "owner@example.test")).status], [202]);
  assert.equal(w.mailer.sent.length, 3);
  // the owner, in their own browser, still gets a link and signs in
  const owner = w.browser();
  assert.equal((await ask(owner, "owner@example.test")).status, 202);
  assert.equal(w.mailer.sent.length, 4);
  await open(w, owner);
  assert.equal((await press(owner)).status, 303);
  assert.equal((await owner.me()).role, "admin");
  // the cap for the whole day (6 here): two more go out, then none, whoever asks
  for (let i = 0; i < 5; i++) assert.equal((await ask(w.browser(), "owner@example.test")).status, 202);
  assert.equal(w.mailer.sent.length, 6);
  assert.equal((await w.store.counts()).loginTokens, 6);
  assert.deepEqual(w.lines.map(l => JSON.parse(l)).filter(l => l.event === "email_link" && !l.sent).map(l => l.reason), ["limit_browser", "limit_browser", "limit_browser", "limit_day", "limit_day", "limit_day"]);
  w.clock.advance(24 * 60 * MIN);
  assert.equal((await ask(w.browser(), "owner@example.test")).status, 202);
  assert.equal(w.mailer.sent.length, 7);
}, {limits: {emailPerDay: 6, authPerMinute: 1000}});

each("email link: when the mail service fails the answer is the same and the log says only that it failed", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  w.mailer.send = async () => { throw new Error("the mail service answered 500 for owner@example.test"); };
  const r = await ask(w.browser(), "owner@example.test");
  assert.deepEqual([r.status, r.json()], [202, {ok: true}]);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(w.lines.at(-1)), {event: "email_link", sent: false, reason: "mail_failed"});
});

// ---- Discord ----
each("Discord, sign-up open: there and back makes an account under the Discord name; the token is revoked; a second visit is the same account", async w => {
  const b = w.browser();
  const hops = await signInDiscord(w, b, DISCORD_USER(1));
  assert.deepEqual(hops.map(h => h.status), [303, 302, 303, 200]);
  const to = new URL(hops[0].headers.location);
  assert.equal(to.origin + to.pathname, w.fake.endpoints.authorizeUrl);
  assert.deepEqual([to.searchParams.get("response_type"), to.searchParams.get("scope"), to.searchParams.get("code_challenge_method"), to.searchParams.get("redirect_uri")],
    ["code", "identify", "S256", `${w.base}/auth/discord/callback`], "identify only: no email is asked for");
  assert.ok(to.searchParams.get("state").length >= 32 && to.searchParams.get("code_challenge").length === 43);
  assert.equal(hops[2].headers.location, "/signin");
  assert.equal(b.cookie("hub_oauth"), undefined, "the sign-in cookie is gone");
  const me = await b.me();
  assert.deepEqual([me.role, me.displayName], ["user", "User 1"]);
  assert.deepEqual(w.fake.log, ["GET /oauth2/authorize", "POST /api/oauth2/token", "GET /api/v10/users/@me", "POST /api/oauth2/token/revoke"]);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(w.fake.liveTokens(), 0, "the token was revoked, not kept");
  const second = w.browser();
  await signInDiscord(w, second, DISCORD_USER(1));
  assert.equal((await second.me()).id, me.id);
  const other = w.browser();
  await signInDiscord(w, other, DISCORD_USER(2));
  assert.notEqual((await other.me()).id, me.id);
  assert.deepEqual(await w.store.counts(), {accounts: 2, identities: 2, sessions: 3, loginTokens: 0, adminLog: 0});
}, {signupsOpen: true});

each("Discord: the way back is refused unless this browser started it, the state matches, the issuer is Discord, and Discord said yes", async w => {
  await w.store.bootstrapAdmin({provider: "discord", providerUserId: DISCORD_USER(9).id});
  w.fake.user = DISCORD_USER(9);
  const failed = async (br, url) => { const r = await br.get(url); assert.deepEqual([r.status, r.headers.location], [303, "/signin?e=failed"]); assert.equal(br.cookie("hub_session"), undefined); };
  const b = w.browser(), thief = w.browser();
  const start = await b.get("/auth/discord"), back = (await b.get(start.headers.location)).headers.location;
  await failed(thief, back);                                                     // the callback opened in a browser that never started
  const b2 = w.browser(), s2 = await b2.get("/auth/discord"), back2 = (await b2.get(s2.headers.location)).headers.location;
  thief.jar.set("hub_oauth", {value: b2.cookie("hub_oauth").replace(/.$/, c => (c === "A" ? "B" : "A")), path: "/auth"});
  await failed(thief, back2);                                                    // a cookie with a changed signature
  const b3 = w.browser(), s3 = await b3.get("/auth/discord"), back3 = new URL((await b3.get(s3.headers.location)).headers.location);
  back3.searchParams.set("state", "x".repeat(32));
  await failed(b3, back3.toString());                                            // a changed state
  w.fake.issuer = "https://evil.example";
  const b4 = w.browser(), s4 = await b4.get("/auth/discord");
  await failed(b4, (await b4.get(s4.headers.location)).headers.location);         // not from Discord
  w.fake.issuer = null; w.fake.deny = true;
  const b5 = w.browser(), s5 = await b5.get("/auth/discord");
  await failed(b5, (await b5.get(s5.headers.location)).headers.location);         // the visitor said no
  w.fake.deny = false; w.fake.failToken = true;
  const b6 = w.browser(), s6 = await b6.get("/auth/discord");
  await failed(b6, (await b6.get(s6.headers.location)).headers.location);         // Discord refuses the code
  w.fake.failToken = false;
  assert.equal((await w.store.counts()).sessions, 0);
  assert.deepEqual(w.lines.map(l => JSON.parse(l)).filter(l => l.event === "signin_refused").map(l => l.reason), ["no_start", "no_start", "state", "issuer", "denied", "token"]);
  // a code is good once: replaying a finished callback fails
  const ok = w.browser(), hops = await signInDiscord(w, ok, DISCORD_USER(9));
  assert.equal((await ok.me()).role, "admin");
  const replay = w.browser();
  await failed(replay, hops[2].url);
});

each("Discord: a banned account is refused, and nothing says why", async w => {
  const admin = await signedInAdmin(w), user = await signedInUser(w, 1);
  assert.equal((await admin.b.post(`/api/admin/accounts/${user.id}/ban`, {json: {banned: true}})).status, 200);
  assert.equal(await user.b.me(), null, "the ban ended the session at once");
  const hops = await signInDiscord(w, w.browser(), user.user);
  assert.equal(hops.at(-1).url, `${w.base}/signin?e=failed`);
  assert.equal((await admin.b.post(`/api/admin/accounts/${user.id}/ban`, {json: {banned: false}})).status, 200);
  const back = w.browser();
  await signInDiscord(w, back, user.user);
  assert.equal((await back.me()).id, user.id);
});

// ---- admin ----
each("admin: the page lists accounts and the log; changes work by form and by JSON and each writes its log row", async w => {
  const admin = await signedInAdmin(w), user = await signedInUser(w, 1);
  await w.store.signIn({provider: "email", providerUserId: "<b>x</b>@example.test"}, {allowCreate: true, sessionKey: "e".repeat(64), sessionTtlMs: 1000});          // a hostile-looking value, straight into the store
  const page = await admin.b.get("/admin");
  assert.equal(page.status, 200);
  assert.match(page.body, /<h2>Accounts \(3\)<\/h2>/);
  assert.ok(page.body.includes(user.id) && page.body.includes(admin.id) && page.body.includes(user.user.id));
  assert.ok(page.body.includes("&lt;b&gt;x&lt;/b&gt;@example.test") && !page.body.includes("<b>x</b>"), "values are escaped");
  assert.match(page.body, new RegExp(`action="/api/admin/accounts/${user.id}/role"><input type="hidden" name="role" value="admin">`));
  // by form: promote, then the page says done
  const promoted = await admin.b.post(`/api/admin/accounts/${user.id}/role`, {form: {role: "admin"}});
  assert.deepEqual([promoted.status, promoted.headers.location], [303, "/admin?r=ok"]);
  assert.match((await admin.b.get("/admin?r=ok")).body, /role="status">Done\.</);
  assert.equal((await user.b.me()).role, "admin");
  assert.equal((await user.b.get("/api/admin/accounts")).status, 200, "the new admin gets in on the next request");
  // by JSON: demote again
  const demoted = await admin.b.post(`/api/admin/accounts/${user.id}/role`, {json: {role: "user"}});
  assert.deepEqual([demoted.status, demoted.json()], [200, {ok: true}]);
  assert.equal((await user.b.get("/api/admin/accounts")).status, 404, "a demoted admin loses access on the next request");
  assert.equal((await user.b.get("/admin")).status, 404);
  // refusals
  const last = await admin.b.post(`/api/admin/accounts/${admin.id}/role`, {json: {role: "user"}});
  assert.deepEqual([last.status, last.json()], [409, {error: "last_admin"}]);
  assert.equal((await admin.b.post(`/api/admin/accounts/${admin.id}/role`, {form: {role: "user"}})).headers.location, "/admin?r=last_admin");
  assert.match((await admin.b.get("/admin?r=last_admin")).body, /this is the last admin/);
  assert.deepEqual((await admin.b.post(`/api/admin/accounts/${admin.id}/ban`, {json: {banned: true}})).json(), {error: "is_admin"});
  assert.equal((await admin.b.post(`/api/admin/accounts/${user.id}/role`, {json: {role: "owner"}})).status, 400);
  assert.equal((await admin.b.post(`/api/admin/accounts/${user.id}/ban`, {json: {banned: "maybe"}})).status, 400);
  assert.equal((await admin.b.post(`/api/admin/accounts/${user.id}/role`, {json: {role: "user"}})).status, 409);
  assert.equal((await admin.b.post("/api/admin/accounts/00000000-0000-4000-8000-000000000000/role", {json: {role: "admin"}})).status, 404);
  assert.equal((await admin.b.post("/api/admin/accounts/not-an-id/role", {json: {role: "admin"}})).status, 404);
  assert.equal((await admin.b.get("/api/admin/nothing")).status, 404);
  assert.equal((await admin.b.req("DELETE", `/api/admin/accounts/${user.id}`)).status, 404);
  assert.equal((await admin.b.me()).role, "admin");
  // the JSON lists
  const accounts = (await admin.b.get("/api/admin/accounts")).json().accounts;
  assert.deepEqual(accounts.map(a => a.role).sort(), ["admin", "user", "user"]);
  assert.deepEqual(accounts.find(a => a.id === user.id).identities, [{provider: "discord", providerUserId: user.user.id}]);
  const log = (await admin.b.get("/api/admin/log")).json().log;
  assert.equal(log[0].action, "log.view", "reading the log is itself in the log");
  const changes = log.filter(r => r.action.startsWith("account.")).reverse().map(r => [r.action, r.outcome, r.detail.reason ?? (r.detail.to || r.detail.banned)]);
  assert.deepEqual(changes, [["account.role", "ok", "admin"], ["account.role", "ok", "user"], ["account.role", "failed", "last_admin"], ["account.role", "failed", "last_admin"],
    ["account.ban", "failed", "is_admin"], ["account.role", "failed", "no_change"], ["account.role", "failed", "not_found"]]);
  const first = log.filter(r => r.action === "account.role").at(-1);
  assert.deepEqual([first.actor, first.actorAccountId, first.targetAccountId, first.method, first.path], ["account", admin.id, user.id, "POST", `/api/admin/accounts/${user.id}/role`]);
  assert.deepEqual(log.filter(r => r.outcome === "denied").map(r => [r.actorAccountId, r.path]), [[user.id, "/admin"], [user.id, "/api/admin/accounts"]], "the demoted admin's tries");
  assert.ok(log.some(r => r.action === "admin.page") && log.some(r => r.action === "accounts.list") && log.some(r => r.actor === "cli" && r.action === "admin.bootstrap"));
  const withLog = await admin.b.get("/admin");
  assert.match(withLog.body, /account\.role/);
  assert.match(withLog.body, /admin\.bootstrap/);
});

each("admin: refused tries are written down only so many times a minute, and a stranger's never reach the table", async w => {
  const user = await signedInUser(w, 1), stranger = w.browser();
  for (let i = 0; i < 10; i++) { await user.b.get("/api/admin/accounts"); await stranger.get("/api/admin/accounts"); }
  assert.equal((await w.store.counts()).adminLog, 3);
  assert.equal(w.lines.filter(l => JSON.parse(l).event === "admin_denied").length, 3);
  w.clock.advance(MIN);
  await user.b.get("/admin");
  assert.equal((await w.store.counts()).adminLog, 4);
}, {limits: {deniedPerMinute: 3}});

// ---- what the log lines hold ----
each("log lines: no id, name, address, token or cookie, through sign-ins, refusals, admin changes and failures", async w => {
  const admin = await signedInAdmin(w), user = await signedInUser(w, 1);
  const e = w.browser();
  await w.store.signIn({provider: "email", providerUserId: "known@example.test", displayName: "Known Person"}, {allowCreate: true, sessionKey: "d".repeat(64), sessionTtlMs: 1000});
  await signInEmail(w, e, "known@example.test");
  const token = new URL(lastLink(w)).searchParams.get("token");
  await ask(w.browser(), "stranger@example.test");
  await signInDiscord(w, w.browser(), DISCORD_USER(5));
  await user.b.get("/admin");
  await w.browser().get("/admin");
  await admin.b.post(`/api/admin/accounts/${user.id}/role`, {json: {role: "admin"}});
  await admin.b.post(`/api/admin/accounts/${user.id}/ban`, {json: {banned: true}});
  await e.req("PATCH", "/api/me", {json: {displayName: "Private Name"}});
  await e.req("DELETE", "/api/me", {json: {confirm: "delete"}});
  await admin.b.post("/auth/logout");
  const text = w.lines.join("\n");
  const secrets = [admin.id, user.id, admin.user.id, user.user.id, DISCORD_USER(5).id, "known@example.test", "stranger@example.test", "example.test", "Known Person", "Private Name", "User 1",
    token, admin.b.cookie("hub_session") || "never", e.cookie("hub_browser"), w.config.sessionSecret, "verify?token", w.fake.clientSecret];
  for (const s of secrets) assert.ok(!text.includes(s), `a log line holds ${String(s).slice(0, 6)}...`);
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-|\d{15,}|@|[\w-]{40,}/.test(text), "nothing shaped like an id, an address or a token");
  const events = new Set(w.lines.map(l => JSON.parse(l).event));
  for (const ev of ["signin", "signin_refused", "email_link", "admin_denied", "admin_change", "account_deleted"]) assert.ok(events.has(ev), `logged: ${ev}`);
});
