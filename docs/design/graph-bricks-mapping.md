# Workshop card marks and controls mapped to Bricks (F-235-T01)

Read 2026-12-16 against `@voidbrain/bricks` 0.34.0 (the installed types and `fesm2022/voidbrain-bricks-components.mjs`) and `web/src/work-graph.ts` at `origin/main`; rechecked 2026-12-17 (neither `package.json` nor `web/src/work-graph.ts` changed since). It is a reading of the inputs, not a browser run: what a slot draws is confirmed by the step that wires it (F-235-T02 for the first use). Nothing in the Workshop changes in this step.

How Bricks draws a card: `bx-work-graph` builds each `bx-step-card size="full"` from a `WorkGraphNode` (id, label, rank, hours, slack, state, critical, area, project, projectIcon, queue, lane, kanban, week, categoryIcon, categoryLabel, waiting). The host's `nodeTemplate` is the card's `bodyTemplate` (context: the node, `selected`), `handleTemplate` is a slot at the card's start, and the card has a `bxStepCardActions` slot that the graph fills with the Move earlier and Move later buttons. Tree and list rows use the same card at size `row`.

## Mapped, no gap

| NERV mark or control | Where in `work-graph.ts` | Bricks input |
| --- | --- | --- |
| ID, title, rank | `wg-node-id`, `wg-node-title`, `wg-rank` | `WorkGraphNode.id`, `label`, `rank` |
| Project mark and name | `repoMark`, `wg-repo`, `wg-list-icon` | `projectIcon`, `project` |
| Hours (⏱) and slack | `nodeHours`, `slackShort` | `remainingHours`, `actualHours`, `slack` (shown in the card's meta) |
| State and its words | `stateWord`, `wg-row-state` | `state`; words through `StepCardItem.stateWord` |
| Critical path | `critical` class, `wg-tree-star` | `critical` on node and edge |
| Category icon | `wg-cat` (F-164-T22) | `categoryIcon`, `categoryLabel` |
| Waiting stripes (open PR, to verify) | `waitingWords`, `.waiting` | `waiting` (the card draws the stripes and the words) |
| Area colour and legend | `areaColour`, `--wg-area` | `area`, `areaOrder`, `showLegend` |
| Lineage and dimming | `lineage`, `dim`, `inLineage` | `highlight` (`lineage` or `dim`) |
| Needs and waits tags | `wg-role`, `roleOf` | `WorkGraphRole` from the kept focus; words `labels.needs`, `labels.waits` |
| Kept focus | `hover`, kept focus (F-164-T46) | `focus` model, `nodeFocus` output |
| Select checkbox | `wg-pick` | `selectable`, `selectedIds`, `selectionToggle` (Shift for a range); lasso `lassoSelect` |
| Card menu | `wg-menu`, `menuAt`, `menuKey`, `pressStart` | `menu`, `menuRequest` (the ⋯ button, Menu key, Shift+F10, right click and long press are built in) |
| Move earlier and later on a card | `wg-move`, `move` | `movable`, `move` output; the buttons sit in `bxStepCardActions` |
| Queue mark (runner icon and word) | `wg-queue` | `WorkGraphNode.queue` (the card shows it); the word comes from NERV's `queueWord` |
| Kanban, To verify, fold, treemap colour and size | `wg-verify-show`, `wg-fold`, `wg-tm-*` | `kanban`, `showToVerify`, `matrixFolded`, `foldChange`, `matrixHeadTemplate`, `matrixFoldTemplate`, `treemapColorBy`, `treemapSizeBy` (Bricks 0.26.0) |
| Open a card | `openNode` | `nodeOpen` |

## Mapped through the host's slots (confirm in F-235-T02)

These have no input of their own, but the card's `nodeTemplate` (body) and `handleTemplate` slots take NERV's markup. If the body slot cannot hold them on one card size, the row becomes a Bricks step (see the gaps).

| NERV mark | Where | Slot |
| --- | --- | --- |
| Working mark (▶ and who is working) | `wg-working`, `cardWorking`, `workingShort`, `workingFull` | body slot |
| Runner name and "waiting for OK" | `wg-runner`, `wg-runner-pending` | body slot |
| Macro mark | `wg-macro`, `macroShort` | body slot |
| Start forecast and prerequisites line | `wg-starts`, `wg-prereq`, `startsShort`, `prereqShort` | body slot |
| Owner face and kind (Your turn, List) | `owner-face`, `kindWord` | body slot |
| Note mark ✎ and the area place (n/of) | `wg-note-mark`, `wg-area-pos` | body slot |
| List row recap after the title (what it waits on, when it fits) | `wg-row-recap`, `rowRecap` | `row` size: the second line (`twoLines`, `meta`) takes the recap; the "when it fits" rule goes (Bricks cuts with an ellipsis) |
| Screen-reader line (title, state, macro, queue, start, slack, working) | `wg-sr` | `ariaLabel` input on the card |

## Gaps: each is a 🧱 Bricks step to open before the step that needs it

These are recorded here and in F-235's notes. They are Bricks work, not worked around in NERV (the Bricks records live in the Bricks repository, which this job does not edit).

1. **Search marks in titles** (F-169-T05): `StepCardItem` has no way to mark the words of a query inside the title (`<mark>` today, `titleParts`). Needs an input such as `titleMarks` (parts with a mark flag) or a `markQuery`. Needed by F-235-T02 (Graph cards) and F-235-T05 (list and tree rows).
2. **Card tooltip**: the hover title is the recap line plus the forecast start (`recapText`, `startTip`; the treemap adds ID and title). The card has no tooltip input. Needs `StepCardItem.tooltip`.
3. **Eva skill-tree skin** (`skin="eva-skill-tree"`): Bricks has the `eva` theme (`data-bx-theme`), but the card draws no state glyph (diamond, frame with a tick, lock, triangle) and no Eva state words beyond `stateWord`. Needs a theme-driven state glyph on the card, or an `item.glyph` slot. NERV keeps the words and the choice of skin.
4. **Tree rows: group move and drag**: the Tree's group rows (`wg-tree-group`, `moveGroup`, `canMoveGroup`, `treeDragStart`, `treeDrop`) move a whole queue or area; Bricks' `movable` and `move` act on one card only, and tree rows have no group row or drag target. Needs a group-row slot with move controls, and drag and drop on rows. Needed by F-235-T05.
5. **Pick order number and per-card selectable**: `wg-pick-n` shows the order the owner picked cards in, and a done card shows no checkbox or ⋯ button. `selectedIds` is a set with no order, and `selectable` and `menu` are for all cards. Needs a `selectionOrder` number on the checkbox and a per-node way to turn `selectable`, `menu` and the move buttons off (for done steps).
6. **Outside the filters** (`outside(node)`, class `.outside`): a card drawn faint because the filters leave it out has no input; `highlight` has `lineage` and `dim` only. Needs a third value (or the host dims through `dim`; the owner may prefer that).

Two things stay NERV's and need no Bricks step: the toolbar's filters and the task panel (`bx-dialog`, already Bricks), and the planning data that feeds the nodes.

## For the next steps

- F-235-T02 starts with gaps 1 to 3 and 5, the ones the Graph cards show; if Bricks has not shipped them it skips with the Bricks need named, as the brief says.
- F-235-T05 needs gap 4 (tree group move) before it can remove the NERV rows.
