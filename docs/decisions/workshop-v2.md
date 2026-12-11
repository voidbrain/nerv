# Workshop v2

F-164-T01, 2026-12-02. Status: **approved by the owner 2026-12-02 (F-164-T02)**, answers in section 11. The build steps F-164-T03 to F-164-T08, F-164-T10 and F-164-T11 follow this page once the owner has answered the questions at the end.

The Workshop (F-160) shows the coordinator's work graph as a matrix (columns are dependency depth, rows are lanes) and a separate Order tab (F-150) reorders the solution order through a reviewed PR behind the owner's Orange card. After using it the owner asked (2026-12-02, in chat) for: a category and an area on every step; picking several steps on the graph and asking to prioritise them; seeing what is being worked on; collapsible columns and lanes with a recap; a tree view of the critical path with blocked parts compacted; an area minimap; working on the Mac and the phone.

## Where state lives (owner decision 2026-12-02, "ok all 3")

- **Git is the source of truth for decisions and plans**: records, steps, decision pages, area lists and the solution order (including queues and Parked) live in the repositories and change only through PRs.
- **Fast-changing operational state lives in NERV's SQLite and is explicitly not a source of truth**: what is running, claims as NERV sees them, "I'm on it", queue progress, Parked and order drafts, and the show-done and collapse settings (shared between the Mac and the phone because they are server-side).
- **Order changes are drafts, committed in batches.** Reordering, prioritising, parking and queue moves save instantly as a draft in NERV, shown as "not yet committed" and kept across reloads. They reach the coordinator's order file as **one PR behind the owner's Orange card** when the owner presses **Commit order**, or after a quiet period (no change for a set time), never one PR per drag. A draft that the base no longer matches (someone else changed the order) is shown as conflicting and the owner re-applies or drops it. This refines answer 17: queues and Parked still end up in the order file.

## 0. One order for every view (first-class requirement)

**Shipped first** in [#931](https://github.com/voidbrain/nerv/pull/931) (2026-12-02, ahead of this page's merge): the graph laid out by rank, the Order list with steps, moves that keep prerequisites ahead, and the order draft in NERV's SQLite. The rest of this section, and the batched commit ("Where state lives"), build on it.

Found 2026-12-02: the three views disagree. The graph orders by dependency depth, then lane, then node-list order; the list sorts alphabetically by ID; the Order tab shows the coordinator's solution order at record level. Workshop v2 has **one order**, used by every view:

- **Source.** The coordinator's solution order (`docs/solution-order.json`, JSON since coordinator:F-032-T04 and F-164-T16) lists **records** (and may list single steps). It is extended to steps by the coordinator, which serves a `rank` (1..n) on every open step in `work_graph`:
  1. Records in solution-order order come first, a step listed on its own taking its listed place; then records **not in the solution order**, flagged "not ranked", by their area's place in the solution area order (coordinator:F-035; untagged or unordered last), then repository and ID. (Owner 2026-12-03, option B; until then unranked records came first.)
  2. Inside a record, its steps in their dependency order (a topological order), ties by step ID.
  3. Then a **dependency pass** over the whole list: a step never ranks ahead of a prerequisite; a prerequisite from a later record is pulled up just ahead of the first step that needs it (stable otherwise).
- **Views (owner correction 2026-12-02).** Position follows the queue everywhere: what comes first in the queue is seen first.
  - The **Order tab and the text list are fused into one list**, sorted only by the queue order (rank 1 at the top). It is where the owner drags, and it shows each step's category, area, state and in progress.
  - The **graph is laid out by order**, not by dependency depth: cards flow in queue order (left to right, then the next row on the Mac; top to bottom on the phone), and **dependency lines** are drawn between cards. **One flow in queue order, the area only as a tag** (owner answer 18); each parallel queue is its own row.
  - The tree orders siblings by rank; queues (section 5c) take the next ready step by rank.
- **Editing.** The fused list and the graph's "prioritise these" edit the **same** order: both edit the same NERV draft, committed in batches to `docs/solution-order.json` through the reorder job and the Orange card (see "Where state lives"). Prioritising steps writes those step references into the order (the file already accepts step references).
- **The order is always valid.** When the owner moves a step ahead of one of its prerequisites (by drag or by "prioritise these"), the prerequisite chain moves ahead of it automatically, shown as "moved ahead because X needs it" before Save; the queue never contradicts a dependency, and the reorder job re-checks it.
- NERV computes no order of its own; with an older coordinator that serves no `rank`, NERV derives it with the same three rules from the order it already reads, and says so on the page.

## 1. Category: an explicit field on every step

**Owner decision 2026-12-02 (replaces "derive where possible"):** the category is an **explicit field** on every step, so an evaluation or an owner check can never be mistaken for work an agent can pick up.

| Category | Meaning | Agent-ready? |
|---|---|---|
| `code` | A change to source code and its tests | yes, when its dependencies are met |
| `docs` | A procedure, a decision page, documentation | yes |
| `research` | Reading, comparing, measuring before a decision | yes |
| `evaluation` | Running an evaluation or a campaign and recording its result | **never**: shown as "needs a run" |
| `owner-check` | Something only the owner can do or confirm (a check on a device, an approval, a decision) | **never**: shown as "your turn" |
| `night-run` | An unattended run scheduled for the night queue | **never** as ready work: shown in the night lane |
| `purchase` | Buying something (parts, a service) | **never**: shown as "your turn" |
| `hardware` | Physical work: building, wiring, mounting, flying | **never**: shown as "your turn" |

- **Where it lives.** A new optional `category` field in the task JSON (`docs/work/tasks/<ID>.json`). Because the task schema is shared by every project, the field goes **through the harness first** (🦺 project-harness, the same path as the `areas` field, template F-114): the template adds the field, its validation and the migration tool; each project reconciles the release; then the coordinator serves it; then NERV shows it. NERV never invents the field on its own side.
- **Migration, once.** A harness tool pre-fills `category` for existing steps from what is already there: `runner: owner` or the record's 🧑 cue → `owner-check`; `runner: night` → `night-run`; an evaluation capability or an "evaluate"/"campaign" title → `evaluation`; a docs-only `resources` list → `docs`; source paths → `code`. A step whose derived category is uncertain (two rules match, or none) is **not guessed**: an agent proposes a value with its reason, listed in the migration PR, and the owner confirms or changes each one.
- **After the migration** a new step must carry a category (`check:backlog` fails without it once a project has migrated); no further derivation.
- **Readiness takes it into account.** The coordinator's Ready/Available states (and NERV's agent views) count only `code`, `docs` and `research` steps as agent-ready. `owner-check`, `purchase` and `hardware` steps appear as "your turn", `evaluation` as "needs a run", `night-run` in the night lane, never as Ready. A step without a category (before migration) keeps today's behaviour, marked "no category".

## 2. Area: every step mapped, with a misc area

- **Areas are per project, in its `docs/areas.json` (owner 2026-12-02; on 2026-12-03 the ordered area list replaced the roadmap, coordinator:F-035):** each project lists its areas in order with scope and acceptance; every open step names its area in the harness `areas` field (template F-114). The coordinator's `docs/solution-areas.json` orders the areas across projects.
- Every step has exactly one primary area. A step whose `areas` is empty, or names no area of its project's list, goes to the project's **misc** area, so nothing is unmapped. The minimap and the lanes show misc like any other area; a growing misc area is the signal that the list needs a new area.
- The area list per project is served by the coordinator (from each `docs/areas.json`); NERV computes nothing about areas except the misc fallback when the coordinator does not serve one yet.

## 3. "Prioritise these" on the graph and the list

- **Click opens, selecting is separate (owner 2026-12-02).** A plain click (or Enter) on a card **opens** the step (section 6). Selecting uses a **checkbox on each card** (hidden until hover or focus on the Mac, always shown in "Select" mode) or a **Select** button that turns on select mode, where clicks toggle instead of opening. Space on a focused card's checkbox toggles it; Shift+checkbox adds a range in the same row or column; the selection works across rows and columns. Selected cards get an outline and a check mark (not colour alone). A selection bar shows "3 selected · Prioritise these · Clear"; Escape clears it. On the phone, Select mode is the only way (no hover).
- **What it means (owner 2026-12-02).** The selected steps get **explicit numbers 1..n** (in selection order, editable by drag in the selection bar). They go to the top of the order in that numbering. If a prioritised step is blocked, its **unfinished prerequisites are pulled in ahead of it automatically and numbered too (the whole chain 1..n)**, shown as "added because X needs it" (and the owner can remove the whole chain). The resulting order never puts a step ahead of a step it depends on.
- **How it is sent.** It produces a new solution order and goes through **exactly the Order tab's path**: the coordinator's reorder job `propose` (which re-checks the dependency edges and the base), then `solution.reorder_pr` behind the Orange card, then the PR link. No new action, no new approval path. A failed send shows why and what to do (B-193).

## 4. Work in progress

A step is "in progress" when any of these is true; the marker shows who and links to the evidence:

| Source | Who | Served by |
|---|---|---|
| An open PR naming the step (records name their PRs; PR titles carry the ID) | agent or owner, PR link | coordinator, from GitHub at index time |
| A task claim (`claims` in the harness work items) | the claiming agent | coordinator, from each repository's claims |
| A running NERV coding job (`coding.start_job` with a `stepId`) | the EVA runner | NERV itself, merged into the graph it shows |
| The owner's "I'm on it" (card menu) | the owner | NERV, stored server-side |

The coordinator serves the first two in `work_graph` (`inProgress: { by, kind, url }[]`); NERV adds its own running coding jobs. The marker is a small "working" badge with the label ("Claude · PR #925"), in Italian and English, in every view (matrix, tree, minimap counts).

## 5. The card

```
┌─[state border]──────────────────────────┐
│ ⠿  ☐  F-164-T04 Prioritise on the graph ↗│
│    [code] [AI assistant]  ready · 3 h    │
│    ● Claude · PR #931                    │
└──────────────────────────────────────────┘
 ⠿ drag handle  ☐ select  title opens the panel  ↗ opens on GitHub
```

- The **title** (a button) opens the panel; the rest of the card holds the drag handle (reorder in the Order tab and the selection bar), the selection checkbox and the external link, so no gesture is ambiguous.
- The **border** carries the state (done, ready, blocked, your turn, in progress), with the state also in text. The **category** is a small tag, never a background colour (contrast stays the theme's).

- **Context menu.** Right-click on a card or a selection (long press on the phone, the Menu key or Shift+F10 on the keyboard, and a visible **⋯** button on every card and on the selection bar, which opens the same menu): Open, Open externally, Prioritise, Add to new queue, Move to queue N, Park / Unpark, I'm on it, Assign to agent, Show lineage, Collapse group, Mark for review. It is a menu with `role="menu"`, arrow-key navigation, Escape to close and focus back on the card. "Mark for review" lists the step for the owner's next review (a NERV-side list, no repository edit).

## 5b. Views

- **Collapse all / Expand all** buttons apply to every column and lane (and every subtree in the tree view).
- **Show done** (a switch beside them), **off by default**: done steps are hidden unless it is on; stored server-side, shared between the Mac and the phone.
- **Lineage highlight.** Focusing or selecting a step highlights all its upstream prerequisites (what it waits for) and all its downstream dependents (what waits for it), through every level, and dims the rest; it works with several blockers for one step and one blocker for many steps (the union of the paths). Escape or a click on empty space ends it.
- **Slack in plain words.** "14 h slack" becomes a tooltip and a screen-reader label: "can start up to 14 hours later without delaying the goal"; 0 reads "on the critical path: any delay delays the goal" (Italian: "può iniziare fino a 14 ore dopo senza ritardare l’obiettivo").

### Graph by order, with collapse

- Each **queue** is a row with a collapse button; cards inside it follow queue order. A collapsed lane becomes one block with a **recap**: steps by state (done, ready, blocked, your turn), hours left (agent, owner), owner checks waiting, and in progress. Long rows can collapse ranges of consecutive done or blocked cards into "▸ 6 blocked".
- **Stacks never break the queue order** (owner 2026-12-02): (a) a lane, area or project row collapses to one block with its recap while the other rows keep their positions; (b) the queue's **tail** beyond the first N (the next 10) collapses into one "+ 26 more · 41 h" stack, expandable; (c) consecutive items of the same group (same record, same area, same state) fold into one stack in their place. A stack sits where its first item would be, so reading order stays the queue order. Collapse all / Expand all act on every stack.
- Expand on click or Enter/Space. Collapse state is **stored server-side in NERV**, shared between the Mac and the phone (nothing in the coordinator).
- Dependency depth is no longer a layout axis; it remains only in the lines between cards and in the tree.
- Layouts (F-164-T29; named at the owner's word in F-164-T54): Situation tree, Kanban (rows by area or project; columns by state or the Stages preset: Planned, In progress, In PR, Done), Treemap (F-164-T74: boxes coloured by project or by first-level area, a "Colour by" switch kept on this device and a legend naming each colour; by category waits for F-164-T80) and List (F-164-T58: every step top down, dependencies as arcs on the side). "Matrix" elsewhere on this page means the old card grid, now the Situation tree.

### Critical-path tree (new, switchable)

- A toggle "Graph · Tree" (F-164-T52, owner 2026-12-04: "Graph and Tree are visualisations of the same thing, list is the list of owner todo … should not be mixed"; F-164-T23's List view is now the **Your turn** tab beside the Workshop, with its count, its kind filter and the owner hours, and none of the graph's controls: Collapse/Expand all, Show done, the highlight and the critical-path hours act on Graph and Tree only); the **tree is the default on the phone**. The tree starts at the solution's next milestone, with a goal picker to choose another and shows its prerequisites as nested cards; the critical path (`onCriticalPath`) is highlighted and expanded.
- A subtree that is **blocked** (waiting on an owner check, an evaluation or an external step) is compacted into one line: "▸ 7 steps blocked by an owner check (2 h owner)"; expand on click or key.
- Done subtrees collapse to "✓ 12 done". The tree is a list with `aria-expanded` (a tree role only if keyboard arrows are implemented in full).

### Area minimap

- One tile per area of every project (misc included), sized by remaining hours, coloured by progress (done share) with a text label and percentage (not colour alone).
- Click or Enter jumps to that area's lane in the matrix (and expands it if collapsed). On the phone the minimap is a horizontal strip above the graph.

## 5c. Assignment and parallel queues

- **Assignment.** The owner can say, to Misato or on the card (a menu beside the title), "assign to claude / codex / gemini / opencode-local". Otherwise the runner and pilot are **proposed from evidence** (F-155: the measured pilot models) and shown on the card before the job starts ("proposed: codex · 2 passes on similar steps"); a proposed runner **waits for the owner's OK** before it starts (to be relaxed later); the owner can change it. The assignment is stored in NERV's queue state, not in the repository (the step's `runner` field stays the repository's plan).
- **Queues.** The owner sets the number of parallel queues ("run 2 queues", on the Workshop or to Misato). A scheduler fills each queue with the next **ready, agent-ready** step in the solution order (section 1: owner checks, evaluations and night runs never). It **never runs two jobs in the same repository at once** (the EVA repository lock, F-090-T07), except that docs-only steps may share a repository: when the next step's repository is busy, it takes the next ready step from another repository, so the owner never splits work by project by hand.
- **Dependencies across queues.** Within a queue the order respects dependencies. A step whose prerequisite is open in another queue is **not started**: it shows "waiting on X (queue 2)" and its queue takes its next ready step.
- **Add to new queue / Move to queue N** (owner 2026-12-02): on one step or a selection, "Add to new queue" creates a new parallel queue holding those steps (their unfinished prerequisites pulled in, as for prioritise), shown as its own row in the graph and its own section of the list; "Move to queue N" moves them to an existing queue. Queue membership is part of the order the reorder job writes (a queue in `docs/solution-order.json`), so it is saved in the draft and committed with the **same batched reorder PR and Orange card**; the cross-queue dependency rule above still holds.
- **Parked** (owner 2026-12-02): a container beside the queues. Steps the owner explicitly parks (card menu or selection) leave every queue and are excluded from prioritising; anything that depends on a parked step shows as **blocked by it** ("waits on X, parked"). Unparking returns the step as "not ranked" (listed first). Parked steps are a section of the solution order file; parking is saved in the draft and committed with the same batched reorder PR.
- Every job still runs behind the existing gates (Orange card for the push and PR); queues only decide what starts next.

## 6. Opening a step: the side panel

- A click on a card opens a **side panel** on the Mac (the graph stays visible beside it) and a **full-screen sheet** on the phone, with Close and Escape. Side panel on the Mac, full screen on the phone (owner answer 9). Every panel has **Open on GitHub** (the step's source link from `source.url`).
- The panel shows the step (title, category, area, state, estimate, dependencies, in progress, PR links) and its **linked Markdown rendered inside NERV**: the record, the task's documents, decision pages, evaluations. Rendering reuses the sanitised renderer of the coding job view (`src/coding-job-view.ts`, F-090-T11): no raw HTML, no scripts, links rewritten to open externally or, for a linked record or doc of the same repository, inside the panel. Each rendered document has **Open externally**.
- The documents are read by the coordinator from its checkouts at the indexed commit and served by path (`GET` of a file named in the graph, refused outside the repository and for non-Markdown); NERV never reads arbitrary paths.

## 7. Proposals: Accept, Decline, Inspect more

Evaluations, reviews and procedures often **propose** changes (for example the coordinator's review proposals C1 to C15, an evaluation's options, a step marked 🧑 that asks for an owner decision). In the panel they show as a list; each item has **Accept**, **Decline** and **Inspect more** (expand its detail, or open its document).

- **Found by structure, not by parsing prose.** The harness adds an explicit, optional **proposal block** to a record or a document: a fenced block ` ```proposals ` with one entry per proposal (`id` unique in the record, e.g. `C1`; `title`; `detail` (Markdown, short); `doc` (optional link); `status`: `open`, `accepted`, `declined`; `decided` (date) and `evidence` (the owner's words) once decided). A task can point at it with a `proposals` field (`"proposals": "docs/reviews/coherence.md#proposals"`). `check:backlog` validates it. Like `category` this is a harness change first (🦺), then the coordinator serves the open proposals per step, then NERV shows them. Prose without a block is shown rendered but with no buttons.
- **Per decision.** Accept or Decline opens a comment box (optional, the owner's words) and then creates an Orange action **`backlog.decide_proposal`** (repository, record, proposal id, decision, words): behind the owner's approval card, a job in the **owning repository** (temp worktree, never the primary checkout, like the reorder job) sets `status`, `decided` and `evidence`, runs the repository's checks, and opens a PR. Never a silent edit; the owning repository's agent follows up (an accepted proposal becomes steps there, by that repository's own rules). The panel shows "Decision sent: PR #n" or, on failure, why and what to do (B-193).
- **One PR per panel** (owner answer 14): the decisions made in one panel are sent together as one PR, one card listing them. Declining needs only the click; a reason is optional.
- **Inspect more** only reads: it expands `detail` or opens `doc` in the panel.

## 8. Who computes what

| Coordinator serves (in `work_graph`) | NERV computes |
|---|---|
| `category` per step (from the task field) | readiness display rules from category |
| `area` per step and the area list per project (misc when unmapped) | the misc fallback only when no area is served |
| `inProgress` from open PRs and claims | running coding jobs merged in |
| `rank` per step (section 0), `onCriticalPath`, `slack`, dependency edges | selection, "prioritise these" order (sent to the job's `propose`, which decides) |
| Markdown of linked files (by path, at the indexed commit) and open proposals | sanitised rendering, panel, proposal decisions as Orange actions |
| | collapse state, tree compaction, minimap tiles |

NERV reads the new fields with a fallback when they are absent (an older coordinator): no category, area misc, no in-progress marker.

## 9. Mock-ups

### Mac (wide)

```
┌ Workshop ─── [Graph|List|Tree] [Collapse all][Expand all] [ ] Show done ┐
│ Areas: [M4 Dashboard 62%] [M3 Assistant 30%] [M5 Integrations 10%] [misc]│
│ 3 selected · [Prioritise these] [Add to new queue] [⋯] [Clear]           │
├────────────┬─────────────────────────────────────────────────────────────┤
│ Not ranked │ ┌nerv:F-170 [docs][misc]┐  (new, place it)                  │
├────────────┼─────────────────────────────────────────────────────────────┤
│ Queue 1 [–]│ ①┌F-130-T18 [code][M4]┐──▶②┌F-164-T03 [code][M4]┐──▶④┌…┐  │
│            │  │● Claude #931     ⋯ ↗│    │ready · 2 h      ⋯ ↗│        │
├────────────┼─────────────────────────────────────────────────────────────┤
│ Queue 2 [–]│ ③┌B-194-T01 [code][M3]┐   ⑤┌F-155-T05 [owner check]◆┐     │
│            │  │ready · 1 h       ⋯ ↗│    │your turn              │     │
│            │ ▸ + 26 more · 41 h                                          │
├────────────┼─────────────────────────────────────────────────────────────┤
│ Parked     │ F-012-T04 · 2 steps blocked by it                           │
└────────────┴─────────────────────────────────────────────────────────────┘
 ①②… queue rank  ──▶ depends on  ● in progress  ◆ owner check  [ ] tags
```

### Phone (narrow)

```
┌ Workshop  [Tree ▾] ───────┐
│ ◂ M4 62% · M3 30% · … ▸   │  ← minimap strip, swipe
│ Goal: Workshop v2         │
│ ★ F-164-T09 your turn     │
│ └ ★ F-164-T04 ready 3 h   │
│   └ ★ F-164-T03 ● Claude  │
│ ▸ 4 blocked by owner check│
│ ✓ 6 done                  │
├───────────────────────────┤
│ 2 selected                │
│ [Prioritise these] [×]    │
└───────────────────────────┘
 ★ critical path; long press selects
```

### Page layout (owner decision 2026-12-05)

The owner, 2026-12-05 in chat: "in final design they should have close expand i think and whole page not scrollable"; Order "dont become a view in steps?"; then "yes, record it". This replaces the Mac mock-up above where they differ.

```
┌ NERV header ··· ● 2 agents: F-164-T53 · F-119-T12 ··· usage: Claude 41% · Codex 12% ┐
├ [search ···] chips │ Steps · Your turn · Summary │ view ▾ │ icon toggles │ 638 steps · 822 h ┤
├──────────────┬─────────────────────────────────────┬──────────────┐
│ ▾ Running (2)│ steps view: all the height left,    │ task panel   │
│ ▾ Done today │ scrolls inside itself               │ (click opens,│
│ ▾ Queues     │                                     │  Escape      │
│ ▸ Areas      │                                     │  closes)     │
│ ▸ Runway     │                                     │              │
└──────────────┴─────────────────────────────────────┴──────────────┘
Steps views: Graph · Tree · Kanban · Treemap · List (= the order) · Timeline
Summary: the project table, the solution-wide table, the charts
```

- **The page fills the window and never scrolls;** the side column, the steps view and the task panel each scroll inside themselves (F-164-T68).
- **Side column sections** collapse and expand, remembered on the device: Running (the Now lane, F-164-T65) and Done (F-164-T66) first, then Queues (a click filters the steps to that queue; F-164-T81, after the queues of F-164-T12), Areas, and Runway last, collapsed by default (F-164-T69).
- **Three main tabs:** Steps, Your turn, Summary. Order becomes the List view, where the steps are moved (F-164-T45, T58). Timeline is a Steps view, and the side column collapses on its own while it shows (F-170-T02). Charts move into Summary (F-166-T13).
- **One compact toolbar** with search, chips, the tabs, the view and icon toggles; every control stays in its place whatever the view (F-164-T70, F-169-T09). Owner 2026-12-11 (F-210-T01): the page switches (Graph, Kanban, Calendar, …) form a row of their own, first; the filters and actions a row below in whole groups, several rows when they do not fit.
- **A header strip on every page** shows the running agents next to the usage bar; a click opens the coding page (F-170-T07, F-170-T06).
- **Phone:** one column; the sections become a collapsible strip above the steps, and the panel opens full screen.

## 10. Accessibility and language

Every marker has text, not colour alone; selection, collapse and the tree work by keyboard; axe stays clean in Simple and Eva, dark and light; all new text in Italian and English, without backlog IDs in sentences (IDs appear only as card labels).

## 11. Owner answers (F-164-T02, 2026-12-02)

The owner took every proposed option except 13 to 15, where the owner chose: 13 the `proposals` block for every project; 14 one PR per panel; 15 the click is enough to decline. Answers: 1 the six plus purchase and hardware; 2 an agent proposes unclear categories, the owner confirms; 3 yes, each project's agent first checks every record sits under a milestone; 4 yes, "I'm on it" counts; 5 next milestone with a goal picker; 6 tree on the phone; 7 shared between Mac and phone (server-side); 8 checkbox plus select mode; 9 side panel on the Mac, full screen on the phone; 10 one queue setting, docs-only steps may share a repository; 11 a proposed runner waits for the OK; 12 pulled-in prerequisites are numbered; 16 records not in the order first, flagged "not ranked"; 17 queues in the coordinator's order file; 18 one flow with the area as a tag; 19 next 10, rest stacked. New: a Parked container (section 5c).

The questions as asked:

1. **Categories.** Are these six right: code, docs, research, evaluation, owner check, night run? Anything to add (for example "hardware" or "purchase")?
2. **Migration review.** For steps where the category is unclear, is a list in the migration PR for you to fill in fine, or do you want an agent to propose a value you only confirm?
3. **Areas.** Each roadmap milestone is an area, finer areas optional, misc for the rest: should each project's own agent first check that every record is listed under a milestone? (Superseded 2026-12-03: areas come from `docs/areas.json`; the coordinator reports a step tagged with an unknown area.)
4. **In progress.** Is an open PR, a claim and a running coding job enough, or should a step you marked yourself ("I'm on it") also count?
5. **Tree.** Should the tree start from the next milestone of the solution, or from a goal you pick each time?
6. **Default view.** Matrix or tree when you open the Workshop on the phone?
7. **Show done and collapse memory.** Show done starts off; both are remembered per browser (proposed): fine, or should the Mac and the phone share them?
8. **Selecting.** Checkbox on each card plus a Select mode (proposed): is that fine, or do you prefer only one of the two?
9. **Panel.** Side panel on the Mac and full screen on the phone (proposed), or a centred window (modal) on the Mac too?
10. **Queues.** Should the number of queues be one setting for all projects (proposed), and is "never two jobs in one repository" right for every repository (or may docs-only steps share one)?
11. **Assignment.** Should a proposed runner start on its own when its queue reaches it (proposed), or wait for you to confirm each one?
12. **Pulled-in prerequisites.** Should they take numbers too (so you see the whole chain 1..n), or stay unnumbered under the step that needs them (proposed)?
13. **Proposals.** Is a fenced `proposals` block in records and documents acceptable for every project (it needs a harness release and existing reviews moved into it), or should NERV first support only the coordinator's reviews?
14. **Decisions.** One PR per decision, or one PR per panel with all the decisions you made there (proposed)?
15. **Decline.** Should a declined proposal need a reason (your words), or is the click enough?
16. **Order of records not in the solution order.** After the listed ones by repository priority then ID (proposed), or should they be listed first so nothing unranked is hidden?
17. **Queues in the order file.** Is a queue section in the solution order file fine (one PR changes order and queues together, proposed), or should queues live only in NERV, outside the repositories?
18. **Graph rows.** Keep areas as rows, each in queue order (proposed), or one single flow in queue order with the area only as a tag?
19. **Tail length.** Show the next 10 and stack the rest (proposed), or another number?

## Reconsider when

The coordinator's `work_graph` contract changes, the harness step schema changes again, or the owner's check (F-164-T09) shows a view is not used.
