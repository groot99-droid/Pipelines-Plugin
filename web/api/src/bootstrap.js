// The one-time making of the first admin. bin/create-admin.js is the command; this is what it does.
//   --discord-id <id> | --email <address>    refuses (exit 1) when any admin exists
//   no arguments                             reads BOOTSTRAP_ADMIN ("discord:<id>" or "email:<address>");
//                                            does nothing and exits 0 when it is unset or an admin exists,
//                                            so it can run before every deploy
// Nothing it prints holds the id or the address.
const USAGE = `usage: create-admin --discord-id <id> | --email <address>
   or: BOOTSTRAP_ADMIN=discord:<id> | email:<address>  create-admin`;

export function parseIdentity(provider, value) {
  const v = String(value ?? "").trim();
  if (provider === "discord") {
    if (!/^\d{5,25}$/.test(v)) throw new Error("a Discord user id is 5 to 25 digits");
    return {provider, providerUserId: v};
  }
  if (provider === "email") {
    const address = v.toLowerCase();
    if (address.length > 254 || !/^[^\s@<>"',;:\\()[\]]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(address)) throw new Error("that does not look like an email address");
    return {provider, providerUserId: address};
  }
  throw new Error('the first admin is named by "discord" or "email"');
}

// Returns {code, message}. `store` must have bootstrapAdmin().
export async function runBootstrap({argv = [], env = {}, store}) {
  let identity, fromEnv = false;
  try {
    if (argv.length === 0) {
      fromEnv = true;
      const spec = env.BOOTSTRAP_ADMIN;
      if (!spec) return {code: 0, message: "BOOTSTRAP_ADMIN is not set: nothing to do"};
      const i = spec.indexOf(":");
      if (i < 1) throw new Error('BOOTSTRAP_ADMIN must be "discord:<id>" or "email:<address>"');
      identity = parseIdentity(spec.slice(0, i), spec.slice(i + 1));
    } else if (argv.length === 2 && argv[0] === "--discord-id") identity = parseIdentity("discord", argv[1]);
    else if (argv.length === 2 && argv[0] === "--email") identity = parseIdentity("email", argv[1]);
    else return {code: 2, message: USAGE};
  } catch (e) {
    return {code: 2, message: e.message};
  }
  const out = await store.bootstrapAdmin(identity);
  if (out.status === "exists") {
    return fromEnv ? {code: 0, message: "an admin already exists: nothing to do"} : {code: 1, message: "refused: an admin already exists. Nothing was changed."};
  }
  return {code: 0, message: out.status === "promoted"
    ? `first admin made: the existing account with that ${identity.provider} identity is now admin`
    : `first admin made: a new account that signs in with that ${identity.provider} identity`};
}
