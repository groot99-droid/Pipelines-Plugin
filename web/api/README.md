# web/api: the hub's accounts

A small service that keeps accounts for the hub website: who has one, how they sign in, who is an admin, and
a log of what admins did. The public site does not depend on it.

Plain Node (22 or newer), `node:http`, no framework. The only runtime dependency is `pg`. Data lives in
PostgreSQL.

## What it does

- **Sign-in by email link.** You give an address and get a link. The link works once, for 15 minutes, and only
  in the browser that asked for it. Opening the link shows a confirm button; nothing is signed in until the
  button is pressed, so a mail scanner that fetches the link uses nothing up.
- **Sign-in with Discord.** Only the Discord user id and display name are read. No Discord token is kept.
- **Sign-up is closed unless switched on.** While closed, a person who already has an account signs in as
  usual. A new email address or a new Discord account is refused and nothing is written: no account, no
  identity, no link, no mail.
- **Sessions last 30 days, fixed.** A session is never renewed. After it ends you sign in again. The cookie
  holds a signed random id; the database holds only its SHA-256.
- **Two roles, `user` and `admin`.** The role is read from the database on every request.
- **Admin page** at `/admin`: the accounts, a role change, a ban, and the log. To anyone who is not an admin,
  every address under `/admin` and `/api/admin` answers with the same 404 as an address that does not exist.
- **Admin log.** Every admin request, every refused try by a signed-in account, and the making of the first
  admin. A change and its log row are saved together or not at all. Rows cannot be changed or removed; the
  database refuses.

## Run the tests

```
cd web/api
npm ci
npm test            # memory store only: no database needed
npm run test:pg     # the same tests again on a real PostgreSQL, started just for the run
```

`npm run test:pg` uses the `embedded-postgres` package (a development dependency) to start a throwaway
PostgreSQL 17 on 127.0.0.1, makes the database `hub_test`, runs every test, then stops it and removes its
files. Nothing needs installing by hand.

To use a PostgreSQL you already run, set `TEST_DATABASE_URL` and run `npm test`. The GitHub workflow does this
with a service container.

**The Postgres tests empty the database they are given** (they drop and remake the schema `public`). They
refuse to run unless the host is `localhost` or `127.0.0.1` and the database name ends in `_test`.

Three tests hold the conditions that define done. They are in `src/done.test.js` and their names start with
`DONE 1`, `DONE 2` and `DONE 3`:

1. A user session gets nothing from any admin route or method, and a made-up admin path looks the same.
2. A session past its expiry fails on a user route and an admin route, and is not renewed.
3. With sign-up closed, a new email and a new Discord identity create no account, identity, token or mail,
   while an existing account signs in by both flows.

`node scripts/browser-check.js <folder>` walks the three pages in a real browser (Chromium, through the
Playwright that `web/scripts` installs) and writes screenshots to the folder. It is not part of `npm test`.

## Settings

Every setting is an environment variable, read once at start. A missing or half-given setting stops the start
with a message that names it.

| Name | Needed | What it does |
|---|---|---|
| `PUBLIC_ORIGIN` | yes | The one address browsers use for this service, as scheme, host and port with no path and no closing slash, for example `https://hub.example`. Links in mail and the Discord return address are built from it, never from a request header. A request that changes anything must carry an `Origin` header equal to it. If it starts with `https` the cookies are `Secure` and the session cookie is `__Host-hub_session`; plain `http` is accepted for `localhost` only, and the cookie is then `hub_session`. |
| `SESSION_SECRET` | yes | The secret that signs cookies. 32 bytes or more of random text. Changing it signs everyone out. |
| `DATABASE_URL` | yes | The PostgreSQL address. Migrations are applied at start. |
| `SIGNUPS_OPEN` | no | Only the exact value `true` lets new people make an account. Anything else, or nothing, keeps sign-up closed. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | no | Both from a Discord application. With both set, "Continue with Discord" is on. In the Discord application, add the redirect address `<PUBLIC_ORIGIN>/auth/discord/callback`. With neither set, the Discord routes answer 404. |
| `MAIL_API_URL`, `MAIL_API_KEY`, `MAIL_FROM` | no | A mail service's web address for sending (https), its key, and the sender, for example `Hub <signin@mail.hub.example>`. With all three set, sign-in by email is on. With none set, the email routes answer 503 `not_configured` and Discord still works. The service is sent `{from, to, subject, text}` as JSON with the key as a Bearer token; that is the shape Resend takes, and another service may need a few lines in `src/mailer.js`. |
| `MAIL_DAILY_CAP` | no | The most sign-in links sent in any 24 hours, to everyone together. Default 50. |
| `SESSION_DAYS` | no | How long a session lasts. Default 30. |
| `PORT` | no | The port to listen on. Default 8787. |
| `BOOTSTRAP_ADMIN` | no | Read only by `bin/create-admin.js`. See the next section. |
| `HUB_STORE` | no | `memory` runs with no database, for trying the pages on a laptop. Accepted only when `PUBLIC_ORIGIN` is plain `http` on `localhost`. Everything is forgotten when the process stops. |
| `TEST_DATABASE_URL` | no | Read only by the tests. See "Run the tests". |

The service trusts the `X-Real-IP` header for the sender's address when counting sign-in tries. It must run
behind a proxy that sets that header itself (the hosting platform does). `X-Forwarded-For` is never read.

No setting is ever written to a log. Log lines hold no account id, name, address, token or cookie.

## The first admin

No web address can make the first admin. It is a one-time command, run with `DATABASE_URL` set:

```
node bin/create-admin.js --discord-id <your Discord user id>
node bin/create-admin.js --email <your address>
```

It applies any pending migrations, then, in one transaction under a lock: if any admin exists it refuses and
changes nothing (exit code 1); otherwise it makes the account (or promotes the account that already signs in
that way) and writes an `admin.bootstrap` row to the admin log with the actor `cli`. It prints neither the id
nor the address.

To run it without typing, as a step before each deploy, give it no arguments and set `BOOTSTRAP_ADMIN`:

```
BOOTSTRAP_ADMIN=discord:<id>      node bin/create-admin.js
BOOTSTRAP_ADMIN=email:<address>   node bin/create-admin.js
```

In this form it does nothing and exits 0 when an admin already exists or the variable is not set, so it is
safe to leave in place. A badly written value exits 2.

The first admin then signs in the ordinary way (with Discord, or by email link once mail is set up) and
opens `/admin`. More admins are made there. The last admin cannot be demoted or deleted, and an admin cannot
be banned without being demoted first.

## Run it

```
PUBLIC_ORIGIN=https://hub.example SESSION_SECRET=... DATABASE_URL=postgres://... npm start
```

On a laptop, with no database:

```
PUBLIC_ORIGIN=http://localhost:8787 SESSION_SECRET=<32 or more characters> HUB_STORE=memory npm start
```

For a deploy, install without the development packages (`npm ci --omit=dev`): `embedded-postgres` is only
for the tests and is large.

## Addresses

| Address | Who | What |
|---|---|---|
| `GET /health` | anyone | `{"ok":true}` when the database answers. |
| `GET /api/config` | anyone | Whether sign-up is open and which ways to sign in are on. |
| `GET /signin` | anyone | The sign-in page, or who you are once signed in. |
| `POST /auth/email/start` | anyone | Ask for a link. Always the same answer, whether or not the address has an account. |
| `GET /auth/email/verify` | anyone | The confirm page for an opened link. |
| `POST /auth/email/verify` | anyone | Finish signing in with the link. |
| `GET /auth/discord`, `GET /auth/discord/callback` | anyone | To Discord and back. |
| `GET /api/me` | signed in | Your account. 401 when signed out. |
| `PATCH /api/me` | signed in | Change your display name. Nothing else can be changed here. |
| `DELETE /api/me` | signed in | Delete your account, with `{"confirm":"delete"}`. |
| `POST /auth/logout` | anyone | End the session. |
| `GET /admin` | admin | The admin page. |
| `GET /api/admin/accounts`, `GET /api/admin/log` | admin | The same lists as JSON. |
| `POST /api/admin/accounts/<id>/role` | admin | `{"role":"user"}` or `{"role":"admin"}`. |
| `POST /api/admin/accounts/<id>/ban` | admin | `{"banned":true}` or `{"banned":false}`. A ban ends the account's sessions at once. |

Every answer carries `Cache-Control: no-store` and a `Content-Security-Policy` with `frame-ancestors 'none'`.
The pages hold no script and load nothing from any other server.

## Where things are

```
server.js               the service: settings, migrations, listen
bin/create-admin.js     the first-admin command
src/app.js              the HTTP layer: createServer({store, mailer, clock, config, log})
src/pages.js            the three pages
src/session.js          the session cookie
src/discord.js          Discord sign-in
src/mailer.js           the mailer: one for tests, one that posts to a mail service
src/config.js           reads and checks the settings
src/store/              one store, two makes (memory, PostgreSQL), one shared test set (contract.js)
src/store/migrations/   the database, as numbered SQL files. A change is always a new file.
src/testing/            the fake Discord, the movable clock, the test database guard
scripts/                with-postgres.js (npm run test:pg), browser-check.js
```

The migration runner, the session hashing and the Discord sign-in come from the Look Over There server. The
account rules are new: that server gives every visitor an account, and this one gives nobody an account
until they have signed in.

## Not built yet

- Saved items and questionnaire runs. Their tables exist (migration 003); no address uses them.
- Discord sign-in has only run against the fake Discord in the tests, never the real one.
- The mailer has only run against a stand-in, never a real mail service.
