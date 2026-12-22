// The HTTP layer. Everything it depends on is handed in: createServer({store, mailer, clock, config, log}).
//
// Rules kept here:
// - An account exists only after a successful sign-in. A session is made only then, always with a new id.
// - Every authenticated request looks the session up again and reads the role from the store.
// - Every request that is not a GET must carry an Origin equal to config.publicOrigin. A missing one is refused.
// - Every /admin* and /api/admin* request from anyone who is not an admin gets the same 404 as a made-up path.
// - Every answer carries Cache-Control: no-store and a Content-Security-Policy with frame-ancestors 'none'.
// - Log lines hold no id, name, address, token or cookie.
import http from "node:http";
import {randomBytes} from "node:crypto";
import {createSessions, cookieIn, sha256hex} from "./session.js";
import {createDiscord, SignInError} from "./discord.js";
import {budget, clientAddress} from "./limits.js";
import {UUID} from "./store/shared.js";
import {PAGE_CSP, signinPage, verifyPage, adminPage} from "./pages.js";

const JSON_CSP = "default-src 'none'; frame-ancestors 'none'";
const BODY_LIMIT = 8192;
const TOKEN = /^[\w-]{43}$/;
const EMAIL = /^[^\s@<>"',;:\\()[\]]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/;
const MAIL_SUBJECT = "Your sign-in link";
const mailText = link => `Open this link to sign in. It works once, for 15 minutes, in the browser you asked from.\n\n${link}\n\nIf you did not ask for this, you can ignore this message.\n`;

class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

export function createServer({store, mailer = null, clock = Date.now, config, log = () => {}, port = 0, host = undefined, fetch = globalThis.fetch} = {}) {
  if (!store || !config) throw new Error("createServer needs a store and a config");
  const secure = config.secureCookies;
  const sessions = createSessions({secret: config.sessionSecret, secure, ttlMs: config.sessionTtlMs});
  const discord = config.discord
    ? createDiscord({...config.discord, redirectUri: `${config.publicOrigin}/auth/discord/callback`, secret: config.sessionSecret, secure, fetch})
    : null;
  const authAllowed = budget(config.limits.authPerMinute, {clock});
  const deniedLogged = budget(config.limits.deniedPerMinute, {clock});
  const say = fields => log(JSON.stringify(fields));

  // the cookie of the browser that asked for an email link, and the cookie that carries an opened link to the confirm page
  const browserCookie = secure ? "__Host-hub_browser" : "hub_browser";
  const linkCookie = secure ? "__Secure-hub_link" : "hub_link";
  const flags = `HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  const setBrowser = v => `${browserCookie}=${v}; Path=/; ${flags}; Max-Age=3600`;
  const setLink = v => `${linkCookie}=${v}; Path=/auth/email; ${flags}; Max-Age=${Math.floor(config.emailTokenTtlMs / 1000)}`;
  const clearLink = `${linkCookie}=; Path=/auth/email; ${flags}; Max-Age=0`;

  // ---- answers ----
  const common = {"cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin"};
  function json(res, status, body, headers = {}) {
    res.writeHead(status, {...common, "content-security-policy": JSON_CSP, "content-type": "application/json; charset=utf-8", ...headers});
    res.end(JSON.stringify(body));
  }
  function html(res, status, body, headers = {}) {
    res.writeHead(status, {...common, "content-security-policy": PAGE_CSP, "content-type": "text/html; charset=utf-8", ...headers});
    res.end(body);
  }
  function empty(res, status, headers = {}) {
    res.writeHead(status, {...common, "content-security-policy": JSON_CSP, ...headers});
    res.end();
  }
  const redirect = (res, to, headers = {}) => empty(res, 303, {location: to, ...headers});
  // One 404 for everything that is not there, and for everything a visitor may not know is there.
  const notFound = res => json(res, 404, {error: "not_found"});

  // ---- reading a request ----
  async function readBody(req) {
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_LIMIT) throw new HttpError(413, "too_large");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (type === "application/x-www-form-urlencoded") return {form: true, data: Object.fromEntries(new URLSearchParams(text))};
    if (type === "application/json") {
      let data;
      try { data = JSON.parse(text || "{}"); } catch { throw new HttpError(400, "bad_json"); }
      if (data === null || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "bad_json");
      return {form: false, data};
    }
    if (text.length === 0) return {form: false, data: {}};
    throw new HttpError(415, "json_or_form_only");
  }
  // The signed-in account of this request, or null. A session past its expiry is nobody, and nothing renews it.
  const currentAccount = req => store.sessionAccount(sessions.read(req.headers.cookie));
  const meBody = me => ({id: me.id, displayName: me.displayName, role: me.role, createdAt: me.createdAt, sessionExpiresAt: me.expiresAt});

  // ---- the admin gate and routes ----
  async function adminRoute(req, res, url, method) {
    const path = url.pathname, me = await currentAccount(req);
    if (!me || me.role !== "admin") {
      // a signed-in account trying its luck is written to the admin log; a stranger gets one log line.
      // Both are limited, so neither the table nor the log can be filled by hammering.
      if (deniedLogged(me ? `account:${me.id}` : `address:${clientAddress(req)}`)) {
        if (me) await store.appendAdminLog({actor: "account", actorAccountId: me.id, action: "gate", outcome: "denied", method, path});
        else say({event: "admin_denied", signedIn: false, method});
      }
      return notFound(res);
    }
    const record = action => store.appendAdminLog({actor: "account", actorAccountId: me.id, action, outcome: "ok", method, path});

    if (method === "GET" && path === "/admin") {
      await record("admin.page");
      const [accounts, entries] = await Promise.all([store.listAccounts({limit: 500}), store.listAdminLog({limit: 100})]);
      return html(res, 200, adminPage({me, accounts, log: entries, note: url.searchParams.get("r")}));
    }
    if (method === "GET" && path === "/api/admin/accounts") {
      await record("accounts.list");
      return json(res, 200, {accounts: await store.listAccounts({limit: 500})});
    }
    if (method === "GET" && path === "/api/admin/log") {
      await record("log.view");
      return json(res, 200, {log: await store.listAdminLog({limit: 200})});
    }
    const change = /^\/api\/admin\/accounts\/([^/]+)\/(role|ban)$/.exec(path);
    if (method === "POST" && change) {
      const {form, data} = await readBody(req);
      const targetId = change[1].toLowerCase();
      let out;
      if (!UUID.test(targetId)) out = {status: "not_found"};
      else if (change[2] === "role") out = await store.setRole({actorId: me.id, targetId, role: String(data.role), method, path});
      else {
        const banned = data.banned === true || data.banned === "true" ? true : data.banned === false || data.banned === "false" ? false : null;
        out = banned === null ? {status: "bad_request"} : await store.setBanned({actorId: me.id, targetId, banned, method, path});
      }
      if (out.status === "denied") return notFound(res);          // demoted between the gate and the change
      say({event: "admin_change", what: change[2], result: out.status});
      if (form) return redirect(res, `/admin?r=${out.status === "bad_role" || out.status === "bad_request" ? "bad" : out.status}`);
      if (out.status === "ok") return json(res, 200, {ok: true});
      if (out.status === "not_found") return notFound(res);
      if (out.status === "bad_role" || out.status === "bad_request") return json(res, 400, {error: out.status});
      return json(res, 409, {error: out.status});
    }
    return notFound(res);
  }

  // ---- signing in ----
  function signedIn(res, result, provider, issued, extraCookies = []) {
    say({event: "signin", provider, created: result.created});
    return redirect(res, "/signin", {"set-cookie": [sessions.setCookie(issued.value), ...extraCookies]});
  }

  async function emailStart(req, res) {
    if (!mailer) return json(res, 503, {error: "not_configured"});
    const {form, data} = await readBody(req);
    if (!authAllowed(clientAddress(req))) return form ? redirect(res, "/signin?e=slow") : json(res, 429, {error: "slow_down"});
    const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    if (email.length > 254 || !EMAIL.test(email)) return form ? redirect(res, "/signin?e=bad") : json(res, 400, {error: "bad_email"});
    // the browser that asks holds a random value; its hash is kept with the link, so the link opens only here
    let nonce = cookieIn(req.headers.cookie, browserCookie);
    if (!TOKEN.test(nonce || "")) nonce = randomBytes(32).toString("base64url");
    const headers = {"set-cookie": [setBrowser(nonce)]};
    // The answer is the same whatever happens below, so it tells nobody whether an address has an account.
    const answer = () => (form ? redirect(res, "/signin?e=sent", headers) : json(res, 202, {ok: true}, headers));
    // sign-up closed: an address with no account gets no link row and no mail
    if (!config.signupsOpen && !(await store.identityExists("email", email))) { say({event: "email_link", sent: false, reason: "closed"}); return answer(); }
    const token = randomBytes(32).toString("base64url");
    const made = await store.createLoginToken({tokenKey: sha256hex(token), email, browserKey: sha256hex(nonce), ttlMs: config.emailTokenTtlMs,
      perBrowserPerHour: config.limits.emailPerBrowserPerHour, globalPerDay: config.limits.emailPerDay});
    if (made.status !== "ok") { say({event: "email_link", sent: false, reason: `limit_${made.limit}`}); return answer(); }
    // the link is built from the configured origin, never from the Host header. It is never logged.
    const link = `${config.publicOrigin}/auth/email/verify?token=${token}`;
    Promise.resolve().then(() => mailer.send({to: email, subject: MAIL_SUBJECT, text: mailText(link)}))
      .then(() => say({event: "email_link", sent: true}), () => say({event: "email_link", sent: false, reason: "mail_failed"}));
    return answer();
  }

  // Opening the link (a GET) signs nobody in, so a mail scanner that fetches it uses nothing up. The answer to
  // the address that holds the token carries Referrer-Policy: no-referrer, moves the token into a short-lived
  // cookie and sends the browser on to the same path with no token in it: a page with one button.
  // That page cannot itself be no-referrer: under that policy a browser sends "Origin: null" with a form post,
  // and the post below would be refused. Its address holds nothing secret, and it sends no referrer off-site.
  function emailVerifyPage(req, res, url) {
    const token = url.searchParams.get("token");
    if (token !== null) {
      const headers = {"referrer-policy": "no-referrer"};
      if (TOKEN.test(token)) headers["set-cookie"] = [setLink(token)];
      return redirect(res, "/auth/email/verify", headers);
    }
    const waiting = TOKEN.test(cookieIn(req.headers.cookie, linkCookie) || "");
    return html(res, waiting ? 200 : 400, verifyPage({state: waiting ? "confirm" : "invalid"}));
  }

  async function emailVerify(req, res) {
    const {form, data} = await readBody(req);
    const fail = (status, code) => (form || !data.token ? html(res, status, verifyPage({state: "invalid"}), {"set-cookie": [clearLink]}) : json(res, status, {error: code}, {"set-cookie": [clearLink]}));
    if (!authAllowed(clientAddress(req))) return fail(429, "slow_down");
    const token = typeof data.token === "string" ? data.token : cookieIn(req.headers.cookie, linkCookie);
    const nonce = cookieIn(req.headers.cookie, browserCookie);
    if (!TOKEN.test(token || "") || !TOKEN.test(nonce || "")) return fail(400, "invalid_link");
    const issued = sessions.issue();
    const out = await store.consumeLoginToken({tokenKey: sha256hex(token), browserKey: sha256hex(nonce), allowCreate: config.signupsOpen, sessionKey: issued.key, sessionTtlMs: config.sessionTtlMs});
    if (out.status !== "ok") { say({event: "signin_refused", provider: "email", reason: out.status}); return fail(400, "invalid_link"); }
    return signedIn(res, out, "email", issued, [clearLink]);
  }

  function discordStart(req, res) {
    if (!authAllowed(clientAddress(req))) return redirect(res, "/signin?e=slow");
    const {url, cookie} = discord.start();
    return redirect(res, url, {"set-cookie": [cookie]});
  }

  async function discordCallback(req, res, url) {
    const clear = {"set-cookie": [discord.clearCookie()]};
    if (!authAllowed(clientAddress(req))) return redirect(res, "/signin?e=slow", clear);
    let identity;
    try { identity = await discord.finish({query: url.searchParams, cookieHeader: req.headers.cookie}); }
    catch (e) {
      say({event: "signin_refused", provider: "discord", reason: e instanceof SignInError ? e.code : "error"});
      return redirect(res, "/signin?e=failed", clear);
    }
    const issued = sessions.issue();
    const out = await store.signIn(identity, {allowCreate: config.signupsOpen, sessionKey: issued.key, sessionTtlMs: config.sessionTtlMs});
    if (out.status !== "ok") {
      say({event: "signin_refused", provider: "discord", reason: out.status});
      return redirect(res, out.status === "closed" ? "/signin?e=closed" : "/signin?e=failed", clear);
    }
    return signedIn(res, out, "discord", issued, [discord.clearCookie()]);
  }

  // ---- the account's own routes ----
  async function patchMe(req, res, me) {
    const {data} = await readBody(req);
    // only the display name can be changed here. Anything else in the body, a role included, is ignored.
    if (!("displayName" in data)) return json(res, 400, {error: "nothing_to_change"});
    let name = data.displayName;
    if (name !== null) {
      if (typeof name !== "string") return json(res, 400, {error: "bad_name"});
      name = name.replace(/[\u0000-\u001f\u007f<>&"']/g, "").trim();
      if (name.length < 1 || [...name].length > 40) return json(res, 400, {error: "bad_name"});
    }
    await store.setDisplayName(me.id, name);
    return json(res, 200, meBody(await currentAccount(req)));
  }

  async function deleteMe(req, res, me) {
    const {data} = await readBody(req);
    if (data.confirm !== "delete") return json(res, 400, {error: "confirm_needed"});
    const out = await store.deleteAccount(me.id);
    if (out.status === "last_admin") return json(res, 409, {error: "last_admin"});
    say({event: "account_deleted"});
    return empty(res, 204, {"set-cookie": [sessions.clearCookie()]});
  }

  async function logout(req, res) {
    const {form} = await readBody(req);
    const key = sessions.read(req.headers.cookie);
    if (key) await store.endSession(key);
    const headers = {"set-cookie": [sessions.clearCookie()]};
    return form ? redirect(res, "/signin?e=out", headers) : empty(res, 204, headers);
  }

  // ---- routing ----
  async function route(req, res) {
    let url;
    try { url = new URL(req.url, config.publicOrigin); } catch { return json(res, 400, {error: "bad_request"}); }
    const method = req.method, path = url.pathname;
    // A request that changes something must come from this site's own pages: the browser says so in Origin.
    if (method !== "GET" && method !== "HEAD" && req.headers.origin !== config.publicOrigin) return json(res, 403, {error: "bad_origin"});
    if (path.startsWith("/admin") || path.startsWith("/api/admin")) return adminRoute(req, res, url, method);

    if (method === "GET") {
      if (path === "/health") {
        const ok = await store.ping().then(() => true, () => false);
        return json(res, ok ? 200 : 503, {ok});
      }
      if (path === "/api/config") return json(res, 200, {signupsOpen: config.signupsOpen, providers: {email: Boolean(mailer), discord: Boolean(discord)}});
      if (path === "/api/me") {
        const me = await currentAccount(req);
        return me ? json(res, 200, meBody(me)) : json(res, 401, {error: "signed_out"});
      }
      if (path === "/signin") {
        const me = await currentAccount(req);
        return html(res, 200, signinPage({me, signupsOpen: config.signupsOpen, emailOn: Boolean(mailer), discordOn: Boolean(discord), note: url.searchParams.get("e")}));
      }
      if (path === "/auth/email/verify") return mailer ? emailVerifyPage(req, res, url) : notFound(res);
      if (path === "/auth/discord") return discord ? discordStart(req, res) : notFound(res);
      if (path === "/auth/discord/callback") return discord ? discordCallback(req, res, url) : notFound(res);
      return notFound(res);
    }
    if (method === "POST") {
      if (path === "/auth/email/start") return emailStart(req, res);
      if (path === "/auth/email/verify") return mailer ? emailVerify(req, res) : json(res, 503, {error: "not_configured"});
      if (path === "/auth/logout") return logout(req, res);
      return notFound(res);
    }
    if ((method === "PATCH" || method === "DELETE") && path === "/api/me") {
      const me = await currentAccount(req);
      if (!me) return json(res, 401, {error: "signed_out"});
      return method === "PATCH" ? patchMe(req, res, me) : deleteMe(req, res, me);
    }
    return notFound(res);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch(e => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return json(res, e.status, {error: e.code}, {connection: "close"});
      say({event: "error", kind: e?.constructor?.name || "Error", code: typeof e?.code === "string" ? e.code : undefined});
      json(res, 500, {error: "server"});
    });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve({
      server, port: server.address().port,
      close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }),
    }));
  });
}
