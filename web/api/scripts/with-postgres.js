// Runs the whole test set against a real Postgres that lives only for this run.
// It starts a throwaway cluster on this machine (the embedded-postgres package brings the binaries),
// makes the database hub_test, points TEST_DATABASE_URL at it, runs the tests, then stops and removes it.
// Nothing here can reach a database that holds anything: the host is always 127.0.0.1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const {default: EmbeddedPostgres} = await import("embedded-postgres");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-api-pg-"));
const port = await freePort();
const password = "local-test-only";
const cluster = new EmbeddedPostgres({databaseDir: dir, user: "postgres", password, port, persistent: false, onLog: () => {}, onError: () => {}});
let code = 1;
try {
  await cluster.initialise();
  await cluster.start();
  await cluster.createDatabase("hub_test");
  const env = {...process.env, TEST_DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/hub_test`};
  const args = ["--test", "--test-concurrency=1", "--test-force-exit", "--test-timeout=60000", ...process.argv.slice(2)];
  code = await new Promise(resolve => spawn(process.execPath, args, {cwd: path.join(here, ".."), env, stdio: "inherit"}).on("exit", c => resolve(c ?? 1)));
} finally {
  await cluster.stop().catch(() => {});
  fs.rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
