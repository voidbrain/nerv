# Standing decisions of the owner

What the owner decided once and for all work, not for one step. Each line names what enforces it: a file that refuses the opposite, or the open step that will. `test/standing-decisions.test.ts` refuses a line with neither, a file that is gone and a step that is closed without a file in its place.

This page tells what was decided. It gives no permission by itself: an agent does what its own task allows, and a limit in AGENTS.md always holds.

| Decided | What | Reaches | Enforced by |
|---|---|---|---|
| 2026-12-30 | **NERV first.** A decision, rule, document or plan about NERV or the whole solution is written here first, before anywhere else. A change of the plan (a step added, changed or moved) goes into the live index before the work. Analyses, findings, plans, roles, tables and the logic of the flow go into NERV: its database, its folder or its Git. Later agents work from there. What concerns a single project goes in that project. An assistant's own notes hold at most a link | All projects | F-256-T23, F-256-T46 |
| 2026-12-30 | **Enforced by default.** A new rule, role, duty, check or setting starts enforced. An exception has a written reason and the step that will enforce it, or who judges when no machine can | All projects | `tools/check-rules.mjs`, F-256-T15 |
| 2026-12-29 | **A repair closes the door.** It is done only when something automatic refuses the same mistake everywhere, not only where it was seen. It is finished before other work starts | All projects | `tools/check-rules.mjs`, F-192-T04 |
| 2026-12-29 | **Every rule has an answer**: a check, a person who judges, or it goes. An outdated rule is changed or removed without a question; in doubt the owner is asked | All projects | `tools/check-rules.mjs` |
| 2026-12-29 | **Green means all of it.** What is open, not counted or not read is never shown or reported as done | NERV | `test/rules-map.test.ts` |
| 2026-12-29 | **Every role is carried out by something, and a check sees it.** Each says how far it reaches, when it acts and what enforces it | All projects | `test/keeper-duties.test.ts`, `test/role-times.test.ts`; the roles still open in part: F-256-T20, F-258-T10 |
| 2026-12-29 | **Bricks first.** An interface is made of Bricks' parts; what is missing is added there. Parts built by hand only become fewer | All projects with an interface | `tools/check-conventions.mjs` |
| 2026-12-29 | **One heavy run at a time** on a machine: tests, builds and browser runs wait in one line | Each machine | `tools/heavy.mjs`, `tools/guard.mjs` |
| 2026-12-25 | **What is green and reviewed is merged without asking**, through the lander, and reported afterwards. Not covered: the work of other people and bots, history rewrites, settings of a repository | All projects | `tools/merge-when-green.mjs`, F-192-T06 |
| 2026-12-30 | **Harness changes are merged without asking too** ("yes."), once a second model approved the newest commit, or the same change before only main was merged in, and all checks pass. Each is read as a sensitive change, by a strong model that did not build it, also when it changes only records or documents: they are the rules of every project. A new version still reaches the projects only through a rollout | The harness | `src/review-gate.ts`, `src/review-reads.ts`, `test/review-gate.test.ts`, `test/landing-duty.test.ts` |
| 2026-12-30 | **The pull requests that close finished steps are merged** once green, when they touch only the backlog; those of the harness only once approved | All projects | `test/landing-duty.test.ts`, F-192-T06 |
| 2026-12-25 | **NERV and our own apps are updated without asking**, at a quiet moment. An update that would end a terminal, an agent or a job waits and says so | Each machine | `test/updater-role.test.ts`, `test/drain-lander-reviews.test.ts`, F-256-T18 |
| 2026-12-26 | **One question, once.** Work goes on meanwhile. A finding is looked up first and comes to the owner only for money, taste or risk | All projects | What the project keepers find: `test/keeper-repair.test.ts`, `test/keeper-holds.test.ts`. Not yet: his answer in the message closes the finding (F-256-T27); a question an agent asks during a job (F-173-T02) |
| 2026-12-27 | **Nobody writes in the owner's name.** A message an agent sends is signed as the agent's | NERV | F-256-T23 |
