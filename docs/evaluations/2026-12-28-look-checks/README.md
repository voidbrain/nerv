# Look checks, second batch: five implemented steps, 2026-12-28

F-247-T03, by the brief in [look checks](../../agents/look-checks.md): the rest of the agent steps in [the sorted list](../2026-12-27-implemented-steps.md), after [the first batch](../2026-12-27-look-checks/README.md). Checked on main `2a27c439a`, built, in a headless Chrome with a profile of its own and invented data, by an agent that built none of them.

**Four closed, none reopened, none for the owner; the fifth, F-174-T82, another reader had closed on 2026-12-27.**

| Step | Outcome | What was compared, and seen |
|---|---|---|
| F-174-T92 | closed | Beside its pictures in docs/design/F-174-T92, three compared (folders in English, no database and 390 px in Italian): the same but for a longer guard line and Compare beside the + on the phone, both of later steps. A new Git, Files and Database window opens on the folder of the last active window; the list has the folders of other windows, then the recent ones, the others and the merged ones, and the main checkout is named ([picture](F-174-T92-folders-en.png), [390 px](F-174-T92-folders-390-it.png)); a folder without a database offers the other folder's and Open a database ([picture](F-174-T92-no-database-it.png)). The group for working jobs was not on the page: test/folder-order.test.ts has it |
| F-174-T15 | closed | A file of a worktree edited and saved ([picture](F-174-T15-editing-en.png)); a question before editing where a job works ([picture](F-174-T15-job-asks-en.png)), before saving over a file changed on disk ([picture](F-174-T15-changed-on-disk-it.png)) and before unsaved text is dropped ([picture](F-174-T15-not-saved-en.png)); a main checkout says it is shown, not edited ([picture](F-174-T15-main-checkout-en.png)). A project not registered in NERV is F-174-T47's |
| F-174-T85 | closed | A file dragged with Chrome's own mouse onto a terminal pastes its path, from this Mac and from another computer ([its tree](F-174-T85-other-computer-en.png)), checked by the two browser tests; the row's menu offers the same ([picture](F-174-T85-menu-en.png)), also at 390 px |
| F-174-T89 | closed | No browser test opens this line, so one was written for the look and not kept: in a job's folder the terminal starts with the step, the agent, the PR and how to start Claude ([finished](F-174-T89-finished-en.png), [still working, Italian](F-174-T89-working-it.png)); in another worktree it starts with the shell's prompt alone. The jobs were invented: that the real history answers was read in src/cli.ts, not seen |

"started undefined" and "NaN h" on the job card of the F-174-T15 pictures come from the test's invented job, which has no start time.
