// The rules every store must keep. memory.test.js and postgres.test.js both run this set.
// `make({clock})` returns a new, empty store.
import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {fakeClock} from "../testing/clock.js";

const key = () => createHash("sha256").update(randomBytes(16)).digest("hex");
const TTL = 30 * 86400000, MIN = 60000;
const ann = {provider: "discord", providerUserId: "100000000000000001", displayName: "Ann"};
const bob = {provider: "discord", providerUserId: "100000000000000002", displayName: "Bob"};
const open = k => ({allowCreate: true, sessionKey: k, sessionTtlMs: TTL});
const closed = k => ({allowCreate: false, sessionKey: k, sessionTtlMs: TTL});
const EMPTY = {accounts: 0, identities: 0, sessions: 0, loginTokens: 0, adminLog: 0};
const link = (over = {}) => ({tokenKey: key(), email: "ann@example.test", browserKey: key(), ttlMs: 15 * MIN, perBrowserPerHour: 3, globalPerDay: 50, ...over});

export function storeContract(test, label, make) {
  const t = (name, fn) => test(`${label}: ${name}`, async () => {
    const clock = fakeClock(), s = await make({clock});
    try { await fn(s, clock); } finally { await s.close(); }
  });
  const admin = async s => {
    await s.bootstrapAdmin({provider: "discord", providerUserId: "900000000000000009"});
    const k = key();
    const r = await s.signIn({provider: "discord", providerUserId: "900000000000000009"}, closed(k));
    return r.accountId;
  };

  t("sign-up closed: a new identity is refused and nothing at all is written", async s => {
    assert.deepEqual(await s.signIn(ann, closed(key())), {status: "closed"});
    assert.deepEqual(await s.counts(), EMPTY);
    assert.equal(await s.identityExists("discord", ann.providerUserId), false);
  });

  t("sign-up open: the first sign-in makes one account, the second finds it, each gets its own session", async s => {
    const k1 = key(), k2 = key();
    const a = await s.signIn(ann, open(k1));
    assert.equal(a.status, "ok"); assert.equal(a.created, true); assert.equal(a.role, "user");
    const b = await s.signIn(ann, open(k2));
    assert.deepEqual([b.status, b.created, b.accountId], ["ok", false, a.accountId]);
    assert.deepEqual(await s.counts(), {...EMPTY, accounts: 1, identities: 1, sessions: 2});
    const me = await s.sessionAccount(k1);
    assert.deepEqual([me.id, me.role, me.displayName], [a.accountId, "user", "Ann"]);
    const other = await s.signIn(bob, open(key()));
    assert.notEqual(other.accountId, a.accountId);
  });

  t("sign-up closed: an identity that already exists still signs in", async s => {
    const first = await s.signIn(ann, open(key()));
    const k = key(), again = await s.signIn(ann, closed(k));
    assert.deepEqual([again.status, again.created, again.accountId], ["ok", false, first.accountId]);
    assert.equal((await s.sessionAccount(k)).id, first.accountId);
  });

  t("a session ends at its fixed expiry and reading it never moves the expiry", async (s, clock) => {
    const k = key();
    await s.signIn(ann, {allowCreate: true, sessionKey: k, sessionTtlMs: 1000});
    const first = await s.sessionAccount(k);
    clock.advance(600);
    const second = await s.sessionAccount(k);
    assert.ok(second, "alive before the expiry");
    assert.equal(second.expiresAt, first.expiresAt, "the expiry did not move");
    clock.advance(400);
    assert.equal(await s.sessionAccount(k), null, "gone at the expiry, though it was read 400 ms before");
    clock.advance(10000);
    assert.equal(await s.sessionAccount(k), null);
  });

  t("an unknown session key, an empty one and an ended session are all nobody", async s => {
    const k = key();
    await s.signIn(ann, open(k));
    assert.equal(await s.sessionAccount(key()), null);
    assert.equal(await s.sessionAccount(null), null);
    await s.endSession(k);
    assert.equal(await s.sessionAccount(k), null);
    await s.endSession(k);
  });

  t("display name: set and cleared", async s => {
    const k = key(), a = await s.signIn(ann, open(k));
    assert.equal(await s.setDisplayName(a.accountId, "Annie"), true);
    assert.equal((await s.sessionAccount(k)).displayName, "Annie");
    assert.equal(await s.setDisplayName(a.accountId, null), true);
    assert.equal((await s.sessionAccount(k)).displayName, null);
  });

  t("email link: works once, in the browser that asked, before it expires", async (s, clock) => {
    const l = link();
    assert.deepEqual(await s.createLoginToken(l), {status: "ok"});
    const use = (over = {}) => s.consumeLoginToken({tokenKey: l.tokenKey, browserKey: l.browserKey, allowCreate: true, sessionKey: key(), sessionTtlMs: TTL, ...over});
    assert.deepEqual(await use({browserKey: key()}), {status: "invalid"}, "another browser");
    assert.deepEqual(await use({tokenKey: key()}), {status: "invalid"}, "a made-up token");
    const k = key(), ok = await use({sessionKey: k});
    assert.deepEqual([ok.status, ok.created], ["ok", true], "the wrong browser did not use it up");
    assert.equal((await s.sessionAccount(k)).id, ok.accountId);
    assert.deepEqual(await use(), {status: "invalid"}, "a second use");
    assert.equal(await s.identityExists("email", "ann@example.test"), true);
    const late = link();
    await s.createLoginToken(late);
    clock.advance(15 * MIN);
    assert.deepEqual(await s.consumeLoginToken({tokenKey: late.tokenKey, browserKey: late.browserKey, allowCreate: true, sessionKey: key(), sessionTtlMs: TTL}), {status: "invalid"}, "expired");
    assert.equal((await s.counts()).sessions, 1);
  });

  t("email link with sign-up closed: a new address gets no account even with a valid link; a known one signs in", async s => {
    const fresh = link({email: "new@example.test"});
    await s.createLoginToken(fresh);
    assert.deepEqual(await s.consumeLoginToken({tokenKey: fresh.tokenKey, browserKey: fresh.browserKey, allowCreate: false, sessionKey: key(), sessionTtlMs: TTL}), {status: "closed"});
    assert.deepEqual(await s.counts(), {...EMPTY, loginTokens: 1});
    await s.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
    const l = link({email: "owner@example.test"}), k = key();
    await s.createLoginToken(l);
    const r = await s.consumeLoginToken({tokenKey: l.tokenKey, browserKey: l.browserKey, allowCreate: false, sessionKey: k, sessionTtlMs: TTL});
    assert.deepEqual([r.status, r.role, r.created], ["ok", "admin", false]);
    assert.equal((await s.sessionAccount(k)).role, "admin");
  });

  t("email link limits: three an hour for one address from one browser; a stranger's requests do not count against another browser", async (s, clock) => {
    const mine = key(), stranger = key();
    for (let i = 0; i < 3; i++) assert.deepEqual(await s.createLoginToken(link({browserKey: stranger})), {status: "ok"});
    assert.deepEqual(await s.createLoginToken(link({browserKey: stranger})), {status: "limited", limit: "browser"});
    assert.deepEqual(await s.createLoginToken(link({browserKey: mine})), {status: "ok"}, "the owner of the address is not locked out");
    assert.deepEqual(await s.createLoginToken(link({browserKey: stranger, email: "other@example.test"})), {status: "ok"}, "the limit is for one address");
    clock.advance(3600000);
    assert.deepEqual(await s.createLoginToken(link({browserKey: stranger})), {status: "ok"}, "an hour later");
  });

  t("email link limits: the daily cap counts every link and lifts after a day", async (s, clock) => {
    for (let i = 0; i < 5; i++) assert.equal((await s.createLoginToken(link({browserKey: key(), globalPerDay: 5}))).status, "ok");
    assert.deepEqual(await s.createLoginToken(link({browserKey: key(), globalPerDay: 5})), {status: "limited", limit: "day"});
    assert.equal((await s.counts()).loginTokens, 5);
    clock.advance(86400000);
    assert.equal((await s.createLoginToken(link({browserKey: key(), globalPerDay: 5}))).status, "ok");
  });

  t("first admin: made once, refused when one exists, and written to the log as the command line", async s => {
    assert.deepEqual(await s.bootstrapAdmin({provider: "discord", providerUserId: "900000000000000009"}), {status: "created"});
    assert.deepEqual(await s.bootstrapAdmin({provider: "email", providerUserId: "second@example.test"}), {status: "exists"});
    assert.deepEqual(await s.bootstrapAdmin({provider: "discord", providerUserId: "900000000000000009"}), {status: "exists"});
    assert.deepEqual(await s.counts(), {...EMPTY, accounts: 1, identities: 1, adminLog: 1});
    const [row] = await s.listAdminLog();
    assert.deepEqual([row.actor, row.actorAccountId, row.action, row.outcome, row.detail.provider], ["cli", null, "admin.bootstrap", "ok", "discord"]);
    const accounts = await s.listAccounts();
    assert.equal(accounts[0].role, "admin"); assert.equal(row.targetAccountId, accounts[0].id);
    assert.deepEqual(accounts[0].identities, [{provider: "discord", providerUserId: "900000000000000009"}]);
  });

  t("first admin: an identity that already has an account is promoted, not doubled", async s => {
    const a = await s.signIn(ann, open(key()));
    assert.deepEqual(await s.bootstrapAdmin({provider: "discord", providerUserId: ann.providerUserId}), {status: "promoted"});
    const accounts = await s.listAccounts();
    assert.deepEqual(accounts.map(x => [x.id, x.role]), [[a.accountId, "admin"]]);
  });

  t("role change: only an admin can, the change and its log row come together, and the last admin stays", async s => {
    const adminId = await admin(s);
    const user = await s.signIn(ann, open(key()));
    const base = (await s.counts()).adminLog;
    assert.deepEqual(await s.setRole({actorId: user.accountId, targetId: adminId, role: "user", method: "POST", path: "/x"}), {status: "denied"});
    assert.deepEqual(await s.setRole({actorId: "00000000-0000-4000-8000-000000000000", targetId: user.accountId, role: "admin"}), {status: "denied"});
    assert.equal((await s.counts()).adminLog, base, "a refused actor changes nothing; the gate logs it");
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: adminId, role: "user", method: "POST", path: "/api/admin/accounts/x/role?y=1"}), {status: "last_admin"});
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: "not-an-id", role: "admin"}), {status: "not_found"});
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: user.accountId, role: "user"}), {status: "no_change"});
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: user.accountId, role: "owner"}), {status: "bad_role"});
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: user.accountId, role: "admin", method: "POST", path: "/p"}), {status: "ok"});
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: adminId, role: "user"}), {status: "ok"}, "with a second admin the first may step down");
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: user.accountId, role: "user"}), {status: "denied"}, "and has no power the moment after");
    assert.deepEqual(await s.setRole({actorId: user.accountId, targetId: user.accountId, role: "user"}), {status: "last_admin"});
    const log = (await s.listAdminLog()).slice(0, -1).reverse();          // oldest first, without the bootstrap row
    assert.deepEqual(log.map(r => [r.action, r.outcome, r.detail.reason ?? `${r.detail.from}>${r.detail.to}`]), [
      ["account.role", "failed", "last_admin"], ["account.role", "failed", "not_found"], ["account.role", "failed", "no_change"],
      ["account.role", "ok", "user>admin"], ["account.role", "ok", "admin>user"], ["account.role", "failed", "last_admin"]]);
    assert.equal(log[0].path, "/api/admin/accounts/x/role", "the query string is not kept");
    assert.deepEqual([log[3].actor, log[3].actorAccountId, log[3].targetAccountId, log[3].method], ["account", adminId, user.accountId, "POST"]);
    const roles = Object.fromEntries((await s.listAccounts()).map(a => [a.id, a.role]));
    assert.deepEqual([roles[adminId], roles[user.accountId]], ["user", "admin"]);
  });

  t("ban: ends the account's sessions and refuses its sign-in; an admin cannot be banned; lifting it lets them back", async s => {
    const adminId = await admin(s), k = key();
    const user = await s.signIn(ann, open(k));
    assert.deepEqual(await s.setBanned({actorId: user.accountId, targetId: adminId, banned: true}), {status: "denied"});
    assert.deepEqual(await s.setBanned({actorId: adminId, targetId: adminId, banned: true}), {status: "is_admin"});
    assert.deepEqual(await s.setBanned({actorId: adminId, targetId: user.accountId, banned: false}), {status: "no_change"});
    assert.deepEqual(await s.setBanned({actorId: adminId, targetId: user.accountId, banned: true}), {status: "ok"});
    assert.equal(await s.sessionAccount(k), null);
    const before = await s.counts();
    assert.deepEqual(await s.signIn(ann, open(key())), {status: "banned"});
    assert.deepEqual(await s.counts(), before, "a banned sign-in writes nothing");
    assert.deepEqual(await s.setRole({actorId: adminId, targetId: user.accountId, role: "admin"}), {status: "banned"});
    assert.ok((await s.listAccounts()).find(a => a.id === user.accountId).bannedAt);
    assert.deepEqual(await s.setBanned({actorId: adminId, targetId: user.accountId, banned: false}), {status: "ok"});
    assert.equal((await s.signIn(ann, closed(key()))).status, "ok");
    assert.deepEqual((await s.listAdminLog()).filter(r => r.action === "account.ban").map(r => r.outcome).reverse(), ["failed", "failed", "ok", "ok"]);
  });

  t("delete account: its identities and sessions go with it; the last admin cannot delete itself", async s => {
    const adminId = await admin(s), k = key();
    const user = await s.signIn(ann, open(k));
    assert.deepEqual(await s.deleteAccount(adminId), {status: "last_admin"});
    assert.deepEqual(await s.deleteAccount(user.accountId), {status: "ok"});
    assert.deepEqual(await s.deleteAccount(user.accountId), {status: "not_found"});
    assert.equal(await s.sessionAccount(k), null);
    assert.equal(await s.identityExists("discord", ann.providerUserId), false);
    const c = await s.counts();
    assert.deepEqual([c.accounts, c.identities, c.sessions], [1, 1, 1]);
    // an admin who leaves is in the log; a user who leaves is not
    const second = await s.signIn(bob, open(key()));
    await s.setRole({actorId: adminId, targetId: second.accountId, role: "admin"});
    assert.deepEqual(await s.deleteAccount(second.accountId), {status: "ok"});
    const log = (await s.listAdminLog()).filter(r => r.action === "account.delete_self").reverse();
    assert.deepEqual(log.map(r => [r.outcome, r.actorAccountId, r.detail.reason ?? null]), [["failed", adminId, "last_admin"], ["ok", second.accountId, null]]);
  });

  t("the admin log lists newest first and appended rows keep what they were given", async s => {
    await s.appendAdminLog({actor: "account", actorAccountId: "00000000-0000-4000-8000-000000000001", action: "gate", outcome: "denied", method: "DELETE", path: "/api/admin/nothing?x=1", detail: {a: 1}});
    await s.appendAdminLog({actor: "account", action: "accounts.list", outcome: "ok"});
    const log = await s.listAdminLog({limit: 5});
    assert.deepEqual(log.map(r => r.action), ["accounts.list", "gate"]);
    assert.deepEqual([log[1].outcome, log[1].method, log[1].path, log[1].detail, log[1].targetAccountId], ["denied", "DELETE", "/api/admin/nothing", {a: 1}, null]);
    assert.ok(log[0].id > log[1].id);
    assert.equal((await s.listAdminLog({limit: 1})).length, 1);
  });

  t("sweep: removes sessions past their expiry and links older than two days, and nothing else", async (s, clock) => {
    await s.signIn(ann, {allowCreate: true, sessionKey: key(), sessionTtlMs: 1000});
    const keep = key();
    await s.signIn(ann, open(keep));
    await s.createLoginToken(link());
    clock.advance(2 * 86400000);
    await s.createLoginToken(link());
    await s.sweep();
    const c = await s.counts();
    assert.deepEqual([c.sessions, c.loginTokens, c.accounts], [1, 1, 1]);
    assert.ok(await s.sessionAccount(keep));
  });

  // races: many requests at the same moment
  t("race: twenty new sign-ins at once while closed leave nothing behind", async s => {
    const out = await Promise.all(Array.from({length: 20}, (_, i) => s.signIn({provider: "discord", providerUserId: String(200000000000000000n + BigInt(i % 4))}, closed(key()))));
    assert.ok(out.every(r => r.status === "closed"));
    assert.deepEqual(await s.counts(), EMPTY);
  });

  t("race: the same new identity twenty times at once while open is one account with twenty sessions", async s => {
    const out = await Promise.all(Array.from({length: 20}, () => s.signIn(ann, open(key()))));
    assert.ok(out.every(r => r.status === "ok"));
    assert.equal(new Set(out.map(r => r.accountId)).size, 1);
    assert.equal(out.filter(r => r.created).length, 1);
    assert.deepEqual(await s.counts(), {...EMPTY, accounts: 1, identities: 1, sessions: 20});
  });

  t("race: one link used ten times at once yields one session", async s => {
    const l = link();
    await s.createLoginToken(l);
    const out = await Promise.all(Array.from({length: 10}, () => s.consumeLoginToken({tokenKey: l.tokenKey, browserKey: l.browserKey, allowCreate: true, sessionKey: key(), sessionTtlMs: TTL})));
    assert.equal(out.filter(r => r.status === "ok").length, 1);
    assert.equal(out.filter(r => r.status === "invalid").length, 9);
    assert.deepEqual(await s.counts(), {...EMPTY, accounts: 1, identities: 1, sessions: 1, loginTokens: 1});
  });

  t("race: the first-admin step run ten times at once makes one admin and one log row", async s => {
    const out = await Promise.all(Array.from({length: 10}, (_, i) => s.bootstrapAdmin({provider: "email", providerUserId: `owner${i}@example.test`})));
    assert.equal(out.filter(r => r.status === "created").length, 1);
    assert.equal(out.filter(r => r.status === "exists").length, 9);
    assert.deepEqual(await s.counts(), {...EMPTY, accounts: 1, identities: 1, adminLog: 1});
  });

  t("race: two admins demoting each other at once leave one admin", async s => {
    const a = await admin(s), b = (await s.signIn(ann, open(key()))).accountId;
    await s.setRole({actorId: a, targetId: b, role: "admin"});
    const out = await Promise.all([s.setRole({actorId: a, targetId: b, role: "user"}), s.setRole({actorId: b, targetId: a, role: "user"})]);
    assert.deepEqual(out.map(r => r.status).sort(), ["denied", "ok"]);
    assert.equal((await s.listAccounts()).filter(x => x.role === "admin").length, 1);
  });

  t("race: the per-browser link limit holds when ten are asked for at once", async s => {
    const browserKey = key();
    const out = await Promise.all(Array.from({length: 10}, () => s.createLoginToken(link({browserKey}))));
    assert.equal(out.filter(r => r.status === "ok").length, 3);
    assert.equal((await s.counts()).loginTokens, 3);
  });
}
