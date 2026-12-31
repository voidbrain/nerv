# F-276: plan agents on a timeline

The picture to try: [plan.html](plan.html), one page that opens by itself in a browser. Not built; all of it is invented. It stands on [lanes.html](lanes.html), the drawing of the hours already worked (F-276-T03).

**The question for the owner:** may one Save approve everything that is drawn, also what starts later? The page asks it and shows what each answer changes. The answer goes in F-276-T05, and F-185-T46 waits for it.

## What to try

1. Press the first sentence under "Say it": three Claude and two API agents are drawn, not saved.
2. See under "What is left" when the subscription runs out, and the hatched waits on the blocks.
3. Press "Set the price limit": without one, Save does not work.
4. Drag a block, or its ends. By keyboard: arrows, Shift and arrows, Enter, Delete. On the phone: Change, then the buttons.
5. Press a bar of the Reviewer: its conclusion and proof.

## What the picture decides, if approved

| Point | In the picture |
|---|---|
| A lane | One agent and its account; it is a queue, seen over time |
| No task given | It takes the next free step in the closing order that it can do, by the code the queues use today |
| Nothing it can do | The lane says why, and uses none of its limit |
| After a block | Pause keeps the place, Stop leaves the lane empty, Close removes it once its work landed |
| Limit reached | Waits until the renewal, by the 90% rule of F-268-T07. An account that tells nothing is "Not known" |
| Paid by use | A price limit on each block; the agent stops there |
| Roles | A lane each, nothing to plan; the River names the one at work where it acts |
| Goes away | The length in a queue's ⋯ menu, the Night lane of the calendar |

## 🧱 Bricks

Drawn by hand with NERV's colours. The built page uses `bx-button`, `bx-segmented`, `bx-input`, `bx-select`, `bx-form-field`, `bx-badge`, `bx-disclosure` and `bx-draft-bar`. Two parts are missing there and come first:

- **Lanes on an axis of hours**: several blocks on one line, past and planned, with waits, a line for now, and moving and stretching by mouse, touch and keyboard. `bx-gantt` counts in days, with one bar a row.
- **A limit under the same axis**: what is left over time, its renewals and where it runs out.

## Check

`node docs/design/F-276/check.mjs` opens the page in Chrome at 1440 and 390 px in every look, tries it by mouse, touch and keyboard, runs axe and writes `plan-1440.png` and `plan-390.png`. It has not run yet: the job that made the page had no browser.
