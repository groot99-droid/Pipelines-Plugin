import test from "node:test";
import assert from "node:assert/strict";
import {readConfig} from "./config.js";

const SECRET = "test-secret-not-a-real-one-0123456789abcdef";
const base = {PUBLIC_ORIGIN: "https://hub.example", SESSION_SECRET: SECRET};

test("config: SIGNUPS_OPEN opens only on the exact string true, and is closed by default", () => {
  assert.equal(readConfig(base).signupsOpen, false);
  for (const v of ["TRUE", "True", "1", "yes", "on", " true", "true ", "", "false", "open"]) {
    assert.equal(readConfig({...base, SIGNUPS_OPEN: v}).signupsOpen, false, `closed for "${v}"`);
  }
  assert.equal(readConfig({...base, SIGNUPS_OPEN: "true"}).signupsOpen, true);
});

test("config: Secure cookies follow the configured origin; plain http is for localhost only", () => {
  assert.equal(readConfig(base).secureCookies, true);
  assert.equal(readConfig({...base, PUBLIC_ORIGIN: "http://localhost:8787"}).secureCookies, false);
  assert.equal(readConfig({...base, PUBLIC_ORIGIN: "http://127.0.0.1:8787"}).secureCookies, false);
  assert.throws(() => readConfig({...base, PUBLIC_ORIGIN: "http://hub.example"}), /https/);
  assert.throws(() => readConfig({...base, PUBLIC_ORIGIN: "https://hub.example/"}), /origin only/);
  assert.throws(() => readConfig({...base, PUBLIC_ORIGIN: "https://hub.example/app"}), /origin only/);
  assert.throws(() => readConfig({...base, PUBLIC_ORIGIN: "hub.example"}), /not an address|origin only|https/);
  assert.throws(() => readConfig({SESSION_SECRET: SECRET}), /PUBLIC_ORIGIN is not set/);
});

test("config: a short or missing session secret stops the start", () => {
  assert.throws(() => readConfig({...base, SESSION_SECRET: "short"}), /32 bytes/);
  assert.throws(() => readConfig({PUBLIC_ORIGIN: base.PUBLIC_ORIGIN}), /32 bytes/);
});

test("config: Discord and mail are off unless every one of their settings is there; half a set is an error", () => {
  const c = readConfig(base);
  assert.equal(c.discord, null); assert.equal(c.mail, null);
  assert.throws(() => readConfig({...base, DISCORD_CLIENT_ID: "1"}), /both/);
  assert.throws(() => readConfig({...base, MAIL_API_URL: "https://mail.example/send", MAIL_FROM: "a@example.test"}), /all of/);
  const full = readConfig({...base, DISCORD_CLIENT_ID: "1", DISCORD_CLIENT_SECRET: "made-up", MAIL_API_URL: "https://mail.example/send", MAIL_API_KEY: "made-up", MAIL_FROM: "Hub <hub@example.test>"});
  assert.deepEqual(full.discord, {clientId: "1", clientSecret: "made-up"});
  assert.equal(full.mail.from, "Hub <hub@example.test>");
});

test("config: numbers must be whole and above zero", () => {
  assert.equal(readConfig({...base, PORT: "9000", MAIL_DAILY_CAP: "7", SESSION_DAYS: "1"}).limits.emailPerDay, 7);
  assert.throws(() => readConfig({...base, PORT: "0"}), /PORT/);
  assert.throws(() => readConfig({...base, MAIL_DAILY_CAP: "many"}), /MAIL_DAILY_CAP/);
});
