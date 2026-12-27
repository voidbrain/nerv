# River live checks: F-181-T59 (and F-181-T58)

Recorded by the F-181 closing sweep on 2026-12-21 ([#2343](https://github.com/voidbrain/nerv/pull/2343)). These are the River checks only the live service shows; every other River acceptance line has its evidence in its step (tests in CI, side-by-side pictures in [river-v2.md](../design/river-v2.md#built-against-the-mock-2026-12-21)). An agent allowed to open the live page may run Part A instead of the owner.

**2026-12-22:** an agent ran steps 1 to 5 of Part A read-only at main c71adde12. Steps 1 to 3 pass. Still open: the jobs meter in step 4 (F-181-T60, an agent) and **the long press in step 5, which is all F-181-T59 now asks of you**. Answer `River long press ok`, or say what happened instead.

<a id="part-a"></a>

## Part A — the live River on the Mac and the phone (F-181-T59)

Before you start: the service must run main 1b3c46a02 or later (the 04:00 update brings it), so B-511-T01's PR write-back is live.

1. On the Mac, open <http://127.0.0.1:4317/workshop> and press **Batch river**.
   Expected: the River shows; the version in the header is one built after 2026-12-21.
2. (F-181-T31) Scroll up past **now** to the landed trains (no button opens them; **▲ Past · N landed** is at their very top) and click a landed train row (`Train #… · landed …`).
   Expected: it opens to its PRs and the queue batches that train carried (`Q-01·N` under it). Only a batch whose PR is in no train sits under **Not in a train**. Fail: every past batch under Not in a train, as before B-511.
3. (F-181-T53) Look at the running and waiting bands under the now line (every band is stacked by default).
   Expected: under each band's head a note line, such as `<step> now · <next step> ~HH:MM` or `waiting for review · …`. Take a screenshot for the answer.
4. (F-181-T50) Look at the **Landing** zone while a train runs.
   Expected: the train's head shows a segmented meter of its CI jobs and `N/M done · running: <job>` (or `· failed: <job>`).
5. (F-181-T19, F-181-T15) On the phone, open the same Workshop page and press **Batch river**.
   Expected: the side sections are folded, the River starts on the first screen, nothing scrolls sideways. A long press on a step chip under **Not in a batch yet** opens **Assign to…** (iPhone Safari may not send it: then say so).

Answer in chat, for example:

```text
River live ok
```

or the number of the step that failed, with a screenshot.

<a id="part-b"></a>

## Part B — final acceptance against the mock (F-181-T58, after the open River steps)

1. Open [river-v2.md, "Built against the mock"](../design/river-v2.md) (the newest such section) and look at each side-by-side picture, built left and mock right.
   Expected: each zone matches, or its table row names the step that changes it.
2. On the Mac open <http://127.0.0.1:4317/workshop>, press **Batch river** and compare it with [mock2-1440.png](../design/river-v2/mock2-1440.png) zone by zone: head row, past by train, Landing, queue heads, running and waiting bands, time rail, Not in a batch yet, Run, calendar, Planned, Unplanned. Then on the phone beside [mock2-390.png](../design/river-v2/mock2-390.png), and press **Plan**.
3. Answer four questions at the same time: (a) the app header and the Workshop's icon row take about 115 px the mock has not (B-381, your choice of 2026-12-14): keep? (b) with done cards always folded on a stacked band, the River's Show done switch changes nothing there (F-181-T41): keep it or hide it on the River? (c) the waiting PR chip shows a clock where the mock draws ⏳ (F-181-T46): fine? (d) the head of **Not in a batch yet** is below the first screen at 1440 × 1036 when a queue has several waiting batches, and on a small phone (390 × 667) the first batch starts just under it (F-181-T56): accept (recommended), or make the app's and the Workshop's heads smaller?

Answer in chat:

```text
River accepted
```

or the zones that differ; each becomes a step.

<a id="part-c"></a>

## Part C — the landers, trains and return lines (F-238-T06)

1. On the Mac open <http://127.0.0.1:4317/workshop> and press **Batch river**. It opens compact: compare the landers and trains with [compact-1440.png](../design/river-v2/compact-1440.png). Press **Stack all** and compare with [matrix-1440.png](../design/river-v2/matrix-1440.png).
   Expected: a lander per project, its trains above it, the arrows up from the queues.
2. Look at a PR sent back or a failed train, when there is one, beside [return-lines-1440.png](../design/river-v2/return-lines-1440.png). Rest the pointer on its line.
   Expected: a red dashed line to the batch that fixes it, or the words `not in a queue` or `being fixed outside the queues` on its card; the line says why, a failed train with the test that failed.
3. Click a train's name.
   Expected: its panel lists the CI jobs with their state in words, a failed one opens its run.
4. On the phone compare with [river-phone.png](../design/river-v2/river-phone.png).
   Expected: one project at a time, its trains and lander, then the now line and the queue tabs.

Answer in chat:

```text
landing accepted
```

or the zones that differ; each becomes a step.
