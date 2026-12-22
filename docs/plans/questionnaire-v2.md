# Questionnaire Skill v2: architecture spec

Starting point, v1: the owner briefs of the teardown tool. `udgt.py brief <stage>` prints a stage's prompts, the gaps the scan found and the earlier answers; the session turns them into 2 to 4 multiple-choice questions; `udgt.py record` keeps each answer word for word in `answers.json`. Each stage stands alone: an answer never changes a later question.

Kept from v1: questions come from real gaps in the project, nothing already answered is asked again, and answers are stored verbatim and never edited. New in v2: answers that change later questions, four real options every time, live drafting, and the visuals. `plugins/video-editor/src/videoeditor/questionnaire.py` is a second, simpler questionnaire (one-level conditions, a default for each question) that can move onto the same engine.

## Rules

1. Every decision has exactly **four** options, A to D. Each must change the architecture, UX or design direction. No "recommended" label and no preselected answer.
2. A fifth slot, E, is always "Draft my idea": the user types a line and a model turns it into a full option.
3. An answer can do five things downstream: **skip** a question, **answer** it, **remove** options, **swap in** options, or **ask** a follow-up.
4. A question never appears with fewer than four live options. Removed ones are replaced from the node's `reserve` list, or by a draft call. If only one sensible answer is left, the question is skipped and the answer recorded as implied.
5. The user can always see why something was skipped, and undo it.

## Parts

| Part | Job |
|---|---|
| `graph.json` | Questions, options, effects. Data only |
| Engine (pure function) | `(graph, answers) -> state`: live questions, live options, implied answers, reasons. Same input, same output |
| Validator | Runs before use: four options each, ids exist, no cycles, every path ends, effects only point forward, reserve large enough |
| Renderer | HTML page for the full version. In a terminal, the built-in question box shows A to D and its free-text field acts as E |
| Drafter | Turns an idea into an option in the same JSON shape |
| Log | Append-only list of answers and revisions; the state is rebuilt from it |

## Sample graph

```json
{
  "version": 2,
  "id": "site-direction",
  "start": "experience",
  "nodes": [
    {
      "id": "experience",
      "prompt": "What is the visitor doing on the home page?",
      "affects": ["ux", "architecture"],
      "options": [
        {"key": "A", "id": "walk", "label": "Walking through a 3D set", "impact": "WebGL app; large files need a CDN",
         "effects": [
           {"type": "answer", "node": "rendering", "value": "client3d", "reason": "A walkable set has to render in the browser"},
           {"type": "remove", "node": "layout", "options": ["broadsheet"], "reason": "A dense text grid fights a full-screen scene"}
         ]},
        {"key": "B", "id": "read", "label": "Reading an editorial front page", "impact": "Static pages; type carries the design",
         "effects": [{"type": "skip", "node": "camera", "reason": "There is no camera to control"}]},
        {"key": "C", "id": "play", "label": "Playing a small game that opens the site", "impact": "Game loop, saved progress, needs a skip route",
         "effects": [{"type": "ask", "node": "save_state"}]},
        {"key": "D", "id": "make", "label": "Using a tool straight away", "impact": "App shell first, marketing second",
         "effects": [
           {"type": "skip", "node": "camera", "reason": "There is no camera to control"},
           {"type": "ask", "node": "save_state"}
         ]}
      ],
      "draft": {"key": "E", "enabled": true}
    },
    {
      "id": "rendering",
      "prompt": "Where are pages made?",
      "affects": ["architecture"],
      "options": [
        {"key": "A", "id": "client3d", "label": "In the browser, 3D first", "impact": "Heaviest first load"},
        {"key": "B", "id": "static", "label": "Built ahead as files", "impact": "Fast and cheap; no per-user pages"},
        {"key": "C", "id": "server", "label": "On a server for each visit", "impact": "Personal pages; always-on cost"},
        {"key": "D", "id": "edge", "label": "Static, with live parts at the edge", "impact": "Two systems to run"}
      ],
      "draft": {"key": "E", "enabled": true}
    },
    {
      "id": "camera",
      "prompt": "Who controls the camera?",
      "affects": ["ux"],
      "options": [
        {"key": "A", "id": "free", "label": "The visitor walks freely", "impact": "Needs collision and touch controls"},
        {"key": "B", "id": "scroll", "label": "Scrolling moves it", "impact": "Works on phones; one fixed route"},
        {"key": "C", "id": "doors", "label": "Clicking doors cuts between views", "impact": "Navigation is the set"},
        {"key": "D", "id": "operator", "label": "It moves by itself, like a film", "impact": "Can be a video on slow devices"}
      ],
      "draft": {"key": "E", "enabled": true}
    },
    {
      "id": "layout",
      "prompt": "What does the page borrow its structure from?",
      "affects": ["design"],
      "options": [
        {"key": "A", "id": "callsheet", "label": "A film call sheet", "impact": "Tables, times, scene numbers"},
        {"key": "B", "id": "broadsheet", "label": "A newspaper front page", "impact": "Dense columns, many entry points"},
        {"key": "C", "id": "contact", "label": "A photographer's contact sheet", "impact": "Images lead, text is marginal"},
        {"key": "D", "id": "poster", "label": "One poster per screen", "impact": "One idea at a time, little text"}
      ],
      "reserve": [{"id": "subtitles", "label": "Subtitles over a full-screen image", "impact": "Text sits inside the scene"}],
      "draft": {"key": "E", "enabled": true}
    },
    {
      "id": "save_state",
      "prompt": "What happens to a visitor's progress?",
      "affects": ["architecture"],
      "ask_only": true,
      "options": [
        {"key": "A", "id": "none", "label": "Nothing is kept", "impact": "No storage, no privacy work"},
        {"key": "B", "id": "device", "label": "Kept on their device", "impact": "No accounts; lost on a new device"},
        {"key": "C", "id": "link", "label": "Kept in a link they can share", "impact": "No accounts; anyone with it can open it"},
        {"key": "D", "id": "account", "label": "Kept in an account", "impact": "Needs sign-in and a database"}
      ],
      "draft": {"key": "E", "enabled": true}
    }
  ]
}
```

Example: choosing A (walk) settles `rendering`, swaps `broadsheet` for `subtitles` in `layout`, and never asks `save_state`. Three questions are asked instead of five.

```mermaid
flowchart TD
  E{experience} -->|A walk| R1[rendering = client3d, implied]
  R1 --> C{camera} --> L1{layout: broadsheet out, subtitles in}
  E -->|B read| R2{rendering} --> L2{layout}
  E -->|C play| R3{rendering} --> C2{camera} --> L3{layout} --> S1{save_state}
  E -->|D make| R4{rendering} --> L4{layout} --> S2{save_state}
  E -.->|E draft| H[model drafts an option] -.-> E
```

## When effects disagree

Order of strength: the user's own answer, then `answer`, `skip`, `remove`, `ask`. Two different implied answers for one question is a conflict: the question is asked, with both reasons shown. An effect never overwrites something the user picked.

## Live drafting (option E)

1. The user types an idea. The engine sends: the question, the four current options, the answers so far, and the list of ids effects may point to.
2. The model returns one option in the schema above (structured output). Haiku 5.5 (`claude-haiku-5-5`) by default; Sonnet 5.5 (`claude-sonnet-5-5`) on a "think harder" button.
3. The validator checks it. Unknown ids or an effect on an already answered question: one retry, then the option is added with no effects and a note.
4. The user sees the draft with its effects listed and accepts, edits or drops it. Nothing is applied before that.

Inside Claude Code the running session can write the draft itself, so no key is needed. On the website the call goes through the server: key never in the browser, a daily limit per visitor, an 8 s timeout, and the user's text treated as data. If the call fails, the questionnaire carries on with A to D.

## Revisions and visuals

- Changing an earlier answer replays the log. Later answers stay if still valid; the others are marked "needs another look", never silently deleted.
- **Tree view:** the whole graph. Solid = taken, dotted = implied, grey = skipped with its reason, red = conflict.
- **Revision view:** two runs side by side, showing which branch moved and which decisions changed.
- **Path strip:** a one-line trail above each question with "about N left".
- Mermaid from the same state for docs and terminals; SVG on the web.

## Phases

- **Phase 1:** this spec, and the sample graph checked. Then the engine and validator.
- **Phase 2:** HTML page, drafting, tree and revision views, move the teardown briefs first, then the video-editor questionnaire, onto it; website version with saved runs.

Done when: every path of the sample graph is tested; every node shows four options on every path; undoing any answer gives the same state as never having chosen it; a failed draft call never blocks the user.
