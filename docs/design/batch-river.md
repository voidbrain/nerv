# Batch river: three layouts (F-181-T01)

Status: **proposal**, waiting for the owner's choice (F-181-T01, 🧑). Owner requests: 2026-12-06 and 2026-12-07 in chat (quoted in F-181-T01).

The page is a new Steps view beside Graph, Tree, Kanban, Treemap, List and Timeline ([Workshop v2](../decisions/workshop-v2.md), "Page layout"). It shows the work as **batches** (a queue's closed run of about 10 steps, `src/queues.ts`), not as single steps:

- **Past** (top): the last finished batch, with older ones above it as the page scrolls up.
- **Running** (middle): the batches the queues run now.
- **Queued and future** (below): the batches the queues freeze next, then the forecast.

## What every layout shares

- **Zones.** Past, running, queued, future, from top to bottom, with the present as a labelled line ("now 16:40").
- **A batch** is a band. It shows its queue, how many steps are done, its hours left and its status: running, waiting, done, or blocked. The status is always written as a word, never shown by colour alone.
- **The side panel.** A click on a band opens the task panel ([Workshop v2](../decisions/workshop-v2.md) section 6) for the batch:
  - its steps in a table: ID, title, hours, status, PR;
  - the total time and the time left;
  - a link to each step's own panel.
- **Zoomed out (genes).** Each batch shrinks to a strip of about 10 cells, one per step. A cell's colour is the step's area or category (the chosen one; `--area-*` tokens, F-164-T05), and a waiting cell is hatched. So many more batches fit on screen.
- **Lines.**
  - Dependency and follower lines are drawn for the selected batch or step only, so the page stays readable.
  - Within a queue, consecutive batches join with one line.
  - When a batch closes, the lines of the steps it unblocked merge into the next batch that holds them.
- **Incoming work** sits in the future zone, in lanes of its own:
  - **night runs**: planned ones dashed, unplanned ones dotted;
  - **owner sessions**, shown as owner sessions are shown elsewhere (the 09:00 session, F-170-T03).
- **Blockers on the road** are a band across the river, marked three ways so colour is never the only sign:
  - `--danger` colour;
  - a thicker, patterned border;
  - the word "Blocked: F-024-T08 waits for 2026-12-15" or "Blocked: owner decision F-155-T05".
- **Search a step** ("where is F-181-T03?"). The river scrolls to the batch that holds it, or will hold it, and says how much work comes before it: for example "about 14 h of work, 3 batches, about Thursday".
- **What-if queues.** A "Queues: 1 · 2 · 3" switch re-plans the future zone, as Timeline's queue switch does now (`src/forecast.ts`). It doesn't start anything; the real count is F-185-T04.

### Where each part comes from

| Part | Source now | Source when built |
|---|---|---|
| Running and queued batches | `GET /api/queues` (F-164-T12, a preview) | queue state in SQLite (F-185-T01) |
| Past batches | queue files in `~/nerv-nights` and the batch reports | batch reports in SQLite (F-185-T05) |
| Future batches, dates | the forecast (`src/forecast.ts`, F-170-T02) | the same |
| Night runs | night queue files | the forecast's night slots (F-170-T15) |
| Owner sessions | the forecast's sessions (F-170-T03) | the same |
| Blockers, dates | `work_graph` `block` and `notBefore` (🚦 Coordinator F-033-T15) | the same |

## Layout A: vertical river (recommended)

Time runs downward. Each queue is a column, so on a wide screen two or three queues sit side by side.

```
┌ Steps ▸ River ─── Queues: [1] [2] 3 ─── [genes ◐] ─── search [F-181-T03   ] ┐
│ ▲ history (scroll up)                                   │ Batch Q1·7          │
│ ── Past ───────────────────────────────────────────────  │ running · 6/10 done │
│  Q1·6 done 10/10 · 17 h · closed 08:10                   │ 9.5 h left of 21 h  │
│ ── now 16:40 ──────────────────────────────────────────  │ ID         h  state │
│  Queue 1                  │ Queue 2                      │ F-164-T12  3  done  │
│  ┌Q1·7 running 6/10─────┐ │ ┌Q2·3 waiting 2/10──────┐    │ F-185-T01  3  run ● │
│  │ ████████░░░░  9.5 h  │ │ │ ███░░░░░░░  14 h       │    │ F-185-T02  2  wait  │
│  └──────────┬───────────┘ │ └─ waits on Q1·7 ◂──────┘    │ …                   │
│  ┌Q1·8 queued───────────┐ │ ┌Q2·4 queued──────────────┐  │ [open in List ↗]    │
│ ── Future ─────────────────────────────────────────────  │                     │
│  ┊ night 9 Dec 01:00 qwen3.8 (planned, dashed)           │                     │
│  ◆ owner session 9 Dec 09:00 · 3 checks                  │                     │
│ ▓▓ Blocked: coordinator:F-024-T08 waits for 2026-12-15 ▓▓│                     │
└──────────────────────────────────────────────────────────┴─────────────────────┘
```

- **For:** it reads as the owner asked (past above, now in the middle, future below), it scrolls naturally into history, and the panel sits on the right as on every Workshop page.
- **Against:** a third queue makes the columns narrow on a laptop. Zooming out to genes fixes that.
- **Phone:** one queue at a time, chosen with a tab, and the panel opens full screen.

## Layout B: horizontal river

Time runs from left to right, like Timeline. Each queue is a row, and night runs and owner sessions are rows below.

```
┌ Steps ▸ River ─ Queues [1][2] 3 ─ [genes ◐] ─ search ───────────────────────┐
│          past ◂ │ now                                            future ▸    │
│ Queue 1  [Q1·6 ✓]│[Q1·7 ██████░░ running]──[Q1·8 queued]──[Q1·9 …]          │
│ Queue 2  [Q2·2 ✓]│[Q2·3 ██░░ waiting ◂Q1·7]──[Q2·4 queued]                  │
│ Nights           │      ┊ 9 Dec 01:00 ┊        ┊ 10 Dec 01:00 ┊ (dashed)     │
│ Owner            │            ◆ 9 Dec 09:00          ◆ 10 Dec 09:00          │
│                  │                ▓▓ Blocked: F-024-T08 until 15 Dec ▓▓      │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **For:** it is close to Timeline and the bx-gantt it already uses, so it needs the least new code. Dates read on one axis.
- **Against:** history goes to the left, not up, which the owner did not ask for. It repeats much of Timeline: the difference is batches against steps.

## Layout C: a stack of cards

There is no time axis. Each zone is a short list of batch cards, and the river is only the order of the cards.

```
┌ Steps ▸ River ───────────────────────────────────────────────┐
│ Past      ┌Q1·6 ✓ 10 steps · 17 h · 08:10┐  ▲ more            │
│ Running   ┌Q1·7 ● 6/10 · 9.5 h left┐ ┌Q2·3 ⏳ 2/10 · waits Q1·7┐ │
│ Queued    ┌Q1·8 · 10 · 21 h┐ ┌Q2·4 · 10 · 18 h┐               │
│ Future    9 Dec: night (planned) · owner 09:00 · 2 batches    │
│ ▓ Blocked: F-024-T08 until 15 Dec ▓                           │
└───────────────────────────────────────────────────────────────┘
```

- **For:** it is the simplest, and it works the same on a phone.
- **Against:** it has no sense of length or flow, lines between batches are hard to draw, and genes add little to it.

## Recommendation

**Layout A**, the vertical river. It is the only one that keeps the shape the owner described: past on top, now in the middle, future below, with scrolling for history. Timeline already covers the horizontal view. On a phone, A becomes one queue column with tabs.

### Bricks components needed

These start in 🧱 Bricks, and NERV wires the data:

- **New: `bx-batch-band`**. One batch with these parts:
  - queue and number;
  - a progress bar (bx-meter);
  - hours left;
  - a status word;
  - a genes mode that shows one cell per step, hatched when waiting.
- **New: `bx-river`**. The zones, the now line, the queue columns, the future lanes (dashed for planned, dotted for unplanned) and the blocker band. It also draws the dependency lines for the selection, with the line routing of bx-work-graph-layout.
- **Reused:** bx-tabs (queue tabs on a phone), bx-badge (status), bx-step-card (rows in the side panel), bx-alert (the blocker band's text).

## The owner's choice

2026-12-08, in chat: **layout A**, the vertical river (𖣂 NERV F-181-T04). Genes colour by area: the owner did not say, so the default stands; switching to category is cheap. The two components are 🧱 Bricks F-033-T01 (`bx-batch-band`) and F-033-T02 (`bx-river`), bricks#172; 𖣂 NERV F-181-T03 builds the page once they are released.

## After the choice

- The owner chooses in 𖣂 NERV F-181-T04; F-181-T03 builds the chosen layout.
- The two new 🧱 Bricks components need their own Bricks steps, recorded when the owner chooses.
