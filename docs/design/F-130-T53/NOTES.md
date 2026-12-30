# Dashboard picture (nerv F-130-T53): stopped on 2026-12-30, goes on later

Stopped because the owner wants the clean-up finished before new work.

**What is here.** `index.html`: a first full draft on invented data, never opened in a browser yet, so expect faults. `check.mjs`: takes the pictures and tries every control at 1280, 820 and 390 px.

**Drawn.** Verdict, four figures, system map, strips with switches, usage limits with countdown, jobs slider, three judges, cover over "stop every job", CRT off/on, the choice calm / drifting / one computer lost, and a table of Bricks parts.

**Missing.**
1. Run `check.mjs` through NERV's `tools/heavy.mjs` with `CHROME_BIN` set to the headless shell. It has not run: it was still waiting in the queue.
2. Look at the pictures, repair, and keep the PNGs for a computer and a 390 px phone. There are none yet.
3. Measure the text contrast with the CRT on. NERV's CRT has brightness dips and moving noise; both are left out here so that nothing flickers, and its lines run under the text.

**New Bricks parts, first guess in hours (agent work, not measured).** `bx-band-strip` 4, `bx-countdown` 3, `bx-vote-panel` 4, `bx-guarded-button` 3 (`bx-swipe-confirm` exists and is close). Additions: `bx-topology-map` broken line, hollow nodes and groups 5; `bx-usage-meter` forecast 2; `bx-alert` stripes 1. Ready as they are: `bx-range`, `bx-toggle`, `bx-stat`, `bx-badge`, `bx-card`.

**Screenshots.** All 19 were looked at. File numbers and the numbers in `what-the-screenshots-show.md` differ for some (the pictures stay on the owner's Mac, in NERV's own folder): `35.png` is the emergency tiles, `34.png` the countdown, `38.png` the system map, `37.png` the offset strips, `39.png` to `41.png` the terrain maps.

**One question for the owner, for later.** The stop button: a cover to lift, or the swipe that Bricks already has?
