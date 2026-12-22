// A whole server for one test: a store (memory, or the test Postgres), a fake Discord, a memory mailer,
// a clock the test can move, and the log lines it wrote. A "browser" is a cookie jar that follows nothing by
// itself, so a test can look at every step.
import http from "node:http";
import {createServer} from "../app.js";
import {testConfig} from "../config.js";
import {createMemoryStore, createPgStore} from "../store/index.js";
import {createMemoryMailer} from "../mailer.js";
import {createFakeDiscord} from "./fake_discord.js";
import {fakeClock} from "./clock.js";
import {freshPool, testDatabaseUrl} from "./pg.js";

// the stores the HTTP tests run on: always memory, and Postgres too when a test database is given
export const STORES = testDatabaseUrl() ? ["memory", "postgres"] : ["memory"];

const freePort = () => new Promise(r => { const s = http.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

export async function world({kind = "memory", signupsOpen = false, mail = true, discord = true, origin = null, config = {}, limits = {}} = {}) {
  const clock = fakeClock(), lines = [];
  const store = kind === "postgres" ? createPgStore(await freshPool(), {clock}) : createMemoryStore({clock});
  const fake = await createFakeDiscord(), mailer = mail ? createMemoryMailer() : null;
  const port = await freePort();
  const base = `http://localhost:${port}`, publicOrigin = origin || base;
  const cfg = testConfig({signupsOpen, ...config});
  cfg.publicOrigin = publicOrigin;
  cfg.secureCookies = publicOrigin.startsWith("https:");
  cfg.limits = {...cfg.limits, ...limits};
  cfg.discord = discord ? {clientId: fake.clientId, clientSecret: fake.clientSecret, endpoints: fake.endpoints} : null;
  const srv = await createServer({store, mailer, clock, config: cfg, log: l => lines.push(l), port});
  const w = {kind, store, fake, mailer, clock, lines, srv, base, origin: publicOrigin, config: cfg,
    browser: () => browser(w),
    close: async () => { await srv.close(); await fake.close(); await store.close(); }};
  return w;
}

function browser(w) {
  const jar = new Map();          // name -> {value, path}
  const b = {
    jar,
    cookie: name => jar.get(name)?.value,
    cookieHeader: path => [...jar].filter(([, c]) => path.startsWith(c.path)).map(([k, c]) => `${k}=${c.value}`).join("; "),
    // one request. `url` is a path on the server, or a whole address (the fake Discord's, which gets no cookies).
    req(method, url, {headers = {}, json, form, raw, origin} = {}) {
      const u = new URL(url, w.base), own = u.origin === w.base;
      const h = {...headers};
      let body;
      if (json !== undefined) { body = JSON.stringify(json); h["content-type"] = "application/json"; }
      else if (form !== undefined) { body = new URLSearchParams(form).toString(); h["content-type"] = "application/x-www-form-urlencoded"; }
      else if (raw !== undefined) body = raw;
      if (body !== undefined) h["content-length"] = Buffer.byteLength(body);
      if (own && method !== "GET" && method !== "HEAD" && origin !== null) h.origin = origin ?? w.origin;          // a browser sends Origin with every such request
      const cookies = own ? b.cookieHeader(u.pathname) : "";
      if (cookies && !("cookie" in h)) h.cookie = cookies;
      return new Promise((resolve, reject) => {
        const r = http.request({method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: h}, res => {
          let text = "";
          res.on("data", d => text += d);
          res.on("end", () => {
            if (own) for (const c of res.headers["set-cookie"] || []) {
              const [kv, ...attrs] = c.split("; "), i = kv.indexOf("="), name = kv.slice(0, i);
              const path = (attrs.find(a => a.startsWith("Path=")) || "Path=/").slice(5);
              if (attrs.includes("Max-Age=0")) jar.delete(name); else jar.set(name, {value: kv.slice(i + 1), path});
            }
            resolve({status: res.statusCode, headers: res.headers, body: text, json: () => JSON.parse(text)});
          });
        });
        r.on("error", reject);
        r.end(body);
      });
    },
    get: (url, opts) => b.req("GET", url, opts),
    post: (url, opts) => b.req("POST", url, opts),
    // follow redirects from a first address with GETs; returns every hop
    async walk(url) {
      const hops = [];
      for (let i = 0; i < 8; i++) {
        const r = await b.get(url);
        hops.push({url, ...r});
        if (r.status !== 302 && r.status !== 303) break;
        url = new URL(r.headers.location, new URL(url, w.base)).toString();
      }
      return hops;
    },
    me: async () => { const r = await b.get("/api/me"); return r.status === 200 ? r.json() : null; },
  };
  return b;
}

// ---- the things tests do again and again ----
export const DISCORD_USER = n => ({id: String(100000000000000000n + BigInt(n)), username: `user${n}`, global_name: `User ${n}`, avatar: null});

// Sign in with Discord as `user`, as the page does it. Returns the hops.
export async function signInDiscord(w, b, user) {
  w.fake.user = user;
  return b.walk("/auth/discord");
}

// The link in the last mail sent, or null.
export function lastLink(w) {
  const m = w.mailer.sent.at(-1);
  return m ? /https?:\/\/\S+/.exec(m.text)[0] : null;
}

// Ask for a link, open it and press the button, all in browser `b`. Returns the last answer.
export async function signInEmail(w, b, email) {
  const before = w.mailer.sent.length;
  const start = await b.post("/auth/email/start", {json: {email}});
  if (start.status !== 202 || w.mailer.sent.length === before) return start;
  const link = new URL(lastLink(w));
  await b.walk(link.pathname + link.search);
  return b.post("/auth/email/verify", {form: {}});
}

// An admin, signed in through Discord in a new browser. Returns {b, id}.
export async function signedInAdmin(w, n = 9) {
  const user = DISCORD_USER(n);
  await w.store.bootstrapAdmin({provider: "discord", providerUserId: user.id});
  const b = w.browser();
  await signInDiscord(w, b, user);
  return {b, id: (await b.me()).id, user};
}

// An ordinary account from the time sign-up was open, signed in through Discord in a new browser.
export async function signedInUser(w, n = 1) {
  const user = DISCORD_USER(n);
  const seed = "0".repeat(63) + (n % 10);
  await w.store.signIn({provider: "discord", providerUserId: user.id, displayName: user.global_name}, {allowCreate: true, sessionKey: seed, sessionTtlMs: 1000});
  await w.store.endSession(seed);
  const b = w.browser();
  await signInDiscord(w, b, user);
  return {b, id: (await b.me()).id, user};
}
