# Workshop card marks and controls mapped to Bricks (F-235-T01)

Read 2026-12-16 against `@voidbrain/bricks` 0.34.0 and reread 2026-12-19 against 0.36.0, the version NERV pins (`^0.36.0`, F-181-T48), and Bricks `origin/main` (Bricks source `projects/bricks/components/step-card.ts` and `work-graph.ts`), with `web/src/work-graph.ts` at `origin/main`. It is a reading of the inputs, not a browser run: what a slot draws is confirmed by the step that wires it (F-235-T02 for the first use). Nothing in the Workshop changes in this step.

How Bricks draws a card: `bx-work-graph` builds each `bx-step-card size="full"` from a `WorkGraphNode` (id, label, rank, hours, slack, state, critical, area, project, projectIcon, queue, lane, kanban, week, categoryIcon, categoryLabel, waiting). The host's `nodeTemplate` is the card's `bodyTemplate` (context: the node, `selected`), `handleTemplate` is a slot at the card's start, and the card has a `bxStepCardActions` slot that the graph fills with the Move earlier and Move later buttons. In 0.36.0 the Tree and List rows are not cards: they are plain `li` rows with a `button.bx-wg-row-btn` (id, state pill, queue, title). Bricks B-021-T01 (implemented on Bricks `main`, not in a release yet) draws them as `bx-step-card size="row"`; they take no host template, move or menu until 🧱 Bricks:F-017-T22.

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
| Search marks in card titles (F-169-T05) | `titleParts`, `<mark>` | body slot: on the `full` card the host's `nodeTemplate` replaces the id and title, so NERV's marked title goes there |

## Gaps: each is a 🧱 Bricks step before the NERV step that needs it

Each gap names the Bricks step that covers it. The Bricks records live in the Bricks repository; F-017-T31 to F-017-T35 were opened for this mapping in Bricks#521.

1. **Rows: search marks, recap, move and menu** (F-169-T05, `wg-row-recap`, `rowRecap`): the rows take no host markup, so the search marks in a row's title and the recap after it have nowhere to go, and a row has no move buttons or ⋯ menu. Covered by 🧱 Bricks:F-017-T22 (tree and list rows take the host's row body, move and menu), after 🧱 Bricks:B-021-T01 (rows as `bx-step-card` rows; implemented, waits for a Bricks release). Needed by F-235-T05.
2. **Card tooltip**: the hover title is the recap line plus the forecast start (`recapText`, `startTip`). `StepCardItem` and `WorkGraphNode` have no tooltip, and the body slot covers only the title button, not the card's meta. 🧱 Bricks:F-017-T31.
3. **Tree group rows: move and drag**: the Tree's group rows (`wg-tree-group`, `moveGroup`, `canMoveGroup`, `treeDragStart`, `treeDrop`) move a whole queue or area, and a row drags onto another group. F-017-T22 gives one row its move and menu, not a group row or drag. 🧱 Bricks:F-017-T35 (after F-017-T22). Needed by F-235-T10.
4. **Pick order number and per-card select and menu**: `wg-pick-n` shows the order the owner picked cards in, and a done card shows no checkbox or ⋯ button. `selectedIds` is a set with no order, and `selectable` and `menu` apply to every card (Bricks already hides the move buttons on done cards: `work-graph.ts` l.532 in 0.36.0). 🧱 Bricks:F-017-T32.
5. **Outside the filters** (`outside(node)`, class `.outside`): a card drawn faint because the filters leave it out has no input; `WorkGraphHighlight` is `lineage` or `dim` only. 🧱 Bricks:F-017-T33 (a third value, or a recorded decision that the host uses `dim`; the owner may prefer that).
6. **Screen-reader line** (`wg-sr`: title, state, macro, queue, start, slack, working): `bx-step-card` has an `ariaLabel` input, but `bx-work-graph` never sets it on any card or row (0.36.0 and Bricks `main`). 🧱 Bricks:F-017-T34.

Dropped on the 2026-12-19 reread: the Eva state glyph. `bx-step-card` has drawn the state glyph since Bricks 0.15.0 (`#glyph` in `step-card.ts`: done = frame with a tick, available = diamond, locked = lock, any other state = triangle) in the `full` card's meta and the one-line row, and NERV supplies the state words through `stateWord`. Whether the `eva` theme shows it as NERV's skin does is the visual check of F-235-T02, not a Bricks gap.

Two things stay NERV's and need no Bricks step: the toolbar's filters and the task panel (`bx-dialog`, already Bricks), and the planning data that feeds the nodes.

## For the next steps

- F-235-T02 needs gaps 2, 4 and 6 (🧱 Bricks:F-017-T31, F-017-T32 and F-017-T34) and F-235-T08 gap 5 (🧱 Bricks:F-017-T33), the ones the Graph cards show; if Bricks has not released them it skips with the Bricks step named, as the brief says.
- F-235-T05 needs gap 1 and F-235-T10 gaps 1 and 3 (🧱 Bricks:B-021-T01 released, F-017-T22, F-017-T35) before it can remove the NERV rows.
