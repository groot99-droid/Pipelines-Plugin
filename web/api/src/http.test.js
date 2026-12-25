// The HTTP layer's own rules: headers, Origin, cookies, limits, bodies, and what is and is not there.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {STORES, world, signedInAdmin, signedInUser, signInDiscord, signInEmail, lastLink, DISCORD_USER} from "./testing/world.js";
import {createSessions} from "./session.js";

const each = (name, fn, opts = {}) => {
  for (const kind of STORES) test(`${name} (${kind})`, async () => {
    const w = await world({kind, ...opts});
    try { await fn(w); } finally { await w.close(); }
  });
};

each("headers: every HTML and JSON answer is no-store and cannot be framed", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  const admin = w.browser();
  await admin.post("/auth/email/start", {json: {email: "owner@example.test"}});
  const link = new URL(lastLink(w));
  const answers = {
    health: await admin.get("/health"), config: await admin.get("/api/config"), signedOutMe: await admin.get("/api/me"), signin: await admin.get("/signin"),
    notThere: await admin.get("/nothing"), noOrigin: await admin.post("/auth/logout", {origin: null}), tooEarlyAdmin: await admin.get("/admin"),
    linkOpened: await admin.get(link.pathname + link.search), confirmPage: await admin.get("/auth/email/verify"),
    verified: await admin.post("/auth/email/verify", {form: {}}), me: await admin.get("/api/me"), adminPage: await admin.get("/admin"),
    accounts: await admin.get("/api/admin/accounts"), log: await admin.get("/api/admin/log"), signedInPage: await admin.get("/signin"),
    badVerify: await w.browser().post("/auth/email/verify", {form: {}}), discordStart: await w.browser().get("/auth/discord"),
    discordBack: await w.browser().get("/auth/discord/callback?code=x&state=y"), loggedOut: await admin.post("/auth/logout", {form: {}}),
  };
  assert.deepEqual(Object.fromEntries(Object.entries(answers).map(([k, r]) => [k, r.status])), {
    health: 200, config: 200, signedOutMe: 401, signin: 200, notThere: 404, noOrigin: 403, tooEarlyAdmin: 404, linkOpened: 303, confirmPage: 200,
    verified: 303, me: 200, adminPage: 200, accounts: 200, log: 200, signedInPage: 200, badVerify: 400, discordStart: 303, discordBack: 303, loggedOut: 303});
  for (const [name, r] of Object.entries(answers)) {
    assert.equal(r.headers["cache-control"], "no-store", `${name}: no-store`);
    assert.match(r.headers["content-security-policy"], /frame-ancestors 'none'/, `${name}: cannot be framed`);
    assert.match(r.headers["content-security-policy"], /default-src 'none'/, `${name}: nothing loads from elsewhere`);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    if (r.body) assert.match(r.headers["content-type"], /^(text\/html|application\/json); charset=utf-8$/, name);
  }
  for (const name of ["signin", "confirmPage", "adminPage", "signedInPage", "badVerify"]) {
    const r = answers[name];
    assert.match(r.headers["content-type"], /^text\/html/, name);
    assert.ok(!/<script|javascript:|\son[a-z]+=|https?:\/\//i.test(r.body), `${name}: no script and no address of another site`);
    assert.match(r.headers["content-security-policy"], /style-src 'sha256-[A-Za-z0-9+/=]+'; form-action 'self'; base-uri 'none'/);
    assert.ok(!/script-src|unsafe/.test(r.headers["content-security-policy"]));
  }
  // the answer to the address that holds the token: no referrer, and the token is not passed on in the address
  assert.equal(answers.linkOpened.headers["referrer-policy"], "no-referrer");
  assert.equal(answers.linkOpened.headers.location, "/auth/email/verify");
  assert.ok(!answers.confirmPage.body.includes(link.searchParams.get("token")), "the token is not in the page");
  assert.match(answers.confirmPage.body, /<form method="post" action="\/auth\/email\/verify"><button type="submit">Sign me in<\/button><\/form>/);
});

each("what is there: health, config, and with mail unset the email routes say so while Discord works", async w => {
  const b = w.browser();
  assert.deepEqual((await b.get("/health")).json(), {ok: true});
  assert.deepEqual((await b.get("/api/config")).json(), {signupsOpen: false, providers: {email: false, discord: true}});
  const start = await b.post("/auth/email/start", {json: {email: "owner@example.test"}});
  assert.deepEqual([start.status, start.json()], [503, {error: "not_configured"}]);
  assert.deepEqual((await b.post("/auth/email/verify", {json: {token: "A".repeat(43)}})).json(), {error: "not_configured"});
  assert.equal((await b.get("/auth/email/verify?token=" + "A".repeat(43))).status, 404);
  const page = (await b.get("/signin")).body;
  assert.match(page, /Sign-in by email is not set up yet/);
  assert.match(page, /href="\/auth\/discord"/);
  assert.ok(!page.includes('action="/auth/email/start"'));
  const {b: admin} = await signedInAdmin(w);
  assert.equal((await admin.me()).role, "admin", "Discord sign-in works with no mail service");
  assert.deepEqual(await w.store.counts(), {accounts: 1, identities: 1, sessions: 1, loginTokens: 0, adminLog: 1});
}, {mail: false});

each("what is there: with Discord unset its routes are not there and the page has no button", async w => {
  const b = w.browser();
  assert.deepEqual((await b.get("/api/config")).json().providers, {email: true, discord: false});
  assert.equal((await b.get("/auth/discord")).status, 404);
  assert.equal((await b.get("/auth/discord/callback?code=x")).status, 404);
  assert.ok(!(await b.get("/signin")).body.includes("Discord"));
  for (const path of ["/", "/api", "/api/me/x", "/auth/logout", "/auth/email/start", "/signin/"]) assert.equal((await b.get(path)).status, 404, `GET ${path}`);
}, {discord: false});

each("Origin: every request that is not a GET needs the configured origin; a missing, foreign, null or look-alike one is refused", async w => {
  const {b, id} = await signedInAdmin(w);
  const routes = [["POST", "/auth/logout"], ["POST", "/auth/email/start"], ["POST", "/auth/email/verify"], ["PATCH", "/api/me"], ["DELETE", "/api/me"],
    ["POST", `/api/admin/accounts/${id}/role`], ["POST", `/api/admin/accounts/${id}/ban`], ["POST", "/nothing"], ["PUT", "/api/me"]];
  const port = new URL(w.base).port;
  const bad = [null, "null", "http://evil.example", `https://localhost:${port}`, `http://localhost:${Number(port) + 1}`, `http://localhost.evil.example:${port}`, `${w.base}/`, `${w.base}.evil.example`, w.base.toUpperCase()];
  for (const [method, path] of routes) {
    for (const origin of bad) {
      const r = await b.req(method, path, {json: {email: "owner@example.test", role: "user", confirm: "delete", displayName: "X"}, origin});
      assert.deepEqual([r.status, r.json()], [403, {error: "bad_origin"}], `${method} ${path} with Origin ${origin}`);
    }
  }
  // a forged Host changes nothing: the origin is the configured one
  const forged = await b.post("/auth/logout", {headers: {host: "evil.example"}, origin: "http://evil.example"});
  assert.equal(forged.status, 403);
  // nothing above did anything
  const me = await b.me();
  assert.deepEqual([me.role, me.displayName], ["admin", null]);
  assert.equal(w.mailer.sent.length, 0);
  // GET needs no Origin, and with the right one the request goes through
  assert.equal((await b.req("PATCH", "/api/me", {json: {displayName: "Owner"}})).status, 200);
});

each("session cookie on plain local http: hub_session, HttpOnly, SameSite=Lax, Path=/, no Secure, no Domain", async w => {
  const b = w.browser();
  await w.store.bootstrapAdmin({provider: "discord", providerUserId: DISCORD_USER(9).id});
  const hops = await signInDiscord(w, b, DISCORD_USER(9));
  const set = hops.find(h => (h.headers["set-cookie"] || []).some(c => c.startsWith("hub_session="))).headers["set-cookie"].find(c => c.startsWith("hub_session="));
  assert.match(set, /^hub_session=[\w-]{43}\.[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  // a request that claims to have come over https does not change the cookie: only configuration does
  const again = w.browser();
  w.fake.user = DISCORD_USER(9);
  const start = await again.get("/auth/discord", {headers: {"x-forwarded-proto": "https"}});
  const back = await again.get(start.headers.location);
  const done = await again.get(back.headers.location, {headers: {"x-forwarded-proto": "https", "x-forwarded-ssl": "on"}});
  assert.ok(done.headers["set-cookie"].every(c => !/Secure/.test(c)));
});

each("session cookie in production: __Host-hub_session with Secure, and the other cookies are Secure too", async w => {
  await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
  const b = w.browser();
  const start = await b.post("/auth/email/start", {json: {email: "owner@example.test"}});
  assert.match(start.headers["set-cookie"][0], /^__Host-hub_browser=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=3600$/);
  const link = new URL(lastLink(w));
  assert.equal(link.origin, "https://hub.example", "the link is built from the configured origin");
  const opened = await b.get(link.pathname + link.search);
  assert.match(opened.headers["set-cookie"][0], /^__Secure-hub_link=[\w-]{43}; Path=\/auth\/email; HttpOnly; SameSite=Lax; Secure; Max-Age=900$/);
  const done = await b.post("/auth/email/verify", {form: {}});
  const set = done.headers["set-cookie"].find(c => c.startsWith("__Host-hub_session="));
  assert.match(set, /^__Host-hub_session=[\w-]{43}\.[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000$/);
  assert.ok(done.headers["set-cookie"].every(c => !/Domain/i.test(c)));
  assert.equal((await b.me()).role, "admin");
  assert.equal((await b.post("/auth/logout", {origin: w.base})).status, 403, "the address the server listens on is not the origin");
  const d = await w.browser().get("/auth/discord");
  assert.match(d.headers["set-cookie"][0], /^__Secure-hub_oauth=[^;]+; Path=\/auth; HttpOnly; SameSite=Lax; Secure; Max-Age=600$/);
  assert.equal(new URL(d.headers.location).searchParams.get("redirect_uri"), "https://hub.example/auth/discord/callback");
}, {origin: "https://hub.example"});

each("a cookie planted before sign-in is not the session afterwards, and a well-signed cookie with no session behind it is nobody", async w => {
  await w.store.bootstrapAdmin({provider: "discord", providerUserId: DISCORD_USER(9).id});
  const planted = createSessions({secret: w.config.sessionSecret}).issue().value;          // signed with the real secret, but never stored
  const b = w.browser();
  b.jar.set("hub_session", {value: planted, path: "/"});
  assert.equal((await b.get("/api/me")).status, 401);
  assert.equal((await b.get("/admin")).status, 404);
  await signInDiscord(w, b, DISCORD_USER(9));
  assert.notEqual(b.cookie("hub_session"), planted);
  assert.equal((await b.me()).role, "admin");
  const thief = w.browser();
  thief.jar.set("hub_session", {value: planted, path: "/"});
  assert.equal(await thief.me(), null, "the planted value is still nobody");
  // a cookie signed with another secret, and a cut one
  for (const value of [createSessions({secret: "another-secret-another-secret-12345678"}).issue().value, b.cookie("hub_session").slice(0, -2), "x"]) {
    const c = w.browser();
    c.jar.set("hub_session", {value, path: "/"});
    assert.equal(await c.me(), null);
  }
});

each("signing out ends the session on the server: the old cookie is nobody afterwards", async w => {
  const {b} = await signedInAdmin(w);
  const old = b.cookie("hub_session");
  const out = await b.post("/auth/logout");
  assert.equal(out.status, 204);
  assert.match(out.headers["set-cookie"][0], /^hub_session=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0$/);
  assert.equal(b.cookie("hub_session"), undefined);
  const replay = w.browser();
  replay.jar.set("hub_session", {value: old, path: "/"});
  assert.equal(await replay.me(), null);
  assert.equal((await w.store.counts()).sessions, 0);
  assert.equal((await b.post("/auth/logout")).status, 204, "signing out twice is harmless");
  const viaForm = await (await signedInUser(w, 2)).b.post("/auth/logout", {form: {}});
  assert.deepEqual([viaForm.status, viaForm.headers.location], [303, "/signin?e=out"]);
});

each("my account: only the display name changes; a role in the body is ignored", async w => {
  const admin = await signedInAdmin(w), {b, id} = await signedInUser(w, 1);
  const r = await b.req("PATCH", "/api/me", {json: {displayName: "  Ann <b>\u0007 "  , role: "admin", id: admin.id, banned_at: null, bannedAt: null}});
  assert.equal(r.status, 200);
  assert.deepEqual([r.json().displayName, r.json().role, r.json().id], ["Ann b", "user", id]);
  assert.equal((await b.req("PATCH", "/api/me", {json: {role: "admin"}})).status, 400);
  assert.equal((await b.req("PATCH", "/api/me", {form: {displayName: "Form", role: "admin"}})).status, 200);
  for (const bad of ["", "   ", "x".repeat(41), 7, ["a"], {a: 1}]) assert.equal((await b.req("PATCH", "/api/me", {json: {displayName: bad}})).status, 400);
  assert.equal((await b.req("PATCH", "/api/me", {json: {displayName: null}})).json().displayName, null);
  assert.equal((await b.me()).role, "user");
  assert.deepEqual((await w.store.listAccounts()).map(a => a.role).sort(), ["admin", "user"]);
  assert.equal((await w.browser().req("PATCH", "/api/me", {json: {displayName: "Nobody"}})).status, 401);
});

each("delete my account: needs the word, removes the account and its sessions; the last admin cannot", async w => {
  const admin = await signedInAdmin(w), {b} = await signedInUser(w, 1);
  assert.equal((await b.req("DELETE", "/api/me", {json: {}})).status, 400);
  assert.equal((await b.req("DELETE", "/api/me", {json: {confirm: "yes"}})).status, 400);
  assert.equal((await w.store.counts()).accounts, 2);
  const gone = await b.req("DELETE", "/api/me", {json: {confirm: "delete"}});
  assert.equal(gone.status, 204);
  assert.equal(await b.me(), null);
  assert.deepEqual(await w.store.counts(), {accounts: 1, identities: 1, sessions: 1, loginTokens: 0, adminLog: 1});
  const last = await admin.b.req("DELETE", "/api/me", {json: {confirm: "delete"}});
  assert.deepEqual([last.status, last.json()], [409, {error: "last_admin"}]);
  assert.equal((await admin.b.me()).role, "admin");
});

each("bodies: too large, not JSON, the wrong type and a JSON list are refused without a crash", async w => {
  const b = w.browser();
  const big = await b.post("/auth/email/start", {json: {email: "a@example.test", pad: "x".repeat(9000)}});
  assert.deepEqual([big.status, big.json()], [413, {error: "too_large"}]);
  const broken = await b.post("/auth/email/start", {raw: "{not json", headers: {"content-type": "application/json"}});
  assert.deepEqual([broken.status, broken.json()], [400, {error: "bad_json"}]);
  assert.equal((await b.post("/auth/email/start", {raw: "[1,2]", headers: {"content-type": "application/json"}})).status, 400);
  assert.equal((await b.post("/auth/email/start", {raw: "email=a@example.test", headers: {"content-type": "text/plain"}})).status, 415);
  for (const email of ["", "no-at-sign", "a@b", "a b@example.test", "a@example.test\r\nBcc: x@example.test", "<a@example.test>", "a@-example.test", "x".repeat(250) + "@example.test", null, 7, ["a@example.test"]]) {
    const r = await b.post("/auth/email/start", {json: {email}});
    assert.deepEqual([r.status, r.json()], [400, {error: "bad_email"}], `refused: ${String(email).slice(0, 20)}`);
  }
  assert.equal((await b.get("/health")).status, 200);
  assert.equal(w.mailer.sent.length, 0);
  assert.equal((await w.store.counts()).loginTokens, 0);
});

each("limits: the sign-in budget is kept per X-Real-IP; X-Forwarded-For is never read", async w => {
  const ask = (headers) => w.browser().post("/auth/email/start", {json: {email: "nobody@example.test"}, headers});
  for (let i = 0; i < 5; i++) assert.equal((await ask({"x-real-ip": "203.0.113.7"})).status, 202);
  // the same sender cannot buy a new budget by writing a different X-Forwarded-For
  assert.equal((await ask({"x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1"})).status, 429);
  assert.equal((await ask({"x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.2, 203.0.113.7"})).status, 429);
  // another address has its own budget, whatever X-Forwarded-For says
  assert.equal((await ask({"x-real-ip": "203.0.113.8", "x-forwarded-for": "203.0.113.7"})).status, 202);
  // the form gets a page instead of a number
  const page = await w.browser().post("/auth/email/start", {form: {email: "nobody@example.test"}, headers: {"x-real-ip": "203.0.113.7"}});
  assert.deepEqual([page.status, page.headers.location], [303, "/signin?e=slow"]);
  assert.equal((await w.browser().get("/auth/discord", {headers: {"x-real-ip": "203.0.113.7"}})).headers.location, "/signin?e=slow");
  // a minute later the budget is back
  w.clock.advance(60000);
  assert.equal((await ask({"x-real-ip": "203.0.113.7"})).status, 202);
}, {limits: {authPerMinute: 5}});

each("a failing store gives a plain 500 and a log line with no detail; health says not ok", async w => {
  const b = w.browser();
  const real = {ping: w.store.ping, sessionAccount: w.store.sessionAccount};
  w.store.ping = async () => { throw new Error("connection to 10.1.2.3 refused for user hub_owner"); };
  w.store.sessionAccount = async () => { throw new Error("connection to 10.1.2.3 refused for user hub_owner"); };
  const health = await b.get("/health");
  assert.deepEqual([health.status, health.json()], [503, {ok: false}]);
  const me = await b.get("/api/me");
  assert.deepEqual([me.status, me.json()], [500, {error: "server"}]);
  assert.equal(me.headers["cache-control"], "no-store");
  assert.ok(w.lines.some(l => JSON.parse(l).event === "error"));
  assert.ok(!w.lines.join("\n").includes("10.1.2.3") && !w.lines.join("\n").includes("hub_owner"));
  Object.assign(w.store, real);
  assert.equal((await b.get("/health")).status, 200);
});

test("a raw request with a broken address or method does not take the server down", async () => {
  const w = await world();
  try {
    const raw = line => new Promise(resolve => {
      const s = http.request({hostname: "localhost", port: new URL(w.base).port, method: "GET", path: line}, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      s.on("error", () => resolve("closed"));
      s.end();
    });
    assert.equal(await raw("//evil.example/admin"), 404);
    assert.equal(await raw("/%E0%A4%A"), 404);
    assert.equal(await raw("/signin?e=%3Cscript%3E"), 200);
    assert.ok(!(await w.browser().get("/signin?e=%3Cscript%3Ealert(1)%3C/script%3E")).body.includes("alert"));
    assert.ok(!(await w.browser().get("/signin?e=__proto__")).body.includes("undefined"));
    assert.equal((await w.browser().get("/health")).status, 200);
  } finally { await w.close(); }
});
