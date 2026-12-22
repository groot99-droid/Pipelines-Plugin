// The store kept in memory: for tests and for running the server on a laptop with no database.
// It follows the same rules as postgres.js, and both pass the same tests (contract.js).
// Every method body runs without waiting on anything, so each one is a single step, as a transaction is.
import {randomUUID} from "node:crypto";
import {UUID, HOUR, DAY, cleanPath} from "./shared.js";

export function createMemoryStore({clock = Date.now} = {}) {
  const accounts = new Map();      // id -> {id, displayName, role, bannedAt, createdAt, updatedAt}
  const identities = new Map();    // "provider:providerUserId" -> {id, accountId, provider, providerUserId, createdAt, lastUsedAt}
  const sessions = new Map();      // key -> {accountId, createdAt, expiresAt}
  const tokens = new Map();        // key -> {email, browser, createdAt, expiresAt, usedAt}
  const adminLog = [];
  const ident = (provider, id) => `${provider}:${id}`;
  const admins = () => [...accounts.values()].filter(a => a.role === "admin").length;

  function logRow(row, now) {
    adminLog.push({
      id: adminLog.length + 1, at: new Date(now).toISOString(), actor: row.actor, actorAccountId: row.actorAccountId ?? null,
      action: row.action, outcome: row.outcome, method: row.method ?? null, path: cleanPath(row.path),
      targetAccountId: row.targetAccountId ?? null, detail: row.detail ?? {},
    });
  }

  function signInNow(identity, {allowCreate, sessionKey, sessionTtlMs}, now) {
    const key = ident(identity.provider, identity.providerUserId);
    const found = identities.get(key);
    let account, created = false;
    if (found) {
      account = accounts.get(found.accountId);
      if (account.bannedAt !== null) return {status: "banned"};
      found.lastUsedAt = now;
    } else {
      if (!allowCreate) return {status: "closed"};
      account = {id: randomUUID(), displayName: identity.displayName ?? null, role: "user", bannedAt: null, createdAt: now, updatedAt: now};
      accounts.set(account.id, account);
      identities.set(key, {id: randomUUID(), accountId: account.id, provider: identity.provider, providerUserId: identity.providerUserId, createdAt: now, lastUsedAt: now});
      created = true;
    }
    sessions.set(sessionKey, {accountId: account.id, createdAt: now, expiresAt: now + sessionTtlMs});
    return {status: "ok", accountId: account.id, role: account.role, created};
  }

  function dropAccount(id) {
    accounts.delete(id);
    for (const [k, v] of identities) if (v.accountId === id) identities.delete(k);
    for (const [k, v] of sessions) if (v.accountId === id) sessions.delete(k);
  }

  return {
    kind: "memory",
    async ping() { return true; },
    async close() {},

    async signIn(identity, opts) { return signInNow(identity, opts, clock()); },

    async identityExists(provider, providerUserId) { return identities.has(ident(provider, providerUserId)); },

    async sessionAccount(sessionKey) {
      const s = sessionKey ? sessions.get(sessionKey) : null;
      if (!s || s.expiresAt <= clock()) return null;
      const a = accounts.get(s.accountId);
      if (!a || a.bannedAt !== null) return null;
      return {id: a.id, role: a.role, displayName: a.displayName, createdAt: new Date(a.createdAt).toISOString(), expiresAt: new Date(s.expiresAt).toISOString()};
    },

    async endSession(sessionKey) { sessions.delete(sessionKey); },

    async setDisplayName(accountId, name) {
      const a = accounts.get(accountId);
      if (!a) return false;
      a.displayName = name; a.updatedAt = clock();
      return true;
    },

    async deleteAccount(accountId) {
      const a = accounts.get(accountId);
      if (!a) return {status: "not_found"};
      // an admin leaving is an admin change: it goes in the log
      const row = (outcome, detail) => logRow({actor: "account", actorAccountId: accountId, action: "account.delete_self", outcome, targetAccountId: accountId, detail}, clock());
      if (a.role === "admin" && admins() <= 1) { row("failed", {reason: "last_admin"}); return {status: "last_admin"}; }
      dropAccount(accountId);
      if (a.role === "admin") row("ok", {});
      return {status: "ok"};
    },

    async createLoginToken({tokenKey, email, browserKey, ttlMs, perBrowserPerHour, globalPerDay}) {
      const now = clock();
      let sameBrowser = 0, lastDay = 0;
      for (const t of tokens.values()) {
        if (t.createdAt > now - DAY) lastDay++;
        if (t.email === email && t.browser === browserKey && t.createdAt > now - HOUR) sameBrowser++;
      }
      if (sameBrowser >= perBrowserPerHour) return {status: "limited", limit: "browser"};
      if (lastDay >= globalPerDay) return {status: "limited", limit: "day"};
      tokens.set(tokenKey, {email, browser: browserKey, createdAt: now, expiresAt: now + ttlMs, usedAt: null});
      return {status: "ok"};
    },

    async consumeLoginToken({tokenKey, browserKey, allowCreate, sessionKey, sessionTtlMs}) {
      const now = clock(), t = tokens.get(tokenKey);
      if (!t || t.browser !== browserKey || t.usedAt !== null || t.expiresAt <= now) return {status: "invalid"};
      t.usedAt = now;
      return signInNow({provider: "email", providerUserId: t.email}, {allowCreate, sessionKey, sessionTtlMs}, now);
    },

    async listAccounts({limit = 200} = {}) {
      return [...accounts.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).slice(0, limit).map(a => ({
        id: a.id, displayName: a.displayName, role: a.role,
        bannedAt: a.bannedAt === null ? null : new Date(a.bannedAt).toISOString(), createdAt: new Date(a.createdAt).toISOString(),
        identities: [...identities.values()].filter(i => i.accountId === a.id).map(i => ({provider: i.provider, providerUserId: i.providerUserId})),
      }));
    },

    async setRole({actorId, targetId, role, method, path}) {
      const now = clock(), actor = accounts.get(actorId);
      if (!actor || actor.role !== "admin" || actor.bannedAt !== null) return {status: "denied"};
      if (role !== "user" && role !== "admin") return {status: "bad_role"};
      const target = UUID.test(String(targetId)) ? accounts.get(targetId) : null;
      const row = (outcome, detail, t = target) => logRow({actor: "account", actorAccountId: actorId, action: "account.role", outcome, method, path, targetAccountId: t ? t.id : null, detail}, now);
      if (!target) { row("failed", {reason: "not_found"}); return {status: "not_found"}; }
      if (target.role === role) { row("failed", {reason: "no_change", role}); return {status: "no_change"}; }
      if (role === "admin" && target.bannedAt !== null) { row("failed", {reason: "banned"}); return {status: "banned"}; }
      if (role === "user" && admins() <= 1) { row("failed", {reason: "last_admin"}); return {status: "last_admin"}; }
      const from = target.role;
      target.role = role; target.updatedAt = now;
      row("ok", {from, to: role});
      return {status: "ok"};
    },

    async setBanned({actorId, targetId, banned, method, path}) {
      const now = clock(), actor = accounts.get(actorId);
      if (!actor || actor.role !== "admin" || actor.bannedAt !== null) return {status: "denied"};
      const target = UUID.test(String(targetId)) ? accounts.get(targetId) : null;
      const row = (outcome, detail) => logRow({actor: "account", actorAccountId: actorId, action: "account.ban", outcome, method, path, targetAccountId: target ? target.id : null, detail}, now);
      if (!target) { row("failed", {reason: "not_found"}); return {status: "not_found"}; }
      if (target.role === "admin") { row("failed", {reason: "is_admin"}); return {status: "is_admin"}; }
      if ((target.bannedAt !== null) === banned) { row("failed", {reason: "no_change", banned}); return {status: "no_change"}; }
      target.bannedAt = banned ? now : null; target.updatedAt = now;
      if (banned) for (const [k, v] of sessions) if (v.accountId === target.id) sessions.delete(k);
      row("ok", {banned});
      return {status: "ok"};
    },

    async appendAdminLog(row) { logRow(row, clock()); },

    async listAdminLog({limit = 100} = {}) { return adminLog.slice(-limit).reverse().map(r => ({...r})); },

    async bootstrapAdmin({provider, providerUserId}) {
      const now = clock();
      if (admins() > 0) return {status: "exists"};
      const found = identities.get(ident(provider, providerUserId));
      let account, status;
      if (found) {
        account = accounts.get(found.accountId);
        account.role = "admin"; account.bannedAt = null; account.updatedAt = now;
        status = "promoted";
      } else {
        account = {id: randomUUID(), displayName: null, role: "admin", bannedAt: null, createdAt: now, updatedAt: now};
        accounts.set(account.id, account);
        identities.set(ident(provider, providerUserId), {id: randomUUID(), accountId: account.id, provider, providerUserId, createdAt: now, lastUsedAt: null});
        status = "created";
      }
      logRow({actor: "cli", action: "admin.bootstrap", outcome: "ok", targetAccountId: account.id, detail: {provider, how: status}}, now);
      return {status};
    },

    async sweep() {
      const now = clock();
      for (const [k, v] of sessions) if (v.expiresAt <= now) sessions.delete(k);
      for (const [k, v] of tokens) if (v.createdAt <= now - 2 * DAY) tokens.delete(k);
    },

    // how many rows of each kind: the tests use this to prove that a refusal wrote nothing
    async counts() {
      return {accounts: accounts.size, identities: identities.size, sessions: sessions.size, loginTokens: tokens.size, adminLog: adminLog.length};
    },
  };
}
