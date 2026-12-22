// The session cookie. It holds a random id signed by the server, so only an id this server issued is accepted.
// The store is given the SHA-256 of the id, never the id itself, so a copy of the database holds no usable cookie.
// The hashing and signing are taken from the Look Over There server. What differs here: the cookie name and the
// Secure flag come from configuration (never from a request header), and the life is 30 days, fixed, not renewed.
import {createHmac, createHash, randomBytes, timingSafeEqual} from "node:crypto";

export const SESSION_TTL_MS = 30 * 86400000;
export const cookieName = secure => (secure ? "__Host-hub_session" : "hub_session");

// The value of one cookie in a Cookie header, or null.
export function cookieIn(header, name) {
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
export const sha256hex = s => createHash("sha256").update(s).digest("hex");

export function createSessions({secret, secure = false, ttlMs = SESSION_TTL_MS} = {}) {
  if (!secret || (typeof secret === "string" ? Buffer.byteLength(secret) : secret.length) < 32) {
    throw new Error("the session secret must be 32 bytes or more");
  }
  const name = cookieName(secure);
  const sign = id => createHmac("sha256", secret).update(`session.${id}`).digest("base64url");
  const attrs = `Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  return {
    name,
    ttlMs,
    // a new cookie value, and the key the store will know it by
    issue() {
      const id = randomBytes(32).toString("base64url");
      return {value: `${id}.${sign(id)}`, key: sha256hex(id)};
    },
    // the store key of the session in a Cookie header, or null when there is none or it was not issued here
    read(header) {
      const raw = cookieIn(header, name);
      if (!raw) return null;
      const [id, mac, more] = raw.split(".");
      if (more !== undefined || !/^[\w-]{43}$/.test(id || "") || !/^[\w-]{43}$/.test(mac || "")) return null;
      const a = Buffer.from(mac), b = Buffer.from(sign(id));
      return a.length === b.length && timingSafeEqual(a, b) ? sha256hex(id) : null;
    },
    setCookie: value => `${name}=${value}; ${attrs}; Max-Age=${Math.floor(ttlMs / 1000)}`,
    clearCookie: () => `${name}=; ${attrs}; Max-Age=0`,
  };
}
