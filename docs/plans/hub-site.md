# Plan: this repo as the hub

Status: plan, 2026-12-22. Nothing here is built yet.

The hub is one website, kept in this repo under `web/`, that shows the work held in the other repos. The other repos
stay separate and keep their own history.

## Repos to connect

| Repo | Shown as | What the hub takes |
|---|---|---|
| Pipelines-Plugin | Tools | Plugins, skills, usage pages |
| blender-scenes | Scenes | Stills, clips and models, through object storage |
| Earth_Worldbuild | World building | Eras, regions, entities, link to its site |
| Strategy-Planner | Strategy planning | Link and stills; the Civilization VI leader codex |
| esc-ZINE99 | ESC-zine99 | Key art, premises, playable prototypes |
| Look_Over_There, Who-Did-It, Right-Door-Wrong-Exit, The-Intern | Games | Link to each live page |
| gamechat, Juniper-Collective | Other work | Link |

## How they connect

- **A registry, not submodules.** `web/hub.json` lists each repo, its section and its public page. `blender-scenes` alone
  is about 63 GB, so nothing is cloned.
- **Each repo describes itself** in a small `hub.json`: title, summary, cover image, items, links, status (`live`,
  `prototype` or `in production`).
- **The build reads those files** from GitHub, checks them against one schema and keeps the last good copy. A missing or
  broken file never breaks the site.
- **A repo appears only if it is in the registry.** Nothing is picked up automatically, and private repos never are.
- **Large media** (clips, walkable models) goes to object storage. The site holds only links and small images.

## Hosting

Railway: the web app, the API, Postgres and a storage bucket, with a staging environment beside production. The custom
domain points at the web app once staging is accepted.

## Accounts

Two roles: `user` and `admin`. The schema, sign-in code and role checks are built and tested on staging with sign-up
switched off by a setting. Opening accounts is a later, separate decision.

- `Look_Over_There/server/store/migrations/001_accounts.sql` is the starting point: accounts, identities, and sessions
  stored only as hashes.
- An admin can manage registry entries, feature flags and accounts, and every admin action is logged. A user has a
  profile, favourites and saved questionnaire runs.
- The first admin is made by a one-time command on the server, never by a sign-up form.
- Every admin route is checked on the server. Hiding a button is not a check.
