// Every setting comes from the environment, is read once at start, and is checked here.
// The README lists each name and what it does.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DAY = 86400000;

function positiveInt(env, name, fallback) {
  if (env[name] === undefined || env[name] === "") return fallback;
  const n = Number(env[name]);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number above 0`);
  return n;
}

export function readConfig(env = process.env) {
  if (!env.PUBLIC_ORIGIN) throw new Error("PUBLIC_ORIGIN is not set (for example https://hub.example or http://localhost:8787)");
  let origin;
  try { origin = new URL(env.PUBLIC_ORIGIN); } catch { throw new Error("PUBLIC_ORIGIN is not an address"); }
  if (origin.origin !== env.PUBLIC_ORIGIN) throw new Error("PUBLIC_ORIGIN must be an origin only: scheme, host and port, with no path and no closing slash");
  const secure = origin.protocol === "https:";
  if (!secure && !(origin.protocol === "http:" && LOCAL_HOSTS.has(origin.hostname))) throw new Error("PUBLIC_ORIGIN must be https, or http on localhost");

  const sessionSecret = env.SESSION_SECRET || "";
  if (Buffer.byteLength(sessionSecret) < 32) throw new Error("SESSION_SECRET must be 32 bytes or more");

  const discordSet = [env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET].filter(Boolean).length;
  if (discordSet === 1) throw new Error("set both DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, or neither");
  const mailSet = [env.MAIL_API_URL, env.MAIL_API_KEY, env.MAIL_FROM].filter(Boolean).length;
  if (mailSet !== 0 && mailSet !== 3) throw new Error("set all of MAIL_API_URL, MAIL_API_KEY and MAIL_FROM, or none");

  return {
    publicOrigin: origin.origin,
    secureCookies: secure,                                   // from the configured origin, never from a request header
    signupsOpen: env.SIGNUPS_OPEN === "true",                // only this exact string opens sign-up
    sessionSecret,
    sessionTtlMs: positiveInt(env, "SESSION_DAYS", 30) * DAY,
    emailTokenTtlMs: 15 * 60000,
    discord: discordSet === 2 ? {clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET} : null,
    mail: mailSet === 3 ? {apiUrl: env.MAIL_API_URL, apiKey: env.MAIL_API_KEY, from: env.MAIL_FROM} : null,
    limits: {
      authPerMinute: 20,                                     // sign-in requests from one address
      emailPerBrowserPerHour: 3,                             // links for one address asked from one browser
      emailPerDay: positiveInt(env, "MAIL_DAILY_CAP", 50),   // links in all, from everyone
      deniedPerMinute: 10,                                   // refused admin requests that are written down, per sender
    },
    port: positiveInt(env, "PORT", 8787),
    databaseUrl: env.DATABASE_URL || null,
  };
}

// A complete config for tests and local runs, from a few values.
export function testConfig(over = {}) {
  return {...readConfig({PUBLIC_ORIGIN: "http://localhost:8787", SESSION_SECRET: "test-secret-not-a-real-one-0123456789abcdef"}), ...over};
}
