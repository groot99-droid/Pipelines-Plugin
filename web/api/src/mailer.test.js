import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {createMemoryMailer, createHttpMailer} from "./mailer.js";

test("memory mailer: keeps what it was asked to send", async () => {
  const m = createMemoryMailer();
  await m.send({to: "a@example.test", subject: "s", text: "t"});
  assert.deepEqual(m.sent, [{to: "a@example.test", subject: "s", text: "t"}]);
});

test("http mailer: posts JSON with the key as a Bearer token, and a refusal is an error that holds no address or key", async () => {
  const calls = [];
  let status = 200;
  const fetch = async (url, init) => { calls.push({url, init}); return new Response("{}", {status}); };
  const m = createHttpMailer({apiUrl: "https://mail.example/send", apiKey: "made-up-key", from: "Hub <hub@example.test>", fetch});
  await m.send({to: "a@example.test", subject: "Your sign-in link", text: "body"});
  assert.equal(calls[0].url, "https://mail.example/send");
  assert.deepEqual([calls[0].init.method, calls[0].init.headers.authorization, calls[0].init.headers["content-type"], calls[0].init.redirect], ["POST", "Bearer made-up-key", "application/json", "error"]);
  assert.deepEqual(JSON.parse(calls[0].init.body), {from: "Hub <hub@example.test>", to: "a@example.test", subject: "Your sign-in link", text: "body"});
  status = 422;
  await assert.rejects(m.send({to: "a@example.test", subject: "s", text: "t"}), e => e.message === "the mail service answered 422");
});

test("http mailer: needs all three settings and an https address", () => {
  assert.throws(() => createHttpMailer({apiUrl: "https://mail.example/send", apiKey: "k"}), /MAIL_FROM/);
  assert.throws(() => createHttpMailer({apiUrl: "http://mail.example/send", apiKey: "k", from: "a@example.test"}), /https/);
});
