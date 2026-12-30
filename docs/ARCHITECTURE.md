# Architecture

Current system boundaries and terminology are kept separately from historical targets.

| Read | Purpose |
|---|---|
| [Corrected target schema](architecture/target-schema.md) | Overall flow with implemented/partial/planned labels |
| [Runtime and trust boundaries](architecture/runtime.md) | Implemented behavior, independent roles/models/workers, security limits and explicitly planned work |
| [NERV vocabulary](architecture/vocabulary.md) | Current lore-to-code meanings; a name does not establish implementation |
| [Duties](../src/keeper-duties.ts) and [roles](../src/keeper-roles.ts), with those of the code in `src/coding-roles.ts` | Who does what, as data: each role with when it acts, what enforces it, what carries it out and how that is seen, or the open step that will ([why](design/F-256-who-does-what.md)). Read by the project keepers (`src/keeper.ts`, `src/keeper-readers.ts`, `src/keeper-watch.ts`), by `src/role-times.ts` for the last run of each and what proves it, by `src/role-stalls.ts` for telling the owner, by the Workshop's Summary (`web/src/roles-map.ts`) and by the check `src/duty-problems.ts` (`test/keeper-duties.test.ts`). Who may start beside whom, and the five places that coding jobs and reviews share: `src/at-work.ts` and `src/places.ts` (`test/roles-together.test.ts`) |
| [Findings and repairs](../src/keeper-repair.ts) | What comes of each finding of the project keepers, after their look (`src/keeper-round.ts`): who takes each kind (`src/keeper-routes.ts`), its one outcome with a proof that code looks at again (`src/keeper-repair.ts`), what NERV reads for a repair and hands over as data (`src/keeper-evidence.ts`, `src/keeper-ticket.ts`), an answer and its second reader (`src/keeper-answer.ts`), the daily message (`src/keeper-day.ts`) and the names of no project (`src/solution-look.ts`). A repair is a step of the queues, K-001-T01, that no backlog holds: `src/keeper-tasks.ts`, which also starts the watches, gives it to them before the live index's steps |
| [Planner](../src/planner.ts) | Which step comes next and why, by plain code, once an hour (`src/planner-round.ts`); shown above the Order tab's list (`web/src/planner-panel.ts`). It never changes the owner's order |
| [Researcher](../src/researcher.ts) | Looks outside for each project, off until `watch.research` in `config.json` is on: when (`src/researcher.ts`), one round (`src/research-round.ts`), the only words that may be sent (`src/research-topics.ts`), what it needs from NERV (`src/research-runner.ts`) and whether it works (`src/research-state.ts`, read by the Roles section). The keepers' check for a yes of the owner with no step behind it is `src/unbuilt-approvals.ts`, on the projects' plans that `src/plan-reader.ts` reads |
| [Estimator](../src/estimator.ts) | New hours for the open steps from what closed ones really took, by plain code, on Monday (`tools/estimate-weekly.mjs`); a pull request where nothing is in doubt (`src/hours-doubts.ts`), never the first hours of a project |
| [Decisions](decisions/README.md) | Retained design rationale, rejected alternatives and reconsideration conditions |
| [Areas](areas.json) | Area scope and acceptance |
| [Backlog](https://github.com/voidbrain/nerv/blob/backlog-views/docs/BACKLOG.md) | Current outcome status, next actions and evidence |
| [Review register](reviews/README.md) | Actual assessments, last execution and next conditions |

The [original target and mixed design inputs](archive/design-inputs/README.md) remain historical sources. Superseded UI prototypes and artwork remain in the [retired-reference holding area](archive/design-inputs/retired-prototypes/README.md). The [documentation map](README.md) explains source ownership and folder placement.

[Execution boundaries and project separation](reviews/2026-11-09-execution-boundaries.md) records the retained ownership and planned deterministic enforcement under F-049, protected grading/promotion under F-006 and threat evidence under F-065.
