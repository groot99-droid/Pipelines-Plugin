// A stand-in for Discord, for tests only. Taken as it is from the Look Over There server. It does what Discord's OAuth2 page says
// and refuses what that page says Discord refuses, so the sign-in code is held to the same shape. `user` is who signs in next; `log` is what it was asked.
import http from "node:http";
import {createHash} from "node:crypto";

export function createFakeDiscord({clientId = "fake-client-id", clientSecret = "fake-client-secret-not-real"} = {}) {
  const codes = new Map(), tokens = new Map(), fake = {clientId, clientSecret, user: {id: "100000000000000001", username: "ann", global_name: "Ann", avatar: "a1b2c3"}, log: [], revoked: [], deny: false, issuer: null, failToken: false};
  const send = (res, code, body, headers = {}) => { res.writeHead(code, {"content-type": "application/json", ...headers}); res.end(body === undefined ? "" : JSON.stringify(body)); };
  const body = req => new Promise(r => { let s = ""; req.on("data", d => s += d); req.on("end", () => r(s)); });
  const basicOk = req => req.headers.authorization === "Basic " + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64");
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x"), q = url.searchParams; fake.log.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/oauth2/authorize") {          // the consent screen, already answered: straight back to the redirect address
      if (q.get("response_type") !== "code" || q.get("client_id") !== clientId || q.get("scope") !== "identify" || !q.get("redirect_uri")) return send(res, 400, {error: "bad_request"});
      const back = new URL(q.get("redirect_uri")); back.searchParams.set("state", q.get("state") || ""); back.searchParams.set("iss", fake.issuer || fake.origin);
      if (fake.deny) back.searchParams.set("error", "access_denied");
      else { const code = "code-" + Math.random().toString(36).slice(2); codes.set(code, {user: fake.user, redirect: q.get("redirect_uri"), challenge: q.get("code_challenge"), method: q.get("code_challenge_method")}); back.searchParams.set("code", code); }
      res.writeHead(302, {location: back.toString()}); return res.end();
    }
    if (url.pathname === "/api/oauth2/token" && req.method === "POST") {
      if (!/^application\/x-www-form-urlencoded/.test(req.headers["content-type"] || "")) return send(res, 400, {error: "form_only"});          // Discord: JSON here returns an error
      const f = new URLSearchParams(await body(req)), c = codes.get(f.get("code")); codes.delete(f.get("code"));          // a code works once
      if (!basicOk(req)) return send(res, 401, {error: "invalid_client"});
      if (fake.failToken || !c || f.get("grant_type") !== "authorization_code" || f.get("redirect_uri") !== c.redirect) return send(res, 400, {error: "invalid_grant"});
      if (c.method !== "S256" || !f.get("code_verifier") || createHash("sha256").update(f.get("code_verifier")).digest("base64url") !== c.challenge) return send(res, 400, {error: "invalid_grant", error_description: "pkce"});
      const token = "token-" + Math.random().toString(36).slice(2); tokens.set(token, c.user);
      return send(res, 200, {access_token: token, token_type: "Bearer", expires_in: 604800, refresh_token: "refresh-" + token, scope: "identify"});
    }
    if (url.pathname === "/api/oauth2/token/revoke" && req.method === "POST") {
      const f = new URLSearchParams(await body(req)); if (!basicOk(req)) return send(res, 401, {error: "invalid_client"});
      tokens.delete(f.get("token")); fake.revoked.push(f.get("token")); return send(res, 200, {});
    }
    if (url.pathname === "/api/v10/users/@me") {
      const u = tokens.get((req.headers.authorization || "").replace(/^Bearer /, ""));
      if (!/^DiscordBot \(\S+, \S+\)$/.test(req.headers["user-agent"] || "")) return send(res, 403, {error: "user_agent"});
      return u ? send(res, 200, {...u, discriminator: "0", email: undefined}) : send(res, 401, {message: "401: Unauthorized"});
    }
    send(res, 404, {error: "not_found"});
  });
  return new Promise(resolve => server.listen(0, () => {
    fake.port = server.address().port; fake.origin = `http://localhost:${fake.port}`;
    fake.endpoints = {authorizeUrl: `${fake.origin}/oauth2/authorize`, tokenUrl: `${fake.origin}/api/oauth2/token`, revokeUrl: `${fake.origin}/api/oauth2/token/revoke`, apiBase: `${fake.origin}/api/v10`, issuer: fake.origin};
    fake.liveTokens = () => tokens.size; fake.close = () => new Promise(r => server.close(r));
    resolve(fake);
  }));
}
