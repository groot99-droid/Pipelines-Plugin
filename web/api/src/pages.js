// The three pages the API serves itself: sign in, confirm an email link, and the admin page.
// Plain HTML and one inline stylesheet. No script at all, nothing loaded from anywhere else, and every form
// posts back to this origin. Every value shown is escaped.
import {createHash} from "node:crypto";

export const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));

const CSS = `
:root { color-scheme: light dark; --ink: #16181d; --soft: #5b6270; --paper: #f6f5f1; --card: #ffffff; --line: #d9d7cf; --mark: #b4451f; --ok: #1f6b45; }
@media (prefers-color-scheme: dark) { :root { --ink: #ecebe6; --soft: #a3a8b3; --paper: #131418; --card: #1b1d23; --line: #343741; --mark: #f08a5d; --ok: #7ccba0; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 34rem; margin: 0 auto; padding: 3rem 1.25rem 4rem; }
main.wide { max-width: 72rem; }
h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 1rem; letter-spacing: -0.01em; }
h2 { font-size: 1.05rem; margin: 2.5rem 0 0.75rem; }
p { margin: 0 0 1rem; }
.soft { color: var(--soft); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 1.25rem; margin: 0 0 1rem; }
.note { border-left: 3px solid var(--mark); padding: 0.6rem 0.9rem; background: var(--card); margin: 0 0 1.25rem; }
.note.ok { border-left-color: var(--ok); }
label { display: block; font-weight: 600; margin: 0 0 0.35rem; }
input[type=email] { width: 100%; font: inherit; color: inherit; background: var(--paper); border: 1px solid var(--line); border-radius: 4px; padding: 0.6rem 0.7rem; margin: 0 0 0.9rem; }
button, a.button { display: inline-block; font: inherit; font-weight: 600; color: var(--card); background: var(--ink); border: 1px solid var(--ink); border-radius: 4px; padding: 0.55rem 1rem; cursor: pointer; text-decoration: none; }
button.plain { color: var(--ink); background: transparent; border-color: var(--line); font-weight: 500; padding: 0.25rem 0.6rem; font-size: 0.875rem; }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid var(--mark); outline-offset: 2px; }
a { color: inherit; }
table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
th, td { text-align: left; vertical-align: top; padding: 0.5rem 0.6rem; border-bottom: 1px solid var(--line); }
th { font-weight: 600; color: var(--soft); white-space: nowrap; }
td form { display: inline; }
.scroll { overflow-x: auto; background: var(--card); border: 1px solid var(--line); border-radius: 6px; }
.scroll table { min-width: 56rem; }
code, .mono { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 0.8125rem; word-break: break-all; }
.tag { display: inline-block; border: 1px solid var(--line); border-radius: 3px; padding: 0 0.4rem; font-size: 0.75rem; }
.tag.admin, .tag.denied, .tag.failed, .tag.banned { border-color: var(--mark); color: var(--mark); }
.row { display: flex; gap: 0.75rem; flex-wrap: wrap; align-items: center; }
`;

// The stylesheet is inline, and the policy names it by its hash, so no other style and no script can run.
const STYLE_HASH = createHash("sha256").update(CSS).digest("base64");
export const PAGE_CSP = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

function page(title, body, {wide = false} = {}) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main${wide ? ' class="wide"' : ""}>
${body}
</main>
</body>
</html>
`;
}

// Fixed sentences, picked by a short key in the address. Nothing from the address itself is ever shown.
const SIGNIN_NOTES = {
  sent: ["ok", "If that address can sign in, a link is on its way. It works once, for 15 minutes, in this browser."],
  closed: ["", "New accounts are closed, and that Discord account does not have one here."],
  failed: ["", "That sign-in did not work. Please try again."],
  slow: ["", "Too many tries. Wait a minute, then try again."],
  bad: ["", "That does not look like an email address."],
  out: ["ok", "You are signed out."],
};

export function signinPage({me, signupsOpen, emailOn, discordOn, note}) {
  const n = Object.hasOwn(SIGNIN_NOTES, note ?? "") ? SIGNIN_NOTES[note] : null;
  const notice = n ? `<p class="note ${n[0]}" role="status">${esc(n[1])}</p>\n` : "";
  if (me) {
    return page("Signed in", `<h1>You are signed in</h1>
${notice}<div class="card">
<p>${me.displayName ? `Name: ${esc(me.displayName)}<br>` : ""}Role: ${esc(me.role)}</p>
<div class="row">
<form method="post" action="/auth/logout"><button type="submit">Sign out</button></form>
${me.role === "admin" ? '<a href="/admin">Open the admin page</a>' : ""}
</div>
</div>`);
  }
  const closed = signupsOpen ? "" : `<p class="note">New accounts are closed. Only people who already have an account can sign in.</p>\n`;
  const email = emailOn
    ? `<form class="card" method="post" action="/auth/email/start">
<label for="email">Email address</label>
<input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
<button type="submit">Send me a sign-in link</button>
</form>`
    : `<p class="card soft">Sign-in by email is not set up yet.</p>`;
  const discord = discordOn ? `<p><a class="button" href="/auth/discord">Continue with Discord</a></p>` : "";
  return page("Sign in", `<h1>Sign in</h1>
${notice}${closed}${email}
${discord}
<p class="soft">Signing in sets one cookie, which keeps you signed in for 30 days. There is no tracking.</p>`);
}

export function verifyPage({state}) {
  if (state === "confirm") {
    return page("Confirm sign-in", `<h1>Confirm sign-in</h1>
<p>You opened a sign-in link. Press the button to finish signing in on this browser.</p>
<form method="post" action="/auth/email/verify"><button type="submit">Sign me in</button></form>`);
  }
  return page("Link not valid", `<h1>This link does not work</h1>
<p>It may have been used already, it may be older than 15 minutes, or it was opened in a different browser from the one that asked for it.</p>
<p><a class="button" href="/signin">Ask for a new link</a></p>`);
}

const ADMIN_NOTES = {
  ok: ["ok", "Done."],
  last_admin: ["", "Not done: this is the last admin. Make another admin first."],
  no_change: ["", "Nothing to change: it was already so."],
  is_admin: ["", "Not done: an admin cannot be banned. Change the role to user first."],
  banned: ["", "Not done: a banned account cannot be made admin. Lift the ban first."],
  not_found: ["", "Not done: there is no such account."],
  bad: ["", "Not done: the request was not understood."],
};
const when = iso => (iso ? esc(iso.slice(0, 16).replace("T", " ")) : "");

export function adminPage({me, accounts, log, note}) {
  const n = Object.hasOwn(ADMIN_NOTES, note ?? "") ? ADMIN_NOTES[note] : null;
  const rows = accounts.map(a => {
    const to = a.role === "admin" ? "user" : "admin";
    const ban = a.bannedAt === null;
    return `<tr>
<td>${esc(a.displayName || "")}${a.id === me.id ? ' <span class="tag">you</span>' : ""}<br><span class="mono soft">${esc(a.id)}</span></td>
<td>${a.identities.map(i => `${esc(i.provider)}: <span class="mono">${esc(i.providerUserId)}</span>`).join("<br>")}</td>
<td><span class="tag ${esc(a.role)}">${esc(a.role)}</span>${ban ? "" : ' <span class="tag banned">banned</span>'}</td>
<td>${when(a.createdAt)}</td>
<td>
<form method="post" action="/api/admin/accounts/${esc(a.id)}/role"><input type="hidden" name="role" value="${to}"><button class="plain" type="submit">Make ${to}</button></form>
<form method="post" action="/api/admin/accounts/${esc(a.id)}/ban"><input type="hidden" name="banned" value="${ban}"><button class="plain" type="submit">${ban ? "Ban" : "Lift ban"}</button></form>
</td>
</tr>`;
  }).join("\n");
  const entries = log.map(r => `<tr>
<td>${when(r.at)}</td>
<td>${esc(r.actor)}${r.actorAccountId ? `<br><span class="mono soft">${esc(r.actorAccountId)}</span>` : ""}</td>
<td>${esc(r.action)}</td>
<td><span class="tag ${esc(r.outcome)}">${esc(r.outcome)}</span></td>
<td>${r.method ? `${esc(r.method)} ` : ""}<span class="mono">${esc(r.path || "")}</span>${r.targetAccountId ? `<br>on <span class="mono soft">${esc(r.targetAccountId)}</span>` : ""}</td>
<td class="mono">${esc(Object.keys(r.detail || {}).length ? JSON.stringify(r.detail) : "")}</td>
</tr>`).join("\n");
  return page("Admin", `<h1>Admin</h1>
${n ? `<p class="note ${n[0]}" role="status">${esc(n[1])}</p>` : ""}
<div class="row"><a href="/signin">Your sign-in</a><form method="post" action="/auth/logout"><button class="plain" type="submit">Sign out</button></form></div>
<h2>Accounts (${accounts.length})</h2>
<div class="scroll"><table>
<thead><tr><th>Account</th><th>Signs in with</th><th>Role</th><th>Made (UTC)</th><th>Change</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
<h2>Log (latest ${log.length})</h2>
<p class="soft">Every admin request, every refused try by a signed-in account, and the making of the first admin. Rows cannot be changed or removed.</p>
<div class="scroll"><table>
<thead><tr><th>When (UTC)</th><th>Who</th><th>What</th><th>Result</th><th>Request</th><th>Detail</th></tr></thead>
<tbody>
${entries}
</tbody>
</table></div>`, {wide: true});
}
