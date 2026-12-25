// A walk through the three pages in a real browser (Chromium, through the Playwright that web/scripts installs).
// The unit tests send headers by hand; this checks what a browser really sends and shows: the Origin header on
// each form post, the cookies' flags, that the content policy blocks nothing the pages need, and that no request
// leaves this machine. It writes screenshots to the folder given as the first argument.
//
//   node scripts/browser-check.js <folder for screenshots>
//
// Everything runs in memory with a fake Discord and a mailer that keeps its mail; nothing is sent anywhere.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {world, lastLink, DISCORD_USER} from "../src/testing/world.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
if (!out) { console.error("usage: node scripts/browser-check.js <folder for screenshots>"); process.exit(2); }
fs.mkdirSync(out, {recursive: true});
const {chromium} = createRequire(path.join(here, "..", "..", "scripts", "package.json"))("playwright");

const problems = [], notes = [];
const check = (ok, what) => { (ok ? notes : problems).push(`${ok ? "ok  " : "FAIL"} ${what}`); };

const w = await world({signupsOpen: false, limits: {authPerMinute: 1000}});
// accounts from before, so the admin page has something to show
await w.store.bootstrapAdmin({provider: "email", providerUserId: "owner@example.test"});
for (const [n, name] of [[1, "Ann"], [2, "Bob"], [3, "Cleo"]]) {
  const key = String(n).repeat(64);
  await w.store.signIn({provider: "discord", providerUserId: DISCORD_USER(n).id, displayName: name}, {allowCreate: true, sessionKey: key, sessionTtlMs: 1000});
  await w.store.endSession(key);
}

const browser = await chromium.launch();
const posts = [], outside = [], consoleLines = [];
async function newPage(viewport = {width: 1280, height: 800}) {
  const context = await browser.newContext({viewport});
  const page = await context.newPage();
  page.on("request", r => {
    const u = new URL(r.url());
    if (u.origin !== w.base && u.origin !== w.fake.origin) outside.push(r.url());
    if (r.method() === "POST") posts.push({path: u.pathname, origin: r.headers().origin ?? "(none)"});
  });
  page.on("console", m => consoleLines.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", e => consoleLines.push(`pageerror: ${e.message}`));
  return {context, page};
}
let shot = 0;
const snap = async (page, name) => page.screenshot({path: path.join(out, `${String(++shot).padStart(2, "0")}-${name}.png`), fullPage: true});

try {
  // 1. the sign-in page, sign-up closed
  const {context, page} = await newPage();
  await page.goto(`${w.base}/signin`);
  check(await page.getByText("New accounts are closed. Only people who already have an account can sign in.").isVisible(), "the sign-in page says plainly that new accounts are closed");
  await snap(page, "signin-closed");

  // 2. ask for a link
  await page.getByLabel("Email address").fill("owner@example.test");
  await page.getByRole("button", {name: "Send me a sign-in link"}).click();
  await page.waitForURL("**/signin?e=sent");
  check(w.mailer.sent.length === 1, "one mail was handed to the mailer");
  await snap(page, "signin-link-sent");

  // 3. open the link: a confirm button, and the token is gone from the address
  await page.goto(lastLink(w));
  check(page.url() === `${w.base}/auth/email/verify`, `after opening the link the address holds no token (${new URL(page.url()).pathname}${new URL(page.url()).search})`);
  check((await w.store.counts()).sessions === 0, "opening the link made no session");
  await snap(page, "email-confirm");

  // 4. press the button: signed in
  await page.getByRole("button", {name: "Sign me in"}).click();
  await page.waitForURL("**/signin");
  check(await page.getByRole("heading", {name: "You are signed in"}).isVisible(), "pressing the button signs in");
  await snap(page, "signed-in");
  const cookies = await context.cookies();
  const session = cookies.find(c => c.name === "hub_session");
  check(Boolean(session) && session.httpOnly && session.sameSite === "Lax" && session.path === "/" && session.domain === "localhost", "the session cookie is HttpOnly, SameSite=Lax, Path=/ and host-only");
  check(!cookies.some(c => c.name === "hub_link"), "the link cookie is gone");
  check(await page.evaluate(() => document.cookie) === "", "no cookie can be read by a script");

  // 5. the admin page
  await page.getByRole("link", {name: "Open the admin page"}).click();
  await page.waitForURL("**/admin");
  check(await page.getByRole("heading", {name: "Accounts (4)"}).isVisible(), "the admin page lists the four accounts");
  await snap(page, "admin");

  // 6. make Ann an admin, ban Bob, try to demote the only other... then the log shows each
  // by exact case: plain text matching ignores case, and "banned" holds "ann"
  const rowOf = name => page.locator("tbody tr", {hasText: new RegExp(name)}).first();
  // press a button in the table and wait for the page that the answer leads to
  const press = (name, button, lands) => Promise.all([
    page.waitForResponse(r => r.url() === `${w.base}/admin?r=${lands}` && r.status() === 200),
    rowOf(name).getByRole("button", {name: button, exact: true}).click(),
  ]);
  await press("Ann", "Make admin", "ok");
  await press("Bob", "Ban", "ok");
  await press("Ann", "Ban", "is_admin");
  check(await page.getByText("an admin cannot be banned").isVisible(), "banning an admin is refused with a plain sentence");
  const roles = (await w.store.listAccounts()).map(a => `${a.displayName ?? "owner"}: ${a.role}${a.bannedAt ? " banned" : ""}`).sort().join(", ");
  check(roles === "Ann: admin, Bob: user banned, Cleo: user, owner: admin", `the store agrees with the page (${roles})`);
  await snap(page, "admin-after-changes");

  // 7. the same page at phone width
  const phone = await newPage({width: 390, height: 844});
  await phone.context.addCookies(cookies);
  await phone.page.goto(`${w.base}/admin`);
  await snap(phone.page, "admin-phone");
  await phone.page.goto(`${w.base}/signin`);
  await snap(phone.page, "signed-in-phone");
  await phone.context.close();

  // 8. sign out
  await page.goto(`${w.base}/signin`);
  await page.getByRole("button", {name: "Sign out"}).click();
  await page.waitForURL("**/signin?e=out");
  check((await context.cookies()).every(c => c.name !== "hub_session"), "signing out removes the session cookie");
  check((await page.goto(`${w.base}/admin`)).status() === 404, "the admin page is a 404 once signed out");
  await context.close();

  // 9. Discord, a known account
  const d = await newPage();
  w.fake.user = DISCORD_USER(3);
  await d.page.goto(`${w.base}/signin`);
  await d.page.getByRole("link", {name: "Continue with Discord"}).click();
  await d.page.waitForURL("**/signin");
  check(await d.page.getByRole("heading", {name: "You are signed in"}).isVisible(), "Discord sign-in works for an account that exists");
  check((await d.page.goto(`${w.base}/admin`)).status() === 404, "a user gets a 404 at the admin page");
  await d.context.close();

  // 10. Discord, a new identity while sign-up is closed
  const n = await newPage();
  w.fake.user = DISCORD_USER(7);
  await n.page.goto(`${w.base}/auth/discord`);
  await n.page.waitForURL("**/signin?e=closed");
  check((await w.store.counts()).accounts === 4, "a new Discord identity made no account");
  await snap(n.page, "discord-refused-closed");

  // 11. a link that does not work
  await n.page.goto(`${w.base}/auth/email/verify?token=${"A".repeat(43)}`);
  await n.page.getByRole("button", {name: "Sign me in"}).click();
  await n.page.getByRole("heading", {name: "This link does not work"}).waitFor();
  await snap(n.page, "email-link-not-valid");
  await n.context.close();

  // what the browser really sent
  check(posts.length >= 6 && posts.every(p => p.origin === w.base), `every form post carried Origin ${w.base} (${posts.length} posts: ${[...new Set(posts.map(p => p.path.replace(/[0-9a-f-]{36}/, ":id")))].join(", ")})`);
  check(outside.length === 0, `no request went to any other server (${outside.length} did)`);
  check(consoleLines.length === 1 && /404/.test(consoleLines[0]) || consoleLines.filter(l => !/404|400/.test(l)).length === 0, `the browser reported no blocked style, script or policy fault (${consoleLines.filter(l => !/404|400/.test(l)).join(" | ") || "none"})`);

  // Why the confirm page is not itself "Referrer-Policy: no-referrer": measure what a browser sends from such a page.
  const seen = [];
  const probe = http.createServer((req, res) => {
    if (req.method === "POST") { seen.push(req.headers.origin ?? "(none)"); res.writeHead(200, {"content-type": "text/plain"}); return res.end("ok"); }
    const policy = new URL(req.url, "http://x").searchParams.get("p");
    res.writeHead(200, {"content-type": "text/html", "referrer-policy": policy});
    res.end('<form method="post" action="/post"><button>go</button></form>');
  });
  await new Promise(r => probe.listen(0, r));
  const p = await newPage();
  for (const policy of ["no-referrer", "same-origin"]) {
    await p.page.goto(`http://localhost:${probe.address().port}/?p=${policy}`);
    await p.page.getByRole("button").click();
    await p.page.waitForURL("**/post");
  }
  await p.context.close();
  probe.close();
  notes.push(`note a form post from a page with Referrer-Policy: no-referrer carries Origin "${seen[0]}"; from a same-origin page it carries "${seen[1].replace(/\d+$/, "<port>")}"`);
} catch (e) {
  problems.push(`FAIL the walk stopped: ${e.message.split("\n")[0]}`, ...consoleLines.map(l => `     browser: ${l}`));
} finally {
  await browser.close();
  await w.close();
}
for (const line of [...notes, ...problems]) console.log(line);
console.log(problems.length ? `${problems.length} problem(s)` : `browser check passed: ${notes.filter(n => n.startsWith("ok")).length} checks, ${shot} screenshots`);
process.exit(problems.length ? 1 : 0);
