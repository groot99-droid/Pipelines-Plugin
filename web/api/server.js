// The service: reads its settings, brings the database up to date, and listens.
import pg from "pg";
import {readConfig} from "./src/config.js";
import {migrate} from "./src/migrate.js";
import {createPgStore} from "./src/store/postgres.js";
import {createMemoryStore} from "./src/store/memory.js";
import {createHttpMailer} from "./src/mailer.js";
import {createServer} from "./src/app.js";

const log = line => console.log(line);
const config = readConfig(process.env);

let store;
if (config.databaseUrl) {
  const pool = new pg.Pool({connectionString: config.databaseUrl, max: 10});
  pool.on("error", () => log(JSON.stringify({event: "error", kind: "pool"})));
  await migrate(pool, {log: m => log(JSON.stringify({event: "migrate", note: m}))});
  store = createPgStore(pool);
} else if (!config.secureCookies && process.env.HUB_STORE === "memory") {
  // for trying the pages on a laptop: everything is forgotten when the process stops
  store = createMemoryStore();
  if (process.env.BOOTSTRAP_ADMIN) {
    const {runBootstrap} = await import("./src/bootstrap.js");
    log(JSON.stringify({event: "bootstrap", note: (await runBootstrap({env: process.env, store})).message}));
  }
} else {
  throw new Error("DATABASE_URL is not set");
}

const mailer = config.mail ? createHttpMailer(config.mail) : null;
const sweep = () => store.sweep().catch(() => log(JSON.stringify({event: "error", kind: "sweep"})));
await sweep();
setInterval(sweep, 3600000).unref();

const srv = await createServer({store, mailer, config, log, port: config.port});
log(JSON.stringify({event: "listening", port: srv.port, signupsOpen: config.signupsOpen, email: Boolean(mailer), discord: Boolean(config.discord), store: store.kind}));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    await srv.close();
    await store.close().catch(() => {});
    process.exit(0);
  });
}
