# Batch river v2 (F-181-T12)

Status: **proposal**. The owner picks which build steps to run (𖣂 NERV:F-181-T13 to F-181-T19, below). Owner request: 2026-12-10 in chat, with a paper sketch (kept out of Git; F-181-T12 describes it). Owner 2026-12-11: start from today's page.

v2 **replaces** the river (owner decision 2026-12-10: one version of each thing). In the owner's words: "basically it is dropping nite zones for a dedicated panel, the rest should be the same". Layout A ([batch-river.md](batch-river.md)) stays: past on top, now in the middle, the future below.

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
