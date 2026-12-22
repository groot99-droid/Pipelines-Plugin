import test from "node:test";
import assert from "node:assert/strict";
import {createSessions, cookieName, cookieIn, sha256hex} from "./session.js";

const SECRET = "test-secret-not-a-real-one-0123456789abcdef";

test("session: an issued cookie reads back to the key the store knows, and the store key is not the cookie", () => {
  const s = createSessions({secret: SECRET});
  const {value, key} = s.issue();
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(s.read(`a=b; ${s.name}=${value}; c=d`), key);
  assert.ok(!value.includes(key), "the cookie does not hold the store key");
  assert.equal(key, sha256hex(value.split(".")[0]));
  assert.notEqual(s.issue().key, key, "every session has a new id");
});

test("session: a cookie that was changed, cut, signed with another secret or under another name is refused", () => {
  const s = createSessions({secret: SECRET}), other = createSessions({secret: SECRET + "x"});
  const {value} = s.issue();
  const [id, mac] = value.split(".");
  const flipped = (id[0] === "A" ? "B" : "A") + id.slice(1);
  for (const bad of [`${flipped}.${mac}`, `${id}.${mac.slice(0, -1)}`, id, `${id}.${mac}.x`, "", ".", other.issue().value]) {
    assert.equal(s.read(`${s.name}=${bad}`), null, `refused: ${bad.slice(0, 12)}`);
  }
  assert.equal(s.read(`other_session=${value}`), null);
  assert.equal(s.read(undefined), null);
});

test("session: the cookie name and flags follow configuration, never the request", () => {
  const local = createSessions({secret: SECRET, secure: false}), prod = createSessions({secret: SECRET, secure: true});
  assert.equal(local.name, "hub_session");
  assert.equal(prod.name, "__Host-hub_session");
  assert.equal(cookieName(true), "__Host-hub_session");
  const set = prod.setCookie("v");
  assert.match(set, /^__Host-hub_session=v; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000$/);
  assert.ok(!/Domain/i.test(set), "no Domain attribute");
  assert.ok(!/Secure/.test(local.setCookie("v")));
  assert.match(prod.clearCookie(), /Max-Age=0$/);
  // a cookie issued for local http is not read as the production cookie, and the other way round
  const v = local.issue().value;
  assert.equal(prod.read(`hub_session=${v}`), null);
});

test("session: a short secret is refused", () => {
  assert.throws(() => createSessions({secret: "short"}), /32 bytes/);
  assert.throws(() => createSessions({}), /32 bytes/);
});

test("cookieIn: finds one cookie by exact name", () => {
  assert.equal(cookieIn("a=1; bb=2; b=3", "b"), "3");
  assert.equal(cookieIn("a=1", "b"), null);
});
