// The store on PostgreSQL. `pool` is a pg Pool on a database that migrate() has brought up to date.
// Every time comes from the injected clock as a query value, never from the database's own now(),
// so the tests can move time. Every method that reads and then writes does both in one transaction.
import {randomUUID} from "node:crypto";
import {UUID, HOUR, DAY, cleanPath} from "./shared.js";

// Advisory lock numbers (migrate.js holds 824001).
const LOCK_ADMIN = 824002;      // role changes and the first-admin step, one at a time
const LOCK_TOKENS = 824003;     // making a sign-in link, so the limits are exact

export function createPgStore(pool, {clock = Date.now} = {}) {
  const at = ms => new Date(ms);
  const iso = d => (d === null || d === undefined ? null : new Date(d).toISOString());

  async function tx(fn) {
    const c = await pool.connect();
    try {
      await c.query("begin");
      const out = await fn(c);
      await c.query("commit");
      return out;
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  const logRow = (c, row, now) => c.query(
    `insert into admin_log (at, actor, actor_account_id, action, outcome, method, path, target_account_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [at(now), row.actor, row.actorAccountId ?? null, row.action, row.outcome, row.method ?? null, cleanPath(row.path), row.targetAccountId ?? null, JSON.stringify(row.detail ?? {})]);

  // Inside a transaction: sign in an identity that exists, or make its account when that is allowed.
  // The lock on the identity's name makes two sign-ins of one new identity at the same moment yield one account.
  async function signInTx(c, identity, {allowCreate, sessionKey, sessionTtlMs}, now) {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`identity:${identity.provider}:${identity.providerUserId}`]);
    const found = (await c.query(
      `select a.id, a.role, a.banned_at from identities i join accounts a on a.id = i.account_id
       where i.provider = $1 and i.provider_user_id = $2`, [identity.provider, identity.providerUserId])).rows[0];
    let accountId, role = "user", created = false;
    if (found) {
      if (found.banned_at !== null) return {status: "banned"};
      accountId = found.id; role = found.role;
      await c.query("update identities set last_used_at = $3 where provider = $1 and provider_user_id = $2", [identity.provider, identity.providerUserId, at(now)]);
    } else {
      if (!allowCreate) return {status: "closed"};
      accountId = randomUUID(); created = true;
      await c.query("insert into accounts (id, display_name, created_at, updated_at) values ($1, $2, $3, $3)", [accountId, identity.displayName ?? null, at(now)]);
      await c.query("insert into identities (id, account_id, provider, provider_user_id, created_at, last_used_at) values ($1, $2, $3, $4, $5, $5)",
        [randomUUID(), accountId, identity.provider, identity.providerUserId, at(now)]);
    }
    await c.query("insert into sessions (id, account_id, created_at, expires_at, last_seen_at) values ($1, $2, $3, $4, $3)", [sessionKey, accountId, at(now), at(now + sessionTtlMs)]);
    return {status: "ok", accountId, role, created};
  }

  // Inside a transaction, holding the admin lock: the actor must still be an admin at this moment.
  async function actorIsAdmin(c, actorId) {
    const a = (await c.query("select role, banned_at from accounts where id = $1 for update", [actorId])).rows[0];
    return Boolean(a && a.role === "admin" && a.banned_at === null);
  }

  return {
    kind: "postgres",
    async ping() { await pool.query("select 1"); return true; },
    async close() { await pool.end(); },

    signIn(identity, opts) { return tx(c => signInTx(c, identity, opts, clock())); },

    async identityExists(provider, providerUserId) {
      return (await pool.query("select 1 from identities where provider = $1 and provider_user_id = $2", [provider, providerUserId])).rowCount > 0;
    },

    // The account of a live session, or null. Reads only: a session is never renewed.
    async sessionAccount(sessionKey) {
      if (!sessionKey) return null;
      const r = (await pool.query(
        `select a.id, a.role, a.display_name, a.created_at, s.expires_at from sessions s join accounts a on a.id = s.account_id
         where s.id = $1 and s.expires_at > $2 and a.banned_at is null`, [sessionKey, at(clock())])).rows[0];
      return r ? {id: r.id, role: r.role, displayName: r.display_name, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at)} : null;
    },

    async endSession(sessionKey) { await pool.query("delete from sessions where id = $1", [sessionKey]); },

    async setDisplayName(accountId, name) {
      return (await pool.query("update accounts set display_name = $2, updated_at = $3 where id = $1", [accountId, name, at(clock())])).rowCount > 0;
    },

    deleteAccount(accountId) {
      return tx(async c => {
        await c.query("select pg_advisory_xact_lock($1)", [LOCK_ADMIN]);
        const a = (await c.query("select role from accounts where id = $1 for update", [accountId])).rows[0];
        if (!a) return {status: "not_found"};
        // an admin leaving is an admin change: it goes in the log, in this same transaction
        const row = (outcome, detail) => logRow(c, {actor: "account", actorAccountId: accountId, action: "account.delete_self", outcome, targetAccountId: accountId, detail}, clock());
        if (a.role === "admin" && (await c.query("select count(*)::int as n from accounts where role = 'admin'")).rows[0].n <= 1) {
          await row("failed", {reason: "last_admin"}); return {status: "last_admin"};
        }
        await c.query("delete from accounts where id = $1", [accountId]);
        if (a.role === "admin") await row("ok", {});
        return {status: "ok"};
      });
    },

    createLoginToken({tokenKey, email, browserKey, ttlMs, perBrowserPerHour, globalPerDay}) {
      const now = clock();
      return tx(async c => {
        await c.query("select pg_advisory_xact_lock($1)", [LOCK_TOKENS]);
        const n = (await c.query(
          `select count(*) filter (where email = $1 and browser = $2 and created_at > $3)::int as same_browser,
                  count(*) filter (where created_at > $4)::int as last_day from login_tokens`,
          [email, browserKey, at(now - HOUR), at(now - DAY)])).rows[0];
        if (n.same_browser >= perBrowserPerHour) return {status: "limited", limit: "browser"};
        if (n.last_day >= globalPerDay) return {status: "limited", limit: "day"};
        await c.query("insert into login_tokens (id, email, browser, created_at, expires_at) values ($1, $2, $3, $4, $5)", [tokenKey, email, browserKey, at(now), at(now + ttlMs)]);
        return {status: "ok"};
      });
    },

    // One statement marks the link used, so of two requests at the same moment only one finds it unused.
    consumeLoginToken({tokenKey, browserKey, allowCreate, sessionKey, sessionTtlMs}) {
      const now = clock();
      return tx(async c => {
        const t = (await c.query(
          "update login_tokens set used_at = $3 where id = $1 and browser = $2 and used_at is null and expires_at > $3 returning email",
          [tokenKey, browserKey, at(now)])).rows[0];
        if (!t) return {status: "invalid"};
        return signInTx(c, {provider: "email", providerUserId: t.email}, {allowCreate, sessionKey, sessionTtlMs}, now);
      });
    },

    async listAccounts({limit = 200} = {}) {
      const rows = (await pool.query(
        `select a.id, a.display_name, a.role, a.banned_at, a.created_at,
                coalesce(json_agg(json_build_object('provider', i.provider, 'providerUserId', i.provider_user_id) order by i.created_at, i.id)
                         filter (where i.id is not null), '[]') as identities
         from accounts a left join identities i on i.account_id = a.id
         group by a.id order by a.created_at, a.id limit $1`, [limit])).rows;
      return rows.map(r => ({id: r.id, displayName: r.display_name, role: r.role, bannedAt: iso(r.banned_at), createdAt: iso(r.created_at), identities: r.identities}));
    },

    // The change and its log row are one transaction: neither exists without the other.
    setRole({actorId, targetId, role, method, path}) {
      const now = clock();
      return tx(async c => {
        await c.query("select pg_advisory_xact_lock($1)", [LOCK_ADMIN]);
        if (!(await actorIsAdmin(c, actorId))) return {status: "denied"};
        if (role !== "user" && role !== "admin") return {status: "bad_role"};
        const target = UUID.test(String(targetId)) ? (await c.query("select id, role, banned_at from accounts where id = $1 for update", [targetId])).rows[0] : null;
        const row = (outcome, detail) => logRow(c, {actor: "account", actorAccountId: actorId, action: "account.role", outcome, method, path, targetAccountId: target ? target.id : null, detail}, now);
        if (!target) { await row("failed", {reason: "not_found"}); return {status: "not_found"}; }
        if (target.role === role) { await row("failed", {reason: "no_change", role}); return {status: "no_change"}; }
        if (role === "admin" && target.banned_at !== null) { await row("failed", {reason: "banned"}); return {status: "banned"}; }
        if (role === "user" && (await c.query("select count(*)::int as n from accounts where role = 'admin'")).rows[0].n <= 1) {
          await row("failed", {reason: "last_admin"}); return {status: "last_admin"};
        }
        await c.query("update accounts set role = $2, updated_at = $3 where id = $1", [target.id, role, at(now)]);
        await row("ok", {from: target.role, to: role});
        return {status: "ok"};
      });
    },

    setBanned({actorId, targetId, banned, method, path}) {
      const now = clock();
      return tx(async c => {
        await c.query("select pg_advisory_xact_lock($1)", [LOCK_ADMIN]);
        if (!(await actorIsAdmin(c, actorId))) return {status: "denied"};
        const target = UUID.test(String(targetId)) ? (await c.query("select id, role, banned_at from accounts where id = $1 for update", [targetId])).rows[0] : null;
        const row = (outcome, detail) => logRow(c, {actor: "account", actorAccountId: actorId, action: "account.ban", outcome, method, path, targetAccountId: target ? target.id : null, detail}, now);
        if (!target) { await row("failed", {reason: "not_found"}); return {status: "not_found"}; }
        if (target.role === "admin") { await row("failed", {reason: "is_admin"}); return {status: "is_admin"}; }
        if ((target.banned_at !== null) === banned) { await row("failed", {reason: "no_change", banned}); return {status: "no_change"}; }
        await c.query("update accounts set banned_at = $2, updated_at = $3 where id = $1", [target.id, banned ? at(now) : null, at(now)]);
        if (banned) await c.query("delete from sessions where account_id = $1", [target.id]);
        await row("ok", {banned});
        return {status: "ok"};
      });
    },

    async appendAdminLog(row) { await logRow(pool, row, clock()); },

    async listAdminLog({limit = 100} = {}) {
      const rows = (await pool.query(
        "select id, at, actor, actor_account_id, action, outcome, method, path, target_account_id, detail from admin_log order by id desc limit $1", [limit])).rows;
      return rows.map(r => ({id: Number(r.id), at: iso(r.at), actor: r.actor, actorAccountId: r.actor_account_id, action: r.action, outcome: r.outcome,
        method: r.method, path: r.path, targetAccountId: r.target_account_id, detail: r.detail}));
    },

    // The one-time making of the first admin. Refuses when any admin exists; the check, the change and the
    // log row share one transaction under the admin lock, so two runs at the same moment make one admin.
    bootstrapAdmin({provider, providerUserId}) {
      const now = clock();
      return tx(async c => {
        await c.query("select pg_advisory_xact_lock($1)", [LOCK_ADMIN]);
        if ((await c.query("select 1 from accounts where role = 'admin' limit 1")).rowCount > 0) return {status: "exists"};
        const found = (await c.query("select account_id from identities where provider = $1 and provider_user_id = $2", [provider, providerUserId])).rows[0];
        let accountId, status;
        if (found) {
          accountId = found.account_id; status = "promoted";
          await c.query("update accounts set role = 'admin', banned_at = null, updated_at = $2 where id = $1", [accountId, at(now)]);
        } else {
          accountId = randomUUID(); status = "created";
          await c.query("insert into accounts (id, role, created_at, updated_at) values ($1, 'admin', $2, $2)", [accountId, at(now)]);
          await c.query("insert into identities (id, account_id, provider, provider_user_id, created_at) values ($1, $2, $3, $4, $5)", [randomUUID(), accountId, provider, providerUserId, at(now)]);
        }
        await logRow(c, {actor: "cli", action: "admin.bootstrap", outcome: "ok", targetAccountId: accountId, detail: {provider, how: status}}, now);
        return {status};
      });
    },

    async sweep() {
      const now = clock();
      await pool.query("delete from sessions where expires_at <= $1", [at(now)]);
      await pool.query("delete from login_tokens where created_at <= $1", [at(now - 2 * DAY)]);
    },

    async counts() {
      const r = (await pool.query(
        `select (select count(*) from accounts)::int as accounts, (select count(*) from identities)::int as identities,
                (select count(*) from sessions)::int as sessions, (select count(*) from login_tokens)::int as "loginTokens",
                (select count(*) from admin_log)::int as "adminLog"`)).rows[0];
      return r;
    },
  };
}
