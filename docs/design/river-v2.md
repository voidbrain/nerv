# Batch river v2 (F-181-T12, F-181-T20)

Status: the landing area and the right column are **approved** as drawn on 2026-12-22 (next two sections). The rest: **proposal**, second pass 2026-12-11 (below, [Second pass](#second-pass-2026-12-11)). First pass 2026-12-11 (F-181-T12), kept as it was from "Today's page" to "Owner questions". The owner picks which build steps to run (𖣂 NERV:F-181-T13 to F-181-T21, re-cut in the second pass). Owner request: 2026-12-10 in chat, with a paper sketch (kept out of Git; F-181-T12 describes it). Owner 2026-12-11: start from today's page.

v2 **replaces** the river (owner decision 2026-12-10: one version of each thing). In the owner's words: "basically it is dropping nite zones for a dedicated panel, the rest should be the same". Layout A ([batch-river.md](batch-river.md)) stays: past on top, now in the middle, the future below.

## Approved: the landing matrix (2026-12-22)

**APPROVED** by the owner on 2026-12-22 in chat ("i like it"): the reference for 𖣂 NERV:F-238-T04. It replaces the Landing zone of the second mock (mock2-1440.png); the rest of that mock stays the reference. Invented data; source [matrix.html](river-v2/matrix.html).

![The River with trains above landers above the queues, at 1440 px](river-v2/matrix-1440.png)

From the bottom up:

1. The future steps, not in a batch yet.
2. The queue columns: waiting batches, then the running batch, with their step cards.
3. The now line.
4. One row of lander cards, one per repository. A card is as wide as a queue column, never full width.
5. Each repository's trains, directly above its lander; the train nearest landing is on top.
6. The past.

Arrows go up: queue to lander (many to many), lander to train. The old Landing zone goes. "No train yet" says why. A repository with no lander and no train shows nothing.

Stacked (**APPROVED**, owner 2026-12-22, "nice"; 𖣂 NERV:F-238-T07; source [compact.html](river-v2/compact.html)): landers and trains get the batches' Stack button, and Stack all switches all of them.

![The River with batches, landers and trains stacked](river-v2/compact-1440.png)

Return lines (**APPROVED**, owner 2026-12-22, "yep"; every line 2 px, close dots, a dot only where lines join: the ones at the drawing's corners mean nothing; 𖣂 NERV:F-238-T08; source [return-lines.html](river-v2/return-lines.html)): a red dashed line with an arrow from work sent back to the batch that fixes it, an amber dotted one for a carried step. With no batch on it the card says who is, or "nobody on it"; when NERV cannot tell, nothing.

![Return lines from a PR sent back and a failed train to the batches fixing them](river-v2/return-lines-1440.png)

On the phone (**APPROVED**, owner 2026-12-22, "approve"), one repository shows at a time, with a tab for each:

![The River on the phone](river-v2/river-phone.png)

## Approved: the right column's panels (2026-12-22)

**APPROVED** by the owner on 2026-12-22 in chat ("approve"): the reference for 𖣂 NERV:F-261. Invented data; source [panels-and-phone.html](river-v2/panels-and-phone.html). It replaces the second mock's right column, about 400 px wide.

![The right column at 320 px: Run, Calendar, Planned and Unplanned as panels](river-v2/panels-default-1440.png)

![A step and a batch open as panels in the column, with Planned dragged out and floating](river-v2/panels-open-1440.png)

- One column, 320 px, whatever it shows.
- Every panel folds, resizes, reorders by dragging, floats when dragged out and snaps back. Everything also works by keyboard.
- A batch or a step opens as a panel in that column; the page does not move.
- Planned gets the free height. The arrangement is remembered.
- The phone keeps full-screen panels.

For both, a real screenshot with several repositories is compared side by side with the drawing before any PR is marked ready.

## Today's page

These screenshots come from `main` at 1a6f2ca (2026-12-11, after NERV#1473 landed), built with `npm run build`. The data is invented, the same as in `test/workshop-river.browser.mjs` (Simple theme, dark mode, orange colour). Each numbered box marks a part as **keep**, **move** or **drop**. The table below says what happens to each one. The rows marked — have no box: Queues in parallel and Find a step (above the zoom), and the parts that this data does not show.

![Today's river at 1440 px, with a batch's side panel open](river-v2/today-1440.png)

![Today's river at 390 px](river-v2/today-390.png)

## Every part of today's river

| # | Part (step) | v2 | Where it goes |
|---|---|---|---|
| 1 | "Planned: 2 queues" line (F-170-T22) | move | Into the **Run** setting's own words (F-181-T17). It still says the count is a plan until F-185-T04 drives it. |
| 2 | Zoom: hours, day, week, genes (F-181-T05) | keep | Unchanged. |
| 3 | One column per queue, with its head (F-181-T03) | keep | Heads gain a ⋯ menu and "+ Queue" at the end (F-185-T10, already planned). |
| 4 | Past zone (F-181-T03) | move | Moves above the Landing zone and is **grouped by train**, with a date line between days. Scroll up for older trains (F-181-T18). |
| 5 | The now line | keep | Sits under the Landing zone. |
| 6 | Running batches (F-181-T03, F-181-T07) | keep | Each band gains one icon per step (kind or state, 🧑 for owner steps, a small "waits on you" mark) and an arrow up to the Landing zone (F-181-T16). Genes, the running step and done counts stay. |
| 7 | Queued batches (F-181-T03) | keep | Drawn dashed and stacked under their queue. Each one says its estimated start (F-181-T16). |
| 8 | The future zone's date lines (F-181-T05) | drop | The bottom pool's estimate labels replace them (F-181-T14). |
| 9 | Night bands with their free hours (F-181-T05) | move | Into the side panel's **Nights** tab (F-181-T13). The owner asked for "no night strips in the future zone". |
| 10 | Owner session marks (F-181-T05) | move | Into the side panel's **Me** tab (F-181-T13). |
| 11 | The batch side panel (F-181-T03, F-181-T10) | keep | It shares the side column with Nights and Me. A click on a batch or a slot opens the one group panel (F-181-T10), and Back returns to the tab. |
| 12 | Queue tabs on a phone (F-181-T03) | keep | Unchanged. |
| — | Blockers across the river (F-181-T03, B-293) | move | They become folded **Blocked** and **Parked** groups at the end of the pool (F-181-T14). Red stays only for what is really blocked. |
| — | Gene stacks, the running step, real done counts (F-181-T07, NERV#1473) | keep | Unchanged. |
| — | Dependency lines, always on, across queues (F-181-T08) | keep | Lines to steps that are in no batch end at the step's chip in the pool, not in a separate "Outside the queues" column (F-181-T14). |
| — | Find a step (F-181-T09, NERV#1473) | keep | It also finds a step in the pool and says its estimate label. |
| — | What-if queue switch (F-181-T09, NERV#1473) | move | The **Run** setting replaces it (F-181-T17): one setting, shared with the Timeline. |
| — | The river's own scroll and drag to pan (F-181-T11) | keep | Unchanged; the side column scrolls on its own. |
| — | Landing zone with trains and their checks (F-191-T03) | keep | On top, under the past, as the sketch shows. |
| — | Add a queue (F-185-T10) | keep | "+ Queue" in the toolbar and at the end of the queue heads. |

## The mock

The mock shows the same page at 1440 px after the change. It is a picture, not code: [river-v2/mock.html](river-v2/mock.html) is its source, with illustrative IDs and times.

![River v2 mock at 1440 px](river-v2/mock-1440.png)

From top to bottom:

- **Toolbar.**
  - **Run** N agents (1, 2, 3, …) for 1 h, 1 day, without end, until tonight, from 01:00, or until a named step is ready. The forecast and the river follow it at once.
  - Find a step, the zoom and **+ Queue**.
  - A line under the toolbar says in words that the Run setting is a plan until F-185-T04 drives it.
  - Owner 2026-12-11 (screenshot of the built toolbar): "can you pleas stop concatenate and give a proprer organizazion?" "i know we already planned Queues in parallel Find a step fixing, all that wasted space too?": one organised row with token gaps and no wide empty spaces; that line becomes a word in the Run block with its explanation behind an info button (F-181-T17, F-181-T18).
- **Past.** Scroll up for older work, one row per train, with a date line between days.
- **Landing.** The train now in CI, with its PRs as cells. Each cell names its state in words (passed, running with its checks, waiting).
- **Now line.**
- **Queues side by side.**
  - The running batch is a card with one icon per step: done, running now, to do, and 🧑 for owner steps. An agent step that waits on an owner step gets a small "you" mark.
  - An arrow says the batch lands with the next train.
  - The next batches wait under the running one, dashed. Each has its estimated start, and dependency lines run between batches.
- **Pool: not in a batch yet.** Each queue picks from the top.
  - The work is in Workshop order, grouped by estimate labels ("~22:00 today", "tomorrow ~01:00", "12 Dec", "next week", "later").
  - The further down, the less detail: steps first, then only counts.
  - Folded Blocked and Parked groups close the pool.
- **Side column.**
  - Two tabs, **Nights** and **Me**, each with a week calendar on top that shows its slots, and the slot cards under it.
  - Every slot says **kept**, **planned** or **unplanned** in words. The border (solid, dashed, dotted) only repeats it.
  - A planned slot offers "Pick steps from the river's bottom": its chips in the pool gain an "Add to Night Fri 12 Dec" action, so you choose by click, not drag.

**On a phone** (390 px):

- The queue tabs stay. The pool follows the chosen queue's batches.
- Nights and Me open full screen from a button in the toolbar, as the batch panel does today.
- Found in the 390 px screenshot: the Workshop's side sections (Now, Done, Areas, Arrange, Agent runway) come before the river, about one screen of scrolling. F-181-T19 folds them on a phone when the river is open.

## Bricks first

New parts start in 🧱 Bricks; NERV keeps the data and the wiring.

- **🧱 Bricks:F-033-T07**: bx-river gets the Landing zone (trains as bands with PR cells and state words) and the past grouped by train, with day lines.
- **🧱 Bricks:F-033-T08**: bx-river gets the bottom pool: groups under estimate labels, step chips with their area square, folded Blocked and Parked, and a pick action on chips. It drops the future day strips.
- **🧱 Bricks:F-033-T09**: bx-batch-band gets step icons (kind or state, owner marker, "waits on you" mark) and a dashed look for queued bands.
- **🧱 Bricks:F-033-T05** (already planned): lines without a selection. Lines to unqueued steps end in the pool (F-033-T08) instead of an outside column.
- **Reused**: bx-calendar, the calendar F-170 uses (slots, kept and planned); bx-tabs (Nights and Me); the F-181-T10 group panel (slot and batch details); bx-select (the Run setting).

## Build steps (for the owner to choose)

All are planned, at agent speed, estimated 2026-12-11; not a measurement. Each one is a NERV step that adopts a released Bricks part where it needs one. Total about 13 h NERV and 6.5 h Bricks.

| Step | What | Estimate | Waits on |
|---|---|---|---|
| 𖣂 NERV:F-181-T13 | Side panel with Nights and Me: calendar on top, slot cards under it, kept, planned and unplanned in words; night bands and owner marks leave the river | 3 h | F-181-T10 |
| 𖣂 NERV:F-181-T14 | The bottom pool: unassigned work in Workshop order under estimate labels, folded Blocked and Parked; the date lines leave the river; lines end at pool chips | 2.5 h | 🧱 Bricks:F-033-T08, F-181-T08 |
| 𖣂 NERV:F-181-T15 | Pick steps from the pool into a night or a session slot | 1.5 h | F-181-T13, F-181-T14, F-170-T10 |
| 𖣂 NERV:F-181-T16 | Step icons on batch cards, 🧑 owner steps and "waits on you", queued batches dashed, the estimated start on every queue, batch and step card | 1.5 h | 🧱 Bricks:F-033-T09 |
| 𖣂 NERV:F-181-T17 | Run setting: N agents for a duration or until a step is ready; it replaces the what-if switch and stays a plan in words until F-185-T04 | 2 h | F-181-T09 |
| 𖣂 NERV:F-181-T18 | Past grouped by train with day lines; an arrow from each running batch up to the Landing zone | 1.5 h | F-191-T03, 🧱 Bricks:F-033-T07 |
| 𖣂 NERV:F-181-T19 | On a phone, the Workshop's side sections fold while the river is open | 1 h | none |

A suggested order: F-181-T13 first, since it gives nights and sessions their new place before the river drops them. Then F-181-T14 and F-181-T16, which the Bricks release unblocks together. F-181-T15, F-181-T17 and F-181-T18 follow once their dependencies land.

## Owner questions

1. Should the pool show your owner steps (🧑) with the agents' work, as the mock does, or only under the **Me** tab? The record says they "stay in the main flow", so the mock keeps them in the pool.
2. Should the Run setting replace the Timeline's "Queues in parallel" too (one setting, assumed here), or only the river's what-if switch?

## Second pass (2026-12-11)

𖣂 NERV:F-181-T20. The owner reviewed the first mock on 2026-12-11 and answered in three messages. This section answers each point. The first mock ([mock.html](river-v2/mock.html), [mock-1440.png](river-v2/mock-1440.png)) stays beside the new one. The new mock is [river-v2/mock2.html](river-v2/mock2.html), a picture with invented IDs and times on the workspace tokens (Simple, dark, orange). Its variants are picked with `?v=main`, `phone`, `inplace`, `split` or `list`. The PNGs were rendered with `test/fixtures/browser.mjs` (headless Chrome).

![River v2 second mock at 1440 px](river-v2/mock2-1440.png)

![River v2 second mock at 390 px](river-v2/mock2-390.png)

### Owner answers

- **Owner steps in the pool** (first-pass question 1): yes, 🧑 steps show in the pool alongside the agents' work.
- **One Run setting** (first-pass question 2, "shared yes"): the river's Run setting and the Timeline's "Queues in parallel" are one setting. Changing one changes the other.
- **Dependency lines stay** (point 9): the owner's "no" was a question. F-181-T08's lines and 🧱 Bricks:F-033-T05 keep their scope.
- **Narrower queue columns**, so the river has room: 250 px each in the mock, then "+ Queue".
- **Stack all**: the stack button also has a global version in the toolbar.

### Each point

| # | Owner point | The second pass |
|---|---|---|
| 1 | Week and Month calendar, the same cells | One calendar with Week and Month. Both views use the same square day cell (🧱 Bricks:F-033-T10). |
| 2 | Nights and Me | Assumption (main session): two toggles on one calendar, both on by default. A night (☾) and a session (🧑) show side by side in a day cell. |
| 3 | Day lines and Now | Every day line starts with a calendar icon, in the past, between the queues and in the future. A **↓ Now** button in the toolbar scrolls back to the now line after a scroll. |
| 4 | No line breaks | Assumption: "avoid brakes" means line breaks. Cards, chips, heads and toolbar text stay on one line. A long title ends in an ellipsis and its full text is the tooltip. |
| 5 | Three zones | The right column holds the calendar, then **Planned** (slots with their steps), then **Unplanned** (steps to place). A click on a day shows that day's slots under the calendar (assumption: no dialog). A step goes to a day or a slot by drag and drop, or by right-click **Assign to…**. Assign to… also opens from the keyboard (context-menu key, Shift+F10) and by a long press on a phone. "Pick steps from the river's bottom" goes. |
| 6 | "A and B pick from the top" | It names no queues now: "each queue picks from the top". |
| 7 | + Queue | By default a new queue starts at the now line beside the others. Assumption: its form offers Start now, at a time (tomorrow 01:00) or after a step. A queue that starts later has a dashed head saying "starts tomorrow 01:00", and its first batch sits below the now line at that time (Queue C in the mock). Adding a queue adds a row to the Run block (point 12), so the queue and the plan are one thing. |
| 8 | Compact queues, stacked on demand | A **Stack** button on each queue head, and **Stack all** in the toolbar. Stacked, a queue shows its batches as full step cards: project icon, category colour on the edge, ID and title, kind and state, hours and start. Done steps fold into one "6 done" line (Queue B in the mock). |
| 9 | Lines between queues | They stay (owner answer). The mock keeps the dashed line from A·14 to B·8. |
| 10 | The future | Every chip carries its project icon. "+ 6 more", "next week" and "later" expand on click. On the owner's doubt ("nice but not really a flow"), the mock proposes a **flow**: the future continues the river's time axis under the queues, the estimate labels become positions on that line, and the day lines cross it. A Flow \| List switch shows both while the owner chooses; the List is the first pass's grouped list with icons and expansion ([mock2-future-list.png](river-v2/mock2-future-list.png)). |
| 11 | Key points | Milestones are drawn where the forecast places them, for example "~18 Dec · area workshop-and-planning complete" and "~8 Jan · River v2 complete". |
| 12 | Run in the right column | The Run block sits on top of the right column, one row per run: "Run 2 agents until tomorrow 07:00", "Start 1 agent at tomorrow 01:00". A row opens to show the agents it runs (queue, tool, batch, step now), with links to ask Misato and to the code page once that exists. One muted line says it is a plan until the running agents read it (F-185-T04). |
| 13 | − Day + | It becomes a select named **Zoom: Day** (hours, day, week, genes). Ctrl and the wheel still zoom. |
| 14 | What-if | Assumption (main session): **What if: +1 agent now** in the Run block redraws the river in place. Change labels mark what moved ("starts 2 h earlier", "ready tomorrow 07:00, was 11:00", a milestone's new date with the old one). A summary line carries **Apply** and **Discard**. Apply changes the Run rows, and so the Timeline. The alternative is an A/B split, the plan on the left and the change on the right, with the differences outlined. Both are drawn below for the owner to pick. |
| 15 | Build steps | Re-cut below, Bricks first. |
| 16 | Open questions | Both first-pass questions are answered (above). The two new choices are under [Owner questions, second pass](#owner-questions-second-pass). |

What-if in place:

![What-if in place, with change labels](river-v2/mock2-whatif-inplace.png)

What-if as an A/B split:

![What-if as an A/B split](river-v2/mock2-whatif-split.png)

**On a phone** (390 px): the toolbar keeps Find, Zoom, ↓ Now, **Plan** and ⋯ (Stack all, + Queue). Plan opens the right column full screen: Run, the calendar, Planned and Unplanned. The queue tabs stay, and a later queue's tab is dashed with its start. The future flow follows the chosen queue. Assign to… opens on a long press; drag and drop is for a pointer.

**Words.** "Unplanned" names the zone of steps to place. A slot still says kept or planned in words, and its border only repeats it. Assumption: Unplanned lists the owner steps (🧑) and night-run steps that are in no slot; any other step can still be dragged from the river's future.

### Bricks first (second pass)

- **🧱 Bricks:F-033-T07** (2.5 h): plus a calendar icon on each day line.
- **🧱 Bricks:F-033-T08** (3.5 h, was 2.5 h): the future below the queues, in the layout the owner picks. Chips get project icons and owner steps, groups expand on click, and milestones are drawn. Chips drag and open a context menu, which replaces the pick action.
- **🧱 Bricks:F-033-T09** (2.5 h, was 1.5 h): plus a stacked look with full step cards.
- **🧱 Bricks:F-033-T10** (new, 2.5 h): bx-calendar with the same cell in week and month, nights and sessions side by side, and a day or slot that takes a dropped step.
- **🧱 Bricks:F-033-T11** (new, 3 h): bx-river with narrower queue columns, a dashed head for a queue that starts later, Stack per queue and for all, Zoom as a named select, and a Now button.
- **🧱 Bricks:F-033-T12** (new, 2 h): bx-river what-if change labels and a summary line with Apply and Discard.
- **Unchanged**: 🧱 Bricks:F-033-T05 (lines stay). Reused: bx-menu (Assign to…), bx-select, bx-toggle.

Recorded in bricks#244. Bricks total for the second pass: about 16 h.

### Build steps (second pass)

All planned, at agent speed, estimated 2026-12-11; not a measurement. NERV total about 18.5 h.

| Step | What | Estimate | Waits on |
|---|---|---|---|
| 𖣂 NERV:F-181-T13 | Right column: calendar (Week and Month, Nights and Me toggles), the clicked day's slots, Planned; night bands and owner marks leave the river; Plan on a phone | 3 h | F-181-T10, 🧱 Bricks:F-033-T10 |
| 𖣂 NERV:F-181-T14 | The future below the queues: estimate labels in the picked layout, project icons, owner steps, expanding groups, milestones; date strips go | 3 h | 🧱 Bricks:F-033-T08, F-181-T08 |
| 𖣂 NERV:F-181-T15 | Unplanned zone; drag and drop or Assign to… onto a day or slot | 2 h | F-181-T13, F-181-T14, F-170-T10, 🧱 Bricks:F-033-T10 |
| 𖣂 NERV:F-181-T16 | Step icons, owner marks, dashed queued batches; Stack per queue and Stack all; narrower columns | 2.5 h | 🧱 Bricks:F-033-T09, 🧱 Bricks:F-033-T11 |
| 𖣂 NERV:F-181-T17 | The Run block in the right column, one setting with the Timeline's Queues in parallel; + Queue adds a run, a later queue's head dashed | 3 h | F-181-T09, F-185-T10, 🧱 Bricks:F-033-T11 |
| 𖣂 NERV:F-181-T18 | Past by train, day lines with a calendar icon, the Landing arrow, Now, Zoom as a select | 2 h | F-191-T03, 🧱 Bricks:F-033-T07, 🧱 Bricks:F-033-T11 |
| 𖣂 NERV:F-181-T19 | On a phone, the Workshop's side sections fold while the river is open (unchanged) | 1 h | none |
| 𖣂 NERV:F-181-T21 | What-if preview with change labels, Apply or Discard (new) | 2 h | F-181-T17, 🧱 Bricks:F-033-T12 |

A suggested order: the Bricks release with F-033-T09 to F-033-T11 first. Then F-181-T13 and F-181-T16, then F-181-T17, then F-181-T14 once the owner picks the future's layout, then F-181-T15 and F-181-T18, and F-181-T21 last.

### Owner questions, second pass

1. The future under the queues: a **flow** on the river's time line (the main mock) or the **grouped list** (mock2-future-list.png)? F-181-T14 and 🧱 Bricks:F-033-T08 build only the one you pick.
2. What-if: drawn **in place** with change labels (assumed), or as an **A/B split** side by side? F-181-T21 and 🧱 Bricks:F-033-T12 assume in place.

## Built against the mock (2026-12-13)

𖣂 NERV:F-181-T33, F-181-T35 and B-361, Queue A batch 57, on 🧱 Bricks 0.33.0. The River as built, rendered at 1440 and 390 px (Simple, dark, orange) on the live-shaped fixture of the mock suite (test/fixtures/river-mock.mjs): two queues with batches from NERV's queue store and running steps, Queue A folded to its ticks and Queue B stacked as in the mock, a landed train and a landing one with their PRs, a queue set for later, and work in no batch. Queue A batch 56's first render is in git history under the same names.

![The River as built, 1440 px](river-v2/built-2026-12-13-1440.png)

![The River as built, 1440 px, scrolled to the pool](river-v2/built-2026-12-13-1440-flow.png)

![The River as built, 390 px](river-v2/built-2026-12-13-390.png)

Zone by zone (mock → built):

| Zone | State | What is left |
|---|---|---|
| 1. Panel head and toolbar | differs (owner, 2026-12-14) | One row: "Work across projects", the view tabs (Steps selected; they replace the mock's "· Steps ▸ River", B-381), Find a step, Zoom, Stack all, ↓ Now (always on the row), + Queue; it wraps under the tabs when the line is short. The Workshop toolbar keeps only its view picker (River pressed) above the river (B-381: the owner could not leave the River, "river page is missing the buttons panels so i cannot navigate pages"); no side column on the River (F-181-T35). Kept beyond the mock: the dependency lines switch (F-181-T29) at the row's end. |
| 2. Past by train | matches | "▲ Past: scroll up for earlier trains … by train", a day line, one bordered row per landed train ("Train #71 · landed 08:10 · 2 PRs · checks passed"); its PRs open on a click. F-181-T31: an opened train shows the store batches it carried ("A·12 · Finished · 2/2 done") in their queue columns; a batch in no train stays in the past after the trains, with no day line and "0 h left" (🧱 Bricks:F-033-T28, bricks#341). |
| 3. Landing | matches, one gap | Cells with project, number, title and checks; the train's start. Differs: the mock's "about 22:40" (expected merge) has no source yet, and the merged count sits under the train's head beside its meter (kept, owner 2026-12-11). |
| 4. Queue heads | matches, one gap | Under the now line, "Queue A" with the runner muted, Stack, a later queue dashed with its start. F-181-T39: each head's ⋯ opens a bx-menu (Stack or Unstack and Ask Misato; Remove on a later queue). Differs: the later queue says "starts 8 Dec 01:00" where the mock says "tomorrow 01:00". |
| 5. Running batch | matches | One-line head (label, status, start, count, hours left; cut with an ellipsis in a 240 px column, every word in its name), the note "Alpha:F-001-T04 now · Alpha:F-001-T05 ~12:00" from the forecast, and the mock's ticks on one row (🧱 Bricks 0.33.0, F-033-T24): equal boxes, done a ✓ on green, the step now a dot in a doubled accent ring, the owner's step its face in violet, empty circles to do. |
| 6. Time axis | matches | The now time on the rail beside the running bands, a day line with its calendar icon where the day changes, each later band at its start (batch starts and step estimates from the forecast). |
| 7. Lands with the next train | matches | Over each running band while a train lands. |
| 8. Future (pool) | matches | "Not in a batch yet · Workshop order · each queue picks from the top" with Flow | List (Flow by default), one row per estimate label, "+ N more" after 5 chips, a folded row "20 steps · about 20 h · click to open", milestone chips, Blocked and Parked on one line. NERV draws a milestone for every feature that completes; which are key points is the owner's call (F-181-T36). |
| 9. Run panel | differs | Rows per queue with runner and step now, Ask Misato, + Add a run, What if, the plan line match. Differs: the head "the same as the Timeline's Queues in parallel" (built: the select), ⋯ on the run rows, "Code page", "Start 1 agent at tomorrow 01:00 · Queue C": F-181-T38. |
| 10. Calendar panel | partly | The plan column at the mock's width (400 px); Week \| Month with the Nights and Me toggles on one row, no title and no Day off or Holiday, a legend line under the days (🧱 Bricks 0.33.0, F-033-T23; the week starts on today). Differs: a night and a session in one day are stacked, not side by side (🧱 Bricks:F-033-T25); no day is picked on open ("Pick a day" stays); the "Plan" title and the one frame: F-181-T38. |
| 11. Planned | differs | One line per slot; the mock draws each slot as a card with its steps and "Drop steps here": F-181-T38. |
| 12. Unplanned | differs | Steps with Assign to… as built, inside the one plan frame under the fold of a 1036 px window; the mock gives it its own panel: F-181-T38. |
| 390 px | matches, one gap | The River fills the window below its toolbar (B-361; a browser test at 390 × 844 and 390 × 1600), the toolbar is one row (Find, Zoom, ↓ Now, Plan, ⋯ holding Stack all, the lines switch and + Queue; 🧱 bx-toolbar-overflow, F-006-T22), queue tabs, past, Landing, now line, bands and flow. Differs: the page header above the panel takes about 200 px, Find a step narrows to fit the Italian words and the Zoom label is left to the select's name. |

2026-12-14 (line 2: 𖣂 NERV:F-181-T39, F-181-T31, F-181-T43): the queue heads' ⋯, the past batches under their train, and the River's times from NERV's batches (the running card ends at now plus its hours, "code · running now · 1 h · ~12:00" at 11:00, each next card after it, as the mock's "runs now 1.5 h · ~00:00" at 22:30). Rendered beside mock2-1440.png on the mock suite's fixture; not verified on the owner's live River. Still differs here: a past batch in no train (🧱 Bricks:F-033-T28); the later queue's head also has a Stack button and says "starts 8 Dec 01…" cut, where the mock says "starts tomorrow 01:00" and has no Stack; Queue A's head reads "Queue A claude" with a framed Stack where the mock's Stack is a small chip; the band note is cut with an ellipsis at 240 px; the stacked cards and the Landing as the mock wait on 🧱 Bricks 0.34.0 (F-181-T41, F-181-T42).

## Built against the mock (2026-12-14)

𖣂 NERV:F-181-T40, Queue A batch 58, on 🧱 Bricks 0.33.0, the same fixture and window sizes (1440 × 1036, 390 × 844), Queue A folded and Queue B stacked.

![The River as built, 1440 px, 2026-12-14](river-v2/built-2026-12-14-1440.png)

![The River as built, 390 px, 2026-12-14](river-v2/built-2026-12-14-390.png)

Changed: each stacked card's second line says its kind, state, hours and expected finish ("code · to do · 1 h · ~Tue 8 Dec 11:00"; an owner step with no kind "owner check"), and its edge takes its area's colour (F-181-T40). Differences left, mock → built:

| Zone | What is left | Step |
|---|---|---|
| Stacked running batch | The mock folds the done steps into "✓ 6 done ▸" first and shows only the next four cards; built lists every open step, so B·1's ten cards fill the window | F-181-T41 after 🧱 Bricks:F-033-T26 |
| Next waiting batch, day lines | Built draws each later batch at its time, the day line ("Tue 8 Dec") on the rail and "waits on A·1", but under B·1's cards, below the fold; the mock's waiting B·8 is one line "8 steps ▸ · 16 h" | F-181-T41 after 🧱 Bricks:F-033-T26 |
| Not in a batch yet | Flow or List, ETA rows and milestones are built (zone 8, 2026-12-13) but start below the fold for the same reason | F-181-T41 |
| Cards | The mock's card is two lines (ID and title, then kind and state left, hours and ETA right); built is three lines (ID, title, one meta line) | 🧱 Bricks:F-033-T26 |
| Card times | The finish comes from the Workshop forecast, which ignores NERV's batches: B·1's running step reads ~Tue 8 Dec 17:00 at Mon 11:00 | F-181-T43 |
| Landing | The mock's compact box with "1 of 3 merged" at the zone head's right; built: a badge, a meter line, the chips on a third line; "about 22:40" has no source | F-181-T42 after 🧱 Bricks:F-033-T27 |
| Calendar | The mock's week starts today (Thu → Wed) and today is picked with its slots under "clicked day"; built starts today (Mon in this fixture) but picks no day ("Pick a day") | F-181-T38 |
| Run, Planned, Unplanned | The mock's separate panels | F-181-T38 |
| Day cells | Night and session side by side | 🧱 Bricks:F-033-T25 |
| Queue heads | ⋯ menu | F-181-T39 |
| Milestones | Which are key points | F-181-T36 (owner) |
| 390 px | As on 2026-12-13: the page header takes about 200 px above the panel | — |

## Built against the mock (2026-12-21)

The F-181 closing sweep ([#2343](https://github.com/voidbrain/nerv/pull/2343)): main 1b3c46a02 on 🧱 Bricks 0.39.0, the mock suite's fixture (`test/fixtures/river-mock.mjs`, invented data, clock pinned to Monday 7 Dec 11:00), dark theme, built on the left, the approved mock on the right.

![1440 px, English](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440.png)

![1440 px, Italian](river-v2/side-by-side-2026-12-21-sweep-it-dark-1440.png)

![1440 px, scrolled to Not in a batch yet and Unplanned](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440-pool.png)

![1440 px, a past train opened](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440-past.png)

![1440 px, a batch panel with the Run line on top](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440-panel.png)

![1440 px, What if: +1 agent now](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440-whatif.png)

![1440 px, a queue head's menu](river-v2/side-by-side-2026-12-21-sweep-en-dark-1440-menu.png)

![390 px](river-v2/side-by-side-2026-12-21-sweep-en-dark-390.png)

![390 px, Plan full screen](river-v2/side-by-side-2026-12-21-sweep-en-dark-390-plan.png)

![Landing PR chips, 2×](river-v2/built-2026-12-21-landing-chips.png)

Now matching: the head row (with the owner's B-381 view tabs), the past by train, Landing chips (state icon, project, plain link, " · state"), queue heads with ⋯, the stacked band's done fold and four cards, card times from NERV's batches, the pool's flow, Run, the calendar (night and session side by side, today picked), quiet cards. Differences left, mock → built:

| Zone | What is left | Step |
|---|---|---|
| First screen | Q-02's next waiting band, the rail's day line and the pool's head are below the fold at 1440 × 1036; at 390 × 667 the app and Workshop heads fill the first screen | F-181-T56 |
| Band and card heads | The running band's head is cut ("3/10 done · 7…"); cards are three lines, the mock's two | F-181-T45 |
| Calendar (Italian) | "Week" and "Month" stay English | F-181-T13 after 🧱 Bricks:F-029-T15 |
| Planned, picked day | Built 2026-12-27: slot chips have the area's colour and the project's icon; a night says its runner and model, a session "1 check done". Left: a session whose checks are all done is no longer drawn, because the forecast lists open steps only | F-181-T38 |
| What if | Kept bands drawn at the same time read "starts 6 h earlier" and more; queue heads shift by one runner | B-520 |
| Run, Planned, Unplanned titles | 14 px through an interim rule; since 2026-12-27 through Bricks' `--bx-card-title-size` | F-181-T54 |
| Stacked fold (Italian) | "✓ 3 fatto" | B-522 |
| Waiting PR chip | A clock where the mock draws ⏳ | F-181-T58 (owner) |

## Built against the mock (2026-12-23)

Main 5d698efaa and F-181-T45's change, on the 🧱 Bricks next build NERV pins; the mock suite's fixture, dark theme, built on the left, the approved mock on the right. The landing area, the compact bands and the right column have later approved drawings: [matrix-1440.png](river-v2/matrix-1440.png), [compact-1440.png](river-v2/compact-1440.png), [river-phone.png](river-v2/river-phone.png).

![1440 px, English, every card open](river-v2/side-by-side-2026-12-23-t45-en-dark-1440.png)

Done since 2026-12-21: cards of two lines, band heads whole, the owner's face on an owner step's card. In the compact view the River opens in, each queue's next waiting band and the rail's day line are in the first screen at 1440 × 1036; with every card open, as in this picture, Q-02's next band is cut at the fold. Differences left, mock → built:

| Zone | What is left | Step |
|---|---|---|
| First screen | The pool's head is below the fold at 1440 × 1036 when a queue has several waiting batches; at 390 × 667 the first band starts 16 px under the fold | F-181-T56, after the owner's decision (F-181-T61) |
| Cards | A card's hours are not on its second line, as the later matrix-1440.png, which keeps only the finish; an opened waiting band has "10 steps · 10 h" on a second line | F-181-T58 (owner) |
| Stacked fold (Italian) | "✓ 3 fatto" | B-522 |
| Waiting PR chip | A clock where the mock draws ⏳ | F-181-T58 (owner) |

### Built: one dock of panels (F-261, 2026-12-29)

The mock suite's fixture with two repositories, dark theme: built on the left, the approved drawing on the right.

![1440 px, English, as the River opens](river-v2/side-by-side-2026-12-30-dock-en-dark-1440.png)

![1440 px, English, a batch and one of its steps open](river-v2/side-by-side-2026-12-30-dock-open-en-dark-1440.png)

![1440 px, Italian, a batch and one of its steps open](river-v2/side-by-side-2026-12-30-dock-open-it-dark-1440.png)

![1440 px: a landing, a slot and a batch open in the column, English and Italian](river-v2/built-2026-12-30-dock-panels-1440.png)

![390 px: the plan, a batch and a step, English and Italian](river-v2/built-2026-12-30-dock-390.png)

Differences left, drawing → built:

- The step's panel holds the whole step details, not the drawing's five lines; the batch's lists its steps, not Done, Now, Next and Lands via.
- The calendar's Week | Month, Nights and Me stay a row inside its panel; Bricks' calendar has no such control for the dock's bar (🧱 Bricks:F-107-T02).

2026-12-30: a batch's, a landing's and a slot's panel has one title, one frame and one Close, the dock's (🧱 Bricks:F-107-T01); the step's says its ID in the bar alone, with Copy ID in its head. Before, with a title, a frame and a Close of their own inside the dock's: [the River](river-v2/side-by-side-2026-12-29-dock-en-dark-1440.png), a batch and its step in [English](river-v2/side-by-side-2026-12-29-dock-open-en-dark-1440.png) and [Italian](river-v2/side-by-side-2026-12-29-dock-open-it-dark-1440.png), and [the phone](river-v2/built-2026-12-29-dock-390.png), which did not change.

<a id="first-screen-decision"></a>

### Decision: the first screen (F-181-T61)

**Answered** 2026-12-30 in chat, "groups 1 and 2 ok": 1, accepted as it is. F-181-T56 is closed.

Measured on 2026-12-23 with the test data, the River compact as it opens:

- 1440 × 1036: the head of **Not in a batch yet** is about 320 px below the first screen, because Q-01 has three waiting batches. The app's and the Workshop's heads take about 180 px above the River.
- 390 × 667 (a small phone): the first batch starts 16 px below the first screen. The heads take about 340 px.

1. **Accept it (recommended).** The number of waiting batches decides where the pool starts, as in compact-1440.png, and smaller heads alone would not bring it up. Answer `first screen ok`.
2. **Smaller heads** for the app and the Workshop (your choice of 2026-12-14, B-381). It brings the first batch into a small phone's first screen, not the pool at 1440 px. Answer `smaller heads`.

## Pull requests that did not land (F-191-T30)

The owner said ok to the picture on 2027-01-01. A pull request NERV does not try to land again on the same commit stays on its repository's lander card until it is merged, closed or changed, also with no lander running: "not landed" and who has it (the keeper, its author, or the owner once the keeper asks them). The heading counts what needs work. Its words open its step, its number GitHub. As built, with invented data: [1440 px](river-v2/built-2027-01-01-not-landed-1440.png), [390 px](river-v2/built-2027-01-01-not-landed-390.png).
