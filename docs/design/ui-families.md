# UI families: every panel, card, step card, group, block and dialog in NERV (F-178-T06)

Status: **proposal**, waiting for the owner's picks (F-178-T06, 🧑). Owner request 2026-12-09 in chat: "how many panels, cards, task cards, queues ui, trains ui, blocks, dialogs, do we have in nerv? are they all bricks? are they really different?"

Counted on `origin/main` 2026-12-10 (Bricks 0.20.0 installed). `web/src` holds 47 Angular components in 46 files. 26 files use no Bricks part at all. 20 sections sit on NERV's own `nerv-panel` frame (`web/src/ui.ts`); 13 of them use no Bricks part inside either. A step is drawn 13 ways, and 4 of them come from Bricks. `bx-step-card` is used only in the Backlog view's rows. There is no trains UI.

"Block" is read here as a content block inside a panel: a problem line, an empty state, a status row or a stat tile. The step's Timeline size is also called `block` in Bricks, and is listed under the step family.

## 1. A step (one family, three sizes)

Bricks part: **`bx-step-card`**, sizes `full`, `row`, `block` (calendar and Timeline), `bar` (Gantt) and `box` (treemap). The sizes differ only by size and the data shown. The step and its words are the same everywhere (`src/workshop-cards.ts`).

| Where (page) | What it shows | Code | Bricks today | Size it should be |
|---|---|---|---|---|
| Workshop, Graph, Kanban and List views | ID, title, area colour, state, chips, recap, working mark | `wg-node` in `web/src/work-graph.ts` | none (NERV's own stage) | `full` (Graph, Kanban), `row` (List) |
| Workshop, Treemap | ID and title in an area-coloured tile | `wg-node` with `wg-tm` in `web/src/work-graph.ts` | none | `box` |
| Workshop, Tree view | dot, ID and title on a tree line | `wg-tree-row` in `web/src/work-graph.ts` | none | `row` |
| Workshop, Your turn (now, waiting, blocked) | ID, title, why it waits, session kept or missed | `wg-tc` (the `turnCard` template) and `wg-list-row` in `web/src/work-graph.ts`; laid out by `bx-work-graph` when there are lines | `bx-work-graph` lays them out; the card is NERV's | `row` |
| Workshop, task panel | everything of one step: goal, acceptance, PRs, dependencies, note | `wg-detail` in `web/src/work-graph.ts` | none (see 4) | `full` inside the side panel |
| Workshop side column, Pinned lane (formerly Now, B-314) | pinned steps in order with their home area | `web/src/areas-panel.ts` | `bx-disclosure` around it | `row` |
| Workshop, arrange mode | the Now pins and an area's open steps to drag | `web/src/positions-arranger.ts` | `bx-sortable-list` (rows are its own) | `row` inside `bx-sortable-list` |
| Workshop, Runway | a block that is a step | `web/src/runway-panel.ts` | `bx-disclosure` | `row` |
| Workshop, Backlog view | a record's steps | `web/src/backlog-view.ts` | `bx-step-card size="row"` | `row` (done) |
| Workshop, River | a step in its batch, and in the river's side panel | `bx-river` rows; `rv-panel` in `web/src/river-view.ts` | `bx-river` draws the rows; the side panel is NERV's | `row` |
| Workshop, River, stacked batch card (override) | a step's two-line card in a stacked batch: its second line wraps, so it ends with its hours and ~HH:MM and a carried step's reason stays readable | `.rv-river ::ng-deep bx-batch-band .bx-sc-two .bx-sc-meta-text` in `web/src/river-view.ts` (𖣂 NERV:B-458-T01) | `bx-step-card` (two-line row) cuts the line with an ellipsis; a local CSS override of Bricks' internal classes until 🧱 Bricks:B-077-T02 (bricks#539) adds a wrap option, then it goes | `row` |
| Workshop, Timeline | a step as a bar; as a calendar item | `web/src/timeline-view.ts` | `bx-gantt`, `bx-calendar` draw their own | `bar`, `block` |
| Workshop search | a record or step found | `web/src/live-index-search.ts` | `bx-search-popover` draws its own rows | `row` |
| /full, Agenda | to-dos, landed today, in progress, next per project | `web/src/agenda-card.ts` | none | `row` |

Truly different: none. Every one is a step with the same ID, title, area and state; only the size and how much detail differ. The `bx-gantt`, `bx-calendar`, `bx-river` and `bx-search-popover` rows are Bricks already, but they are drawn inside each part, not by `bx-step-card`.

## 2. A group of steps

Bricks parts: **`bx-disclosure`** for a folding group, **`bx-batch-band`** for a batch. Neither is a "group of step cards" by itself.

| Group | Where | Code | Bricks today |
|---|---|---|---|
| Batch (a queue's closed run) | River | `bx-river` columns, `web/src/river-view.ts` | `bx-river`, which draws each batch with `bx-batch-band` (NERV does not use `bx-batch-band` directly) |
| Session (an owner session on a day) | Your turn rows | `wg-turn-sess` in `web/src/work-graph.ts` | none |
| Night (a night run's slot) | Timeline calendar | `web/src/timeline-view.ts` | `bx-calendar` |
| Kanban column | Workshop, Kanban | `wg-group` in `web/src/work-graph.ts` | none |
| Your turn group (now, waiting, blocked) | Workshop, Your turn | `web/src/work-graph.ts` | `bx-disclosure` and `bx-work-graph` |
| Area (an area's steps) | Graph lanes, Timeline rows, areas panel | `wg-group`, `web/src/timeline-view.ts`, `web/src/areas-panel.ts` | `bx-gantt` rows; the rest is NERV's |
| Record (a record's steps) | Backlog view | `web/src/backlog-view.ts` | `bx-data-table` and `bx-disclosure` |
| Queue | River columns; the Timeline's queue count | `web/src/river-view.ts`, `web/src/timeline-view.ts` | `bx-river` |

Differs only by data: batch, session, night, Kanban column, Your turn group, area and record are all "a heading with a count and step cards under it, folded or open". Truly different: the batch and the queue, because a batch has a run state (running, waiting, done, blocked) and a time span; and the Kanban column, which is a fixed grid cell, not a fold.

## 3. A panel shell

Bricks part: **`bx-card`** (a heading, a meta slot, a region named by its heading), the same contract as `nerv-panel`.

| Page | Sections on `nerv-panel` | Sections with no frame |
|---|---|---|
| /full | Agenda, Live index, Coding jobs, Comms, Health, Settings, Notifications, Models, Model usage, Modules, Pilots, Tools, Skills, Lilith, Bases, Needs, Sorties, Sortie detail, Coming up, "Moving here" (20) | Glance tiles (`bx-stat`) |
| /workshop | the Live index frame | areas panel, runway panel, arrange mode, Summary sections, Backlog, Timeline, River (each a plain block inside the Workshop) |
| / (simple page) | none | status card, reminders, inbox, doctor view, battery cards (`web/src/status-card.ts`, `reminders-panel.ts`, `inbox-panel.ts`, `doctor-view.ts`, `battery-cards.ts`) |

Differs only by data: every `nerv-panel` section, and the simple page's cards. Truly different: the Workshop's side column parts, which are folds in a column, not raised panels (they stay `bx-disclosure`).

## 4. A side panel or dialog

Bricks parts: **`bx-dialog`** (modal), **`bx-search-popover`** (search), `bx-menu` (menus). Bricks has no side-panel part.

| What | Where | Code | Bricks today |
|---|---|---|---|
| Task panel (a step, resizable, beside the view) | Workshop | `wg-detail` (`role="dialog"`) in `web/src/work-graph.ts` | none |
| River side panel (a batch's steps) | Workshop, River | `rv-panel` (`aside`) in `web/src/river-view.ts` | none |
| Not scheduled panel | Workshop, Timeline | `bx-calendar`'s own panel | `bx-calendar` |
| Idea dialog | Workshop search | `web/src/live-index-search.ts` | `bx-dialog` |
| Document dialog | Workshop, Summary | `web/src/summary-panel.ts` | `bx-dialog` |
| Commit positions dialog | Workshop, arrange mode | `web/src/positions-arranger.ts` | `bx-dialog` |
| Search popover | Workshop | `web/src/live-index-search.ts` | `bx-search-popover` |
| Card menu | Workshop cards | `web/src/work-graph.ts` | `bx-menu` |
| Update prompt | every page | `web/src/update-prompt.ts` | none |

Differs only by data: the task panel and the river side panel (both a non-modal panel beside a view, listing one item's details). Truly different: the modal dialogs (they block the page) and the popovers (they close on a click outside). The update prompt is a toast-like notice (`bx-toast` exists).

## 5. A table, a chart

Tables: every table in NERV is `bx-data-table` (Backlog, Summary, the Timeline's Not scheduled and plan against actual tables), with no hand-built `<table>` left. Charts: Summary uses `bx-donut-chart`, `bx-stacked-bar-chart` and `bx-sunburst-chart`; the header uses `bx-ring-meter`; the /full glance uses `bx-stat`. Nothing to merge here.

## 6. Blocks inside panels

| Block | Where | Bricks part |
|---|---|---|
| Problem line (`role="alert"`) | shell, sign-in, models, modules, language, simple page, surface renderer (9 in 7 files) | `bx-alert` |
| Empty state ("nothing here") | 13 files, own `p` or `li` | `bx-empty-state` |
| Health rows (name, value, state) | `web/src/health-panel.ts` (`dl.rows`) | `bx-status-row` |
| Needs cards (a decision with its action) | `web/src/needs-panel.ts` (`nd-card`) | `bx-approval-card` |
| Battery cards | `web/src/battery-cards.ts` | `bx-card` |
| Glance tiles | /full | `bx-stat` (done) |

## 7. NERV style rules that reach into a Bricks part (F-181-T52)

Found in the #2075 review. Each rule below styles the inside of a Bricks part with `::ng-deep` (its classes, not a token or an input). Each is a project-local copy with its reason; it goes when the Bricks step in the last column gives the part an input (Bricks first: never widen the local rule).

| Rule (file) | What it changes | Reason | Bricks step that replaces it |
|---|---|---|---|
| River plan card head and title: `.rv-plan ::ng-deep bx-card .head` and `.title`, and `[data-testid='rv-slot'] .bx-sc[data-size='full']` (`web/src/river-view.ts`) | no rule under the card head, a sentence-case 0.95rem title, a slot card without the step card's 88 px minimum | the mock draws Run, Planned and Unplanned as quiet heads; the tokens (`--bx-card-*`) cover colour and padding but not the head's rule, letter-spacing, case or size | 🧱 Bricks:F-033-T29 shipped `bx-card quiet` and `bx-step-card fit` in Bricks 0.37.0; NERV is on 0.36.0 and #2075 (F-181-T51) adopts 0.37.0 with these rules renamed, not dropped. What remains is NERV's side: 𖣂 NERV:F-181-T54 uses `quiet` and `fit` and removes the rules |
| Summary chart icons: `.charts ::ng-deep svg text.icon` (`web/src/summary-panel.ts`) | the page text colour on a project's icon under a chart column | the chart draws the icon text with no colour, so it is unreadable in the dark theme (emoji keep their own colour) | 🧱 Bricks:F-042-T03 (bricks#546), a colour or `currentColor` on the chart's category icons |
| Area-bar form fields: `.sm-area-bar bx-form-field ::ng-deep :is(.field, .label)` and `:is(select, input)` (`web/src/summary-panel.ts`) | the field fills the row's height, label on top, control at the bottom, controls 2.5rem | a longer label wraps to more lines, so labels and controls would not line up; a select also draws a pixel taller than an input of the same style | 🧱 Bricks:F-003-T11 (bricks#546), equal control height and bottom alignment for `bx-form-field` in a row |
| Gap-table action buttons: `bx-data-table[data-testid='li-gap-table'] ::ng-deep tbody td:…` including `td:nth-child(5) .action` (`web/src/summary-panel.ts`) | no wrap on the project and Fix-in columns and on each action's label; Missing as the row's title, Evidence muted | the actions wrap as whole buttons, not mid-label; the table gives a column no wrap, weight or colour option | 🧱 Bricks:F-003-T12 (bricks#546), `bx-data-table` column options (no wrap, emphasis, muted) and an action that keeps its label on one line |
| Stacked batch card: `.rv-river ::ng-deep bx-batch-band .bx-sc-two .bx-sc-meta-text` (`web/src/river-view.ts`, 𖣂 NERV:B-458-T01; the row in section 1) | the second line wraps, not cut with an ellipsis | the line ends with hours and ~HH:MM and a carried step's reason must stay readable | 🧱 Bricks:B-077-T02 (bricks#539), a wrap option |

The same file holds other `::ng-deep` rules that style NERV's own rendered HTML (the document bodies in `work-graph.ts` and `coding-jobs-card.ts`), which Bricks does not own, and two that level a Bricks input against the simple page's global input rule (`live-index-card.ts`, `live-index-search.ts`); those are not listed here.

## Proposed merges, for the owner to pick

1. **One step card**: every row of section 1 draws `bx-step-card` in its size, and `bx-gantt`, `bx-calendar`, `bx-river` and `bx-search-popover` draw it inside (planned as F-178-T07, split 2026-12-14 into F-178-T13 to F-178-T17).
2. **One panel shell**: `nerv-panel` and the simple page's cards become `bx-card` (planned as F-178-T08).
3. **One step group**: a Bricks group part (a heading, a count, a fold and step cards) for session, night, Your turn group, area and record; batch stays `bx-batch-band`, the Kanban column stays a grid cell.
4. **One side panel**: a Bricks side-panel part for the task panel and the river side panel (the task panel as a Bricks part is F-178-T04).
5. **Blocks**: problem lines to `bx-alert`, empty states to `bx-empty-state`, health rows to `bx-status-row`, needs cards to `bx-approval-card`.

Merges 1 and 2 are already planned steps. Merges 3, 4 and 5 become steps with an estimate in F-178 when the owner picks them.
