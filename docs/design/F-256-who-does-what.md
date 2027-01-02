# Who does what

Owner, 2026-12-29: "so next to be built is today findings: all harness rules, on all projects, all checks, trim rules, enforcing, clear division of resp and rules btwn roles, tokens. dry, scripts and skills before, with discovery (kaji melons?) agents, evas, etc."

The order of the work is not here: the live index holds it, as the first area, "Rules, roles and tokens" (owner, the same day: "Shouldnt be the live index?"). This page says why. Who does what is data NERV reads, `src/keeper-duties.ts` and `src/keeper-roles.ts`: the roles and the duties of each (F-256-T12, F-256-T15). NERV draws it in the Workshop, Summary, Roles.

## The ladder: the cheapest thing that does the work

1. **A check or a script.** The same input gives the same answer, and it costs nothing. What most jobs run by hand belongs here.
2. **A skill.** The steps are known but need judgement in between. A skill calls scripts; it does not repeat them.
3. **A local model.** Reading, sorting, a short text, for a kind of work it has passed.
4. **A coding pilot.** A change in code, with the rights of its kind.
5. **The owner.** A decision, money, a real device, a look.

A step higher needs the reason why the one below it cannot do it.

## The roles

Owner, the same day: "considering all the procedures, checks, logic, code, scope, do we have all the scopes roles / pilots needed?" and "approve all, implement all, enforce all".

- **A role is filled only when something carries it out and a check, a schedule, a record or a keeper sees it done.** A role that is only written down is a wish. It stays open, with the step that will fill it, and is never green. When that step closes and still nothing carries the role out, the check refuses it.
- **A role can be open in part.** The project keepers look and give the outcomes, and nobody outside NERV sees yet that NERV itself is down (F-256-T30); each pull request that needs a review gets one, and security and interface have no reader of their own yet (F-256-T20). Calling these filled would hide the half that is missing.
- **The one who does is not the one who judges.** A pilot never reviews its own work, the keeper never confirms its own answer, the estimator never checks its own proposal.
- **The harness holds what all projects share, and a project only its own.** The same rule in two places drifts apart.
- **Scheduler and dispatcher are plain code and decide nothing.** What decides needs somebody who answers for it.
- **Misato brings the owner only what is his**: money, taste, risk. A finding with an outcome is not asked again.
- **The eight roles named that day need no new model**: plain code, a reviewer that exists, or a job with the right to search. Hobo that day is the reason for a reviewer of the look: every check was green and the page was wrong.
- **Each role says how far it reaches, and what it does with what belongs to no project.** Owner, 2026-12-30: an idea before it has a repository is in no project. A role that is one per project does not see it, so somebody else must, or the gap is a step.
- **What stays outside every project is said, with why or with who looks.** Once a day the project keeper holds the owner's repositories and the settings of no project against the list (F-256-T24). A repository is a finding until it is on the list, archived, or left out with a reason; a setting is one until a role that somebody carries out looks at it. The names can be private, so the answer stays in NERV's own `config.json`: `"outsideProjects": { "repositories": { "name": "the reason" }, "settings": { "name as the finding says it": { "who": "owner", "when": "monthly" } } }`. `who` is an ID of `src/keeper-roles.ts`, `when` one of its rhythms. Forks, and what nobody pushed to for 180 days, are not named.
- **Every role is enforced by default.** Owner, 2026-12-30: "btw i would always enforce by default". Work is refused without it where that can be, else a miss becomes a finding with its date. A history that nobody reads enforces nothing. The code works this out from the table; one that nothing enforces needs an open step.
- **Who judges a rule is a role.** A name in the answers of the rules that no role has is refused.

## What went wrong, and who should have caught it

Owner, 2026-12-30: "do we still have holes in the architecture? It's 2 days I ask you if roles cover all and if we need other". The answer given before was measured the wrong way: each role was asked whether it has somebody, a time and a last run. Nobody asked the other way round, whether each thing that goes wrong has a role that sees it. Asked that way, with what went wrong or was done by hand on 29 and 30 December:

| What went wrong, or was done by hand | Role | Today | Step |
|---|---|---|---|
| A queue stands, or stops whole for one step | Dispatcher | **Hole**: it runs on time and says "done" while five queues stand | F-185-T50 |
| A queue names a wrong cause | Dispatcher | **Hole** | F-185-T52 |
| Built steps wait for days to be confirmed and hold others | none | **Hole**: 24 steps held 45 waits | F-240-T05, F-240-T06, F-185-T55 |
| Many small pull requests, each with its own round of checks; four notes fill the limit of drafts | Lander | **Hole** | project-harness:F-173-T45, F-185-T54 |
| An agent shows or saves a document outside NERV | Harness | **Hole**, built and not on yet; what stands outside already is found every night (`src/stray-documents.ts`) and asked of the owner once | project-harness:F-173-T44, F-256-T82 |
| A plan changes outside the live index | Planner | **Hole** | F-256-T46, T83, T84, T85, T47 |
| A step was overtaken by a newer one | Planner | **Hole** | F-256-T45, F-256-T94 |
| A builder's title lands on the owner's list | Planner | **Hole** | F-256-T48 |
| Finished work stays on a side branch | Project keeper | Seen after seven days (`src/side-branches.ts`), each a repair of its own | F-256-T50 |
| A long conversation runs on lost details | none | **Hole** | F-256-T49, F-256-T80, F-256-T81 |
| A risky or a visible change is read by somebody who knows what to look for | Security, interface | **Hole**: a session asks for it by hand | F-256-T20, F-256-T90, F-256-T91 |
| NERV itself is down | none | **Hole** | F-256-T30 |
| A new version of the harness reaches the projects | Updater | **Hole**: seen by the keeper, carried out by a session | F-256-T61 |
| After an update, somebody looks whether everything works | Updater | Half: its own look, not what a finished step promised to show | F-185-T53 |
| Work that is no step of a backlog runs beside the queues, seen and counted by nobody | Dispatcher | **Hole** | F-256-T52, F-256-T64, F-256-T65, F-256-T63 |
| A role says "done" and its purpose is not reached | none | **Hole**: this is the one that hid the others | F-256-T51, F-185-T59 |

No new role is needed for these: the ones without a name go to a role that exists (confirming to the reviewer, a long conversation to the dispatcher, NERV down to the machine keeper outside NERV). What was missing is a purpose for each role that is measured, not its last run alone.

## The whole history, and when the clean-up is finished

Owner, the same day: "its months we work on it. we know what possible problems are. we have all the data and clues", and that at the end all is "solid, covered, organic, consistent, consoidated, documented, enforced,  not repeated, no hidden". So the two days above were not enough: 836 recorded faults of NERV, the harness and the Coordinator, 389 of the ten other projects and what the owner had to say more than once were sorted by cause.

**What it says.** Most kinds came back after a repair (40 of 45 in the first group), because the repair and its test cover only the place that broke and stay in one project. The step that ends this stands first.

| Kind, with the faults counted | Role | Step |
|---|---|---|
| A repair covers only its own place: nearly all kinds | Harness | project-harness:F-173-T46 |
| A test fails on speed, date, machine or leftovers: 156 | Harness, lander | project-harness:F-173-T47 |
| Right in the check, wrong to the eye; cut, covered, colours, keyboard, names of the code: 163 | Interface reviewer | project-harness:F-173-T48, F-256-T90, F-256-T91 |
| A number or a state that is not true: 95 | Project keeper | F-256-T53, F-256-T67 to T70 |
| A check that proves less than it says, or refuses right work; a shared script that stops: 108 | Harness | project-harness:F-173-T50 |
| A lost error, wrong input, a part shown as the whole, "done" and it is not, built and not reached: 124 | Reviewer | project-harness:F-173-T51 |
| A page or README tells an older state: 50 | Harness | project-harness:F-173-T49 |
| One bad item stops all; a fixed limit; lost in a restart; works only in a terminal: 52 | Dispatcher, updater | F-256-T55, F-256-T71 to T73 |
| A queue stands, and its reason is lost | Dispatcher | F-185-T50 to T52, F-185-T57 to T59 |
| Finished, and nobody confirmed it | Reviewer | F-240-T05, F-240-T06, F-256-T56, F-256-T78, F-256-T79 |
| What the owner asks, says and expects is lost | Misato | F-256-T54, F-256-T74 to T77, F-256-T27, F-256-T47 |
| A risky file, a real device, an outside service | Security reviewer | project-harness:F-173-T52, F-256-T20 |
| The same thing built in several projects | Harness | project-harness:F-173-T53, F-173-T20 |

What is going on now, and in which order it continues: [the handover of 30 December](F-256-handover-2026-12-30.md).

**The clean-up is finished when all of this is seen in NERV, and not before:**

- Covered: each kind of the whole history has a role, a check or a judge, and what ends it.
- Enforced: no rule is open, in any project.
- Solid: each role reaches its purpose for seven days in a row (F-256-T51).
- Consistent and not repeated: each rule, tool and fact has one source, and copies are checked against it.
- Documented and not hidden: each decision of the owner that is valid stands in an official page, with what enforces it (F-256-T23, F-256-T86, F-256-T89).
- Consolidated: no finished work on side branches, nothing of NERV outside NERV, no built step without its confirmation.

Nobody can promise that nothing new breaks. The aim is that a known kind cannot come back unseen, and that NERV sees a new one before the owner does.

## Discovery: from a repeat to a ripe melon

The nightly count (F-258-T06) names what jobs repeat. Kaji plants it: a proposal with the times it was done by hand, what it cost, and whether a script or a skill fits. An existing one is searched for first, in the harness, the project and the skills already there. It is built with a test, tried beside the hand-made way, and ripens through the trust stages that skills have today. Used less than the hand-made way after a month, it goes.

## The researcher

Owner, 2026-12-29: "maybe a researcher for the "check internet for similar and new and what we can learn / grab from them"".

- **It cannot leak, because it does not choose its words.** A search is a line of `src/research-topics.ts`, written beforehand and public, and a test refuses one that names a project of ours. A model that writes its own searches would have to be trusted with everything it has read.
- **It cannot be ordered about, because it can do nothing.** Plain code asks GitHub; the model gets the pages as text and has no tool, server or file. Source, date and licence are GitHub's answer, not the model's.
- **Ideas only, unless the licence says otherwise.** MIT, Apache, BSD, ISC and the like let code be taken with its notice. Any other licence, and none, means ideas in our own words.
- **GitHub only, for now.** Similar projects and releases are there, with a licence and a date for each. Articles and forums have neither; they come with a link from the owner (F-256-T21).
- **A yes is not lost.** The keepers look every hour for an owner's yes on a page of ideas, decisions, designs or records, or in the step that asked for it, that no step carries out. A yes "once X has landed" counts from the day X landed. It reads the forms these pages use, in English; a yes said in other words is not seen. Naming the step beside the yes is the surest way to be read right.
- **It cannot only say that it ran.** A day counts when its note names what GitHub showed. A day without a round counts only when every project has its note and none was due. Late, stuck, failed or not proven goes to the owner through the stall watch.

To turn it on, `config.json` gets `"watch": { "triggers": [], "research": { "on": true } }` (keep the triggers that are there). `tokensPerRound` (15,000 unless set) is the most one round may use, `everyDays` (30) the rhythm of each project. It asks the owner's Claude subscription, only while that is switched on in NERV and below 90 % of its window. One round was measured on 2026-12-30, on one project with the real GitHub and the real model: 7,069 tokens (6,386 read, 683 written), 10 reads of GitHub of which 2 searches, 9 seconds. Twelve projects a month are about 85,000 tokens. On the subscription that costs no extra money; bought from the API one round would be about 5 to 7 cents at the prices of that day.
