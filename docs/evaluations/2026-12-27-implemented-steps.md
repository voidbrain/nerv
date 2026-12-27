# The implemented steps, sorted by the check each still needs, 2026-12-27

## Question

F-247-T01: which implemented steps can an agent close with a screenshot, and which wait for a device, the owner, the live service or more work?

## Setup

Read from the step files on main `7cec0b2bf`: 98 steps have the status `implemented` (the sweep of 2026-12-19 counted about 113). Each was sorted by its acceptance and its latest dated line. No view was opened and no step was closed or reopened here.

A step stands in one list, by the first of these that fits:

1. **Work left**: its own text names something not built, not met or not proven by a test or CI run, or it has nothing to look at (F-203-T03). A look cannot close it.
2. **Device**: it needs a phone, a printer, a panel, a microphone or the Mac's own screen.
3. **Owner**: its acceptance names the owner's look or word, or a question to the owner is open.
4. **Live service**: it needs the installed base, a real job, a real model or a real session.
5. **Agent screenshot**: what is left shows in a browser with invented or copied data, and the acceptance says what must be seen.

When only a later sweep's line, not the acceptance, says that the owner looks, the step is in the agent list, marked *sweep*. The picture is compared with the acceptance; a matter of taste that remains goes to the owner with the picture.

## Results

| List | Steps |
|---|---|
| Agent screenshot | 15 |
| Device | 11 |
| Owner | 30 |
| Live service | 25 |
| Work left | 17 |
| All | 98 |

### Agent screenshot

In the order proposed for F-247-T03: the first ten are its first batch.

| Step | What the picture must show | Compare with |
|---|---|---|
| F-164-T83 | Your turn: 3 cards per row at 1440 px with the side column, 4 without, 1 at 390 px (*sweep*) | acceptance; test/workshop-turn-cards.browser.mjs |
| F-164-T84 | Treemap: top boxes filled with the project's colour, inside each box its area's colour (*sweep*) | acceptance; test/workshop-treemap-fill.browser.mjs |
| F-178-T04 | The page stands beside the open side sheet, never under it, also after a resize (*sweep*) | acceptance ("1797 room") |
| F-178-T12 | 🧑‍🔧 and 🤔 on a folded queue's icons and on pool steps | acceptance; test/workshop-river-owner-kind.browser.mjs |
| B-343-T01 | Dependency lines on, a large plan: no line over a card, its text, a queue head or the side column | acceptance; the owner's case was never reproduced, so use copied data |
| B-604-T01 | The Save line: each queue it approves, its number of jobs, the money of a paid one (*sweep*) | acceptance; test/queue-needs-save.browser.mjs |
| B-629-T01 | Backlog view: the picked project is still there after a reload | acceptance; before and after |
| B-588-T01 | The busy, base-off and update lines in the chosen theme, and Home (*sweep*) | acceptance; test/page-theme.browser.mjs |
| F-130-T20 | Order tab and Arrange lists, Simple and Eva, look as before | the build before the swap; a visible change goes to the owner |
| F-174-T87 | The This Mac badge on the active window, light and dark | acceptance (4.5 to 1); test/open-database.browser.mjs |
| F-174-T92 | A new window's folder, the folder list's order and search, no database in the folder | docs/design/F-174-T92 |
| F-174-T82 | Allow writes off and on, the card of a statement | docs/design/F-174-T82; SQLite only, the rest is F-174-T80 |
| F-174-T15 | Edit, save, the conflict and the unsaved question | acceptance; test/file-editor.browser.mjs |
| F-174-T85 | A file dragged onto a terminal pastes its path; the menu at 390 px | acceptance; test/files-window.browser.mjs |
| F-174-T89 | The first line of a terminal opened from a job | acceptance; an invented job |

### Device

| Step | Needs |
|---|---|
| B-366-T01 | The Mac's screen during a browser test run: no keychain dialog |
| B-517-T01 | The printer: Smoke's two parts printed again |
| B-535-T01 | The live River on the computer and an iPhone |
| B-599-T01 | A double tap on a phone |
| B-605-T01 | Cooking by voice |
| F-011-T17 | A real desk panel whose program sends `order` |
| F-083-T08 | Cooking by voice |
| F-087-T05 | A real print of a turned part |
| F-087-T11 | The printer's screen during a print |
| F-191-T10 | A swipe on a phone |
| F-230-T01 | A push on the iPhone |

### Owner

| Step | The owner |
|---|---|
| B-293-T01 | accepts amber for an unknown prerequisite, or Bricks draws it red |
| B-346-T01 | says whether the River opens fast enough and the budget stays |
| B-361-T01 | answers F-181-T61 (the phone's first screen) |
| B-405-T01 | looks at docs/design/B-405 |
| F-109-T03 | confirms the pilot card on the live dashboard |
| F-109-T04 | confirms the silhouette on the live dashboard |
| F-110-T03 | confirms one settings change on the live dashboard |
| F-120-T12 | approves a model campaign |
| F-130-T12 | looks at docs/design/F-130 and the header on the phone |
| F-130-T23 | accepts the draft bar's visible change |
| F-130-T25 | accepts the model list's visible change |
| F-151-T06 | approves a Gauntlet campaign |
| F-155-T10 | says whether the chosen model's record is enough |
| F-174-T09 | answers the design's four questions |
| F-174-T10 | decides on unkernel |
| F-174-T16 | says whether the Git window may pull main |
| F-174-T31 | gives the approved picture, which is not in the repository |
| F-174-T36 | looks at docs/design/F-174-T36 |
| F-174-T66 | says whether a terminal in any shown folder is enough |
| F-174-T75 | looks at docs/design/F-174-T75 |
| F-185-T10 | confirms the + Queue form's defaults |
| F-192-T01 | confirms question 2 of the design |
| F-231-T01 | turns on the guard adapter or drops it |
| F-238-T11 | looks at the River's lines at 1440 px with a large plan |
| F-259-T03 | confirms that a new model raises only a notice |
| F-268-T02 | through the coordinator: says that the measured numbers are enough |
| F-268-T08 | looks at the 90% line |
| F-270-T01 | chooses between A, B and C |
| F-110-T05 | changes a common setting and sees it on a second base |
| F-174-T12 | checks a real Claude conversation in a terminal |

### Live service

| Step | Needs |
|---|---|
| B-418-T01 | A real EVA-01 run, after the owner's setup in B-099-T03 |
| B-443-T01 | A print asked in chat with the tainted memory recalled |
| B-452-T03 | A git fetch while a queue job runs |
| B-467-T06 | A queue job's own PR, its title and text and the step's record |
| B-481-T02 | A print asked in chat: both feet |
| B-497-T08 | A print asked in chat: fin and antennas |
| B-501-T03 | A dry run on the checkout, once it takes the newer release |
| B-515-T01 | A picture of the live header beside its tooltip |
| B-516-T01 | A queue that skips a step with an open PR or a claim |
| B-608-T01 | A real session resumed after its limit |
| B-608-T02 | A real session stopped once with Ctrl-C |
| B-608-T03 | A real session at its limit |
| B-608-T04 | The service stopped during a resume |
| B-613-T01 | A slice on NERV-02 |
| B-614-T01 | A real job stopped at its limit |
| B-615-T01 | A print asked in the owner's words |
| B-623-T01 | A new job's page after the update |
| F-087-T26 | A slice on the printing base |
| F-120-T17 | A night run on the local model |
| F-121-T09 | A real print from chat with one approval |
| F-166-T12 | A finding accepted on the live Summary, and its next run |
| F-185-T27 | Misato on the real model |
| F-226-T01 | A live update while a job runs |
| F-239-T02 | Two real jobs in one repository |
| F-260-T01 | A real hold while GitHub is busy |

### Work left

| Step | What is left |
|---|---|
| B-259-T01 | The full npm test on a loaded Mac (B-259-T02) |
| B-369-T02 | Groups G, I and E over 120 s |
| B-369-T04 | Groups over 100 s |
| B-369-T05 | Nine groups over 110 s |
| B-474-T01 | The Git window's and the bootstrap's git calls; Windows |
| B-631-T01 | How a test ends its browser (B-559-T03) |
| F-121-T06 | One plate per part when the parts do not fit |
| F-164-T31 | The Bricks runway component; then the live look |
| F-166-T31 | The line of steps waiting for a check; then an iPhone |
| F-170-T06 | A value typed by the owner; then the live look |
| F-171-T01 | Nights and the forecast in the agenda |
| F-181-T38 | Slot chips' colour and icon, the night's model on slot cards |
| F-185-T41 | A test of the draft wait; then the owner's yes |
| F-203-T03 | No look: a reader closes it from its checks and CI |
| F-216-T15 | Going to the line in the code view (Bricks F-006-T30) |
| F-264-T01 | One full CI run on main |
| F-265-T14 | Children of a build whose first process has ended |

## Reading

- An agent can close at most 15 of the 98 by a look.
- F-247-T03's ten steps are there; the last five make a second, smaller batch.
- A NERV coding job has no browser in its sandbox, so F-247-T02's brief must say where its pictures come from: a CI run's artifacts, or a session outside a job.
- Several owner looks already have their pictures in `docs/design/` (B-405-T01, F-130-T12, F-174-T36, F-174-T75): one sitting can answer them.
- The list is dated: read a step's file again before checking it.

## Sources

`docs/work/tasks/*.json` on main `7cec0b2bf`, 2026-12-27.
