# ui-design catalogue search, in JavaScript

The search of the ui-design catalogue, carried over from the Python tool so that it can run in a
visitor's browser with no server. It answers the domain search and the stack search. The automatic
choice of a domain and the design-system generator are not here.

| File | What it holds |
|---|---|
| `config.js` | The tool's tables: search columns, score floors, synonyms, stop words, rewrites, stacks. Also which columns the page shows. |
| `pytext.js` | Text handling that behaves as Python's does: word characters, white space, case folding, digits. |
| `casefold-table.js` | Generated. The characters whose Python case folding differs from their lower case. |
| `bm25.js` | The tokeniser and the BM25 ranking (k1 1.5, b 0.75). |
| `difflib.js` | The similarity ratio used for near-word suggestions. |
| `search.js` | `searchDomain(table, query, domain, n)` and `searchStack(table, query, stack, n)`. Pure functions. |
| `table.js` | Wraps a data file for the search functions. |
| `page.js` | The page's own script: form, address, loading a list on demand, drawing results. The only file that touches the DOM. |

## Data

`node web/scripts/build-ui-design-data.mjs` reads the catalogue CSV files in place and writes one JSON
file per domain and per stack, with a manifest, under `web/site/src/data/tools/ui-design`. Run it again
after the catalogue changes. `--check` writes nothing and fails if the files are out of date.

## Tests

```
node --test web/scripts/tests/ui-design-parity.test.mjs
```

Runs the Python tool and this port on the same queries and requires the same rows, order, count,
abstention, suggestions and scores (to six decimal places). It needs Python 3 and skips with a message
without it. About 50 seconds.

```
cd web/site && npm run build
node web/scripts/tests/ui-design-page-check.mjs [--shots <folder>]
```

Opens the built page in Chromium: which requests it makes, lazy loading of the lists, keyboard use,
focus rings, contrast, the scripts-off page. Needs Playwright from `web/scripts`.

## Limits

- Python and a browser may carry different Unicode versions. A letter newer than Python's Unicode can
  be treated differently. The test compares every character Python knows.
- An identifier search in a stack compares letters without regard to case. For two Turkish letters
  (dotted capital I, dotless small i) standing next to an identifier, Python and JavaScript differ.
- The search needs regular-expression lookbehind: Safari 16.4 or later, or any current Chrome, Edge
  or Firefox. An older browser gets a notice in place of the search.
