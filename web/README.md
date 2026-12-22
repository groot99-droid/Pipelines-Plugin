# web: the hub website

One website that shows the tools in this repo and the work kept in the author's other repositories.

| Folder | What it is |
|---|---|
| `site/` | The static site (Astro). Pages are built ahead; 3D loads only after the still image. |
| `api/` | A small accounts API (Node and Postgres). The public site does not depend on it. |
| `scripts/` | Scripts that build the site's data and media, and the checks that guard a build. |
| `schemas/` | The shapes of `hub.json`, the registry and the scene delivery file. |
| `hub.json` | The registry: which repositories appear on the site, and in which section. |

Media (stills, clips, models) is not kept in this repo.

## Run it

```
cd web/site
npm install
npm run dev        # local preview
npm run build      # static output in web/site/dist
npm run check      # the build checks
```

```
cd web/api
npm install
npm test
```
