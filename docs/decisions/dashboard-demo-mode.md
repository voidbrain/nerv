# The old dashboard's demo: port or drop (`F-130-T27`)

Status: open owner question (`2026-12-09`). Scope: `F-130` (the work is `F-130-T28`).

## The question

The old dashboard (`web/public/dashboard/`) has a demo with invented data. Its buttons are Simulate model outage, which shows the DUMMY PLUG banner, and Reset demo. The live dashboard hides both buttons and never shows the demo. When the old page goes, the demo either:

- **(a) moves to the workspace** as its own fixture-driven mode. It would never be mixed with live data, and it would have a browser test. About 3 h agent.
- **(b) is dropped** with the old dashboard files, leaving no dead code.

Live model routes already show in Health on `/full` (`F-130-T02`), so the banner is needed only by the demo.

## Answer

Not answered yet.
