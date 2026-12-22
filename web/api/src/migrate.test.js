import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {migrationFiles} from "./migrate.js";

const tmp = files => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-mig-"));
  for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql);
  return dir;
};

test("migrations: the committed files are numbered 001 to 004 with no gap", () => {
  assert.deepEqual(migrationFiles().map(m => m.name), ["001_accounts.sql", "002_login_tokens.sql", "003_user_data.sql", "004_admin_log.sql"]);
});

test("migrations: a gap or a badly named file is refused before anything runs", () => {
  const gap = tmp({"001_a.sql": "select 1", "003_c.sql": "select 1"});
  assert.throws(() => migrationFiles(gap), /no gap/);
  const bad = tmp({"001_a.sql": "select 1", "2_b.sql": "select 1"});
  assert.throws(() => migrationFiles(bad), /NNN_words/);
  fs.rmSync(gap, {recursive: true}); fs.rmSync(bad, {recursive: true});
});
