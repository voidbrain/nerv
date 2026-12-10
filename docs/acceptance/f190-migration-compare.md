# F-190-T01: the Workshop before and after the record migration

2026-12-10, 𖣂 NERV#1415, redone after merging `origin/main`. **Before** is main at `c29eb1d03`: its Markdown records and task files, and the ledger its own `tools/work-items.mjs` (🦺 Harness 12.2.2) renders. None of this PR's record fixes are in it. **After** is the branch head: 🦺 Harness 12.9.0, the records migrated to JSON and prose, and the fixes below. The Coordinator's index reads each record's status, remaining hours and owner marks from this ledger, and each step's owner kind and hours from its task file, so this is what the Workshop shows.

How it was made:
- Both ledgers are rendered with `renderLedger`. Each record's summary row is compared cell by cell: Status, Priority, Effort, Remaining, Agent, Procedures and Decisions. The Procedures and Decisions cells are where the generated ledger shows a cue.
- Each step's task file is compared: status, owner kind, agent and owner hours, dependencies, notBefore and category.
- Main's records are rendered a third time with the 12.9.0 tools ("main on 12.9.0"). This separates what the reconcile changes from what the migration changes.
- A word check confirms that every word of each main record and its steps is still in the branch's record, its JSON or its steps. The only exceptions are the labels the JSON form derives (the summary, the size words and the Estimates label).

## Counts

- Before: 230 records. After: 233, the same IDs plus B-301, B-302 and B-303, which this PR's axe pass opened.
- Identical in every compared cell: 109.
- Differing records: 121, with 142 differing cells (re-rendered after the owner decisions of 2026-12-10, below). Every cell has its reason below:
  - 57 statuses Open → Implemented, derived from the steps;
  - 32 statuses Implemented → Open, because a step is still open;
  - 21 new ⏳ marks: 🦺 Harness 12.9.0 shows an owner step that still waits;
  - 7 owner marks that now show ⏳ because their owner step waits for its turn;
  - 7 owner marks removed because main's own step for that check is the agent's or is closed (the cue text is kept in the record's notes);
  - 11 hour, effort or agent cells changed by a step this PR adds or moves.
- After the comparison, main added B-305 (the 2026-12-10 audit, #1424). It is migrated the same way, and its row is unchanged: 🔴 Open, P2, 🟡 Medium, 2 h, 🤖, no owner mark.
- Steps: 14 differ, all listed under "Steps".
- **Unexplained differences: 0.**
- **Lost owner cues: 0.** Before, 62 owner marks show. After, 55 of them still show, as the face or as ⏳ before it. The other 7 are the stale cues below, and their text is kept word for word. Every owner step keeps its card.

## Why statuses change: the status is derived from the steps

A JSON record has no written status (docs/backlog/records.md, "Records kept as JSON"). Its status comes from its steps:
- `hold` if the record has one;
- Verified if it has a verification;
- Implemented if it has steps and none of them is planned or ready;
- otherwise Open.

A Markdown record's status was written by hand, so it could lag behind its steps.

### Open → Implemented

Every step of these 57 records is implemented, verified or closed, but their written status still said Open. Implemented is not Verified: the record still waits for its verification.

18 of them name an owner look in their Check or notes ("the owner looks once after the update") but have no owner step on main. Their cue was No, so main showed no owner mark for them either. The look stays in their prose. The closing sweep step named for each record checks it, and turns it into an owner step or closes the record:

| Record | Steps | Owner look | Sweep |
|---|---|---|---|
| B-208 | B-208-T01 implemented | named in its Check or notes | F-195-T02 |
| B-209 | B-209-T01 implemented | named in its Check or notes | F-195-T02 |
| B-211 | B-211-T01 implemented | named in its Check or notes | F-195-T02 |
| B-212 | B-212-T01 implemented | named in its Check or notes | F-195-T02 |
| B-214 | B-214-T01 implemented | named in its Check or notes | F-195-T03 |
| B-216 | B-216-T01 implemented | named in its Check or notes | F-195-T03 |
| B-218 | B-218-T01 implemented | named in its Check or notes | F-195-T03 |
| B-223 | B-223-T01 implemented | named in its Check or notes | F-195-T03 |
| B-227 | B-227-T01 implemented | named in its Check or notes | F-195-T03 |
| B-233 | B-233-T01 implemented | named in its Check or notes | F-195-T03 |
| B-235 | B-235-T01 implemented | named in its Check or notes | F-195-T04 |
| B-236 | B-236-T01 implemented | named in its Check or notes | F-195-T04 |
| B-237 | B-237-T01 implemented | named in its Check or notes | F-195-T04 |
| B-238 | B-238-T01 implemented | named in its Check or notes | F-195-T04 |
| B-270 | B-270-T01 implemented | named in its Check or notes | F-195-T05 |
| F-145 | F-145-T01 closed, F-145-T02 implemented, F-145-T03 closed | named in its Check or notes | F-195-T05 |
| F-149 | F-149-T01 implemented, F-149-T02 closed, F-149-T03 implemented, F-149-T04 implemented, F-149-T05 implemented, F-149-T06 implemented | named in its Check or notes | F-195-T05 |
| F-150 | F-150-T01 implemented | coordinator:F-025-T04, the owner reorders on the card and merges the PR (🧑‍🔧 procedure, planned, waits on nerv:F-150-T01); the record notes say it stays open until the owner tries the reorder | F-195-T05 |

**F-150's owner reorder check**, missed by the earlier comparison, is the 🚦 Coordinator's step coordinator:F-025-T04 (One repository, one backlog). NERV does not copy it. F-150 shows Implemented, not Verified, until that check is done. The Coordinator's own Workshop card shows the owner step.

The others, with no owner look named:

| Record | Steps |
|---|---|
| B-166 | B-166-T01 implemented, B-166-T02 implemented |
| B-201 | B-201-T01 implemented, B-201-T02 closed |
| B-202 | B-202-T01 implemented |
| B-203 | B-203-T01 implemented |
| B-206 | B-206-T01 implemented, B-206-T02 closed |
| B-207 | B-207-T01 implemented |
| B-217 | B-217-T01 implemented |
| B-220 | B-220-T01 implemented |
| B-222 | B-222-T01 implemented |
| B-224 | B-224-T01 implemented |
| B-225 | B-225-T01 implemented |
| B-228 | B-228-T01 implemented |
| B-229 | B-229-T01 implemented |
| B-231 | B-231-T01 implemented |
| B-232 | B-232-T01 implemented |
| B-234 | B-234-T01 implemented, B-234-T02 implemented |
| B-239 | B-239-T01 implemented |
| B-241 | B-241-T01 implemented |
| B-243 | B-243-T01 implemented |
| B-245 | B-245-T01 implemented |
| B-253 | B-253-T01 implemented |
| B-257 | B-257-T01 implemented |
| B-258 | B-258-T01 implemented |
| B-259 | B-259-T01 implemented |
| B-263 | B-263-T01 implemented |
| B-264 | B-264-T01 implemented |
| B-265 | B-265-T01 implemented |
| B-272 | B-272-T01 implemented |
| B-279 | B-279-T01 implemented |
| B-282 | B-282-T01 implemented |
| B-283 | B-283-T01 implemented, B-283-T02 implemented |
| B-285 | B-285-T01 implemented |
| B-291 | B-291-T01 implemented |
| F-154 | F-154-T01 closed, F-154-T02 closed, F-154-T03 implemented, F-154-T04 implemented, F-154-T05 closed |
| F-167 | F-167-T01 closed, F-167-T02 implemented, F-167-T03 implemented |
| F-177 | F-177-T01 implemented |
| F-180 | F-180-T01 implemented, F-180-T02 closed 🤔, F-180-T03 closed |
| F-182 | F-182-T01 closed, F-182-T02 implemented |
| F-190 | F-190-T01 implemented |

### Implemented → Open

Each of these records still has a planned or ready step, so its derived status is Open:

| Record | Open steps | Why the step is there |
|---|---|---|
| B-056 | B-056-T02 ready 🧑‍🔧 | already on main |
| B-096 | B-096-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-107 | B-107-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-110 | B-110-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-111 | B-111-T02 planned | main's closing sweep F-195-T01 added it (main's form) |
| B-112 | B-112-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-113 | B-113-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-122 | B-122-T02 planned | already on main |
| B-123 | B-123-T02 planned | main's agent check for the cue's check |
| B-128 | B-128-T02 planned 🧑‍🔧 | already on main |
| B-129 | B-129-T02 planned | the cue's check, an agent check by the owner's decision ("all agents", below) |
| B-130 | B-130-T02 planned | the cue's check, an agent check by the owner's decision ("all agents", below) |
| B-134 | B-134-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-135 | B-135-T02 planned | the cue's check, an agent check by the owner's decision ("all agents", below) |
| B-136 | B-136-T02 planned | main's closing sweep F-195-T01 added it (main's form) |
| B-141 | B-141-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-142 | B-142-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-146 | B-146-T02 planned 🧑‍🔧 | main's closing sweep F-195-T01 added it (main's form) |
| B-148 | B-148-T03 planned | main's agent check for the cue's check |
| B-149 | B-149-T03 planned 🧑‍🔧 | already on main |
| B-170 | B-170-T06 planned 🧑‍🔧 | already on main |
| B-172 | B-172-T03 planned 🧑‍🔧 | already on main |
| B-180 | B-180-T02 planned 🧑‍🔧 | already on main |
| B-182 | B-182-T03 planned 🧑‍🔧 | main's owner check; it waits on its implemented step |
| B-183 | B-183-T02 planned 🧑‍🔧 | main's owner check; it waits on its implemented step |
| B-192 | B-192-T02 planned 🧑‍🔧 | already on main |
| B-193 | B-193-T02 planned 🧑‍🔧 | already on main |
| B-196 | B-196-T02 planned 🧑‍🔧 | already on main |
| B-199 | B-199-T02 planned, B-199-T03 planned 🧑‍🔧, B-199-T04 planned | split by the owner's decision ("split it", below) |
| B-200 | B-200-T02 planned | main's agent check for the cue's check |
| F-011 | F-011-T02 planned 🧑‍🔧, F-011-T03 planned 🧑‍🔧, F-011-T05 planned, F-011-T06 planned | already on main |
| F-133 | F-133-T04 planned 🧑‍🔧 | already on main |

## Owner marks

### New ⏳ marks from 🦺 Harness 12.9.0

12.9.0 (B-156) marks an open owner step that still waits on earlier steps with ⏳ before its face (⏳ 🧑‍🔧, ⏳ 🤔). Before 12.9.0, such a step marked nothing. Main rendered with the 12.9.0 tools shows the same marks, so these come from the reconcile, not the migration.

| Record | Cell | After | Its open steps |
|---|---|---|---|
| B-147 | Procedures | ⏳ 🧑‍🔧 | B-147-T01 planned, B-147-T02 planned, B-147-T03 planned 🧑‍🔧 |
| F-110 | Decisions | ⏳ 🤔 | F-110-T05 planned, F-110-T07 planned 🤔, F-110-T08 planned |
| F-117 | Procedures | ⏳ 🧑‍🔧 | F-117-T03 planned, F-117-T05 planned 🧑‍🔧 |
| F-122 | Procedures | ⏳ 🧑‍🔧 | F-122-T02 planned, F-122-T03 planned 🧑‍🔧 |
| F-130 | Procedures | ⏳ 🧑‍🔧 | F-130-T07 planned, F-130-T13 planned, F-130-T14 planned 🧑‍🔧, F-130-T16 planned, F-130-T19 planned, F-130-T22 planned, F-130-T24 planned, F-130-T25 planned, F-130-T26 planned, F-130-T27 planned 🤔, F-130-T28 planned, F-130-T31 planned, F-130-T32 planned |
| F-131 | Procedures | ⏳ 🧑‍🔧 | F-131-T01 planned, F-131-T02 planned, F-131-T03 planned, F-131-T04 planned 🧑‍🔧 |
| F-132 | Procedures | ⏳ 🧑‍🔧 | F-132-T01 planned, F-132-T02 planned, F-132-T03 planned, F-132-T04 planned, F-132-T05 planned, F-132-T06 planned 🧑‍🔧, F-132-T07 planned, F-132-T08 planned |
| F-135 | Procedures | ⏳ 🧑‍🔧 | F-135-T03 planned, F-135-T04 planned 🧑‍🔧, F-135-T05 planned, F-135-T06 planned |
| F-136 | Procedures | ⏳ 🧑‍🔧 | F-136-T01 planned, F-136-T02 planned, F-136-T03 planned 🧑‍🔧, F-136-T04 planned |
| F-137 | Decisions | ⏳ 🤔 | F-137-T02 planned 🤔, F-137-T03 planned, F-137-T04 planned, F-137-T05 planned |
| F-139 | Procedures | ⏳ 🧑‍🔧 | F-139-T02 planned 🧑‍🔧, F-139-T03 planned |
| F-140 | Decisions | ⏳ 🤔 | F-140-T01 ready, F-140-T02 planned 🤔, F-140-T03 planned, F-140-T04 planned |
| F-142 | Procedures | ⏳ 🧑‍🔧 | F-142-T01 planned, F-142-T02 planned, F-142-T03 planned, F-142-T04 planned, F-142-T05 planned, F-142-T06 planned, F-142-T07 planned, F-142-T08 planned 🧑‍🔧, F-142-T09 planned 🤔 |
| F-143 | Procedures | ⏳ 🧑‍🔧 | F-143-T02 planned, F-143-T03 planned, F-143-T04 planned, F-143-T05 planned, F-143-T06 planned, F-143-T07 planned, F-143-T08 planned, F-143-T09 planned 🧑‍🔧 |
| F-146 | Procedures | ⏳ 🧑‍🔧 | F-146-T02 planned, F-146-T04 planned, F-146-T05 planned, F-146-T06 planned, F-146-T07 planned 🧑‍🔧 |
| F-151 | Procedures | ⏳ 🧑‍🔧 | F-151-T08 planned 🧑‍🔧 |
| F-153 | Procedures | ⏳ 🧑‍🔧 | F-153-T05 planned 🧑‍🔧, F-153-T06 planned |
| F-155 | Decisions | ⏳ 🤔 | F-155-T05 planned 🤔 |
| F-158 | Procedures | ⏳ 🧑‍🔧 | F-158-T01 planned, F-158-T02 planned, F-158-T03 planned, F-158-T04 planned, F-158-T05 planned, F-158-T06 planned 🧑‍🔧 |
| F-163 | Procedures | ⏳ 🧑‍🔧 | F-163-T01 planned, F-163-T02 planned, F-163-T03 planned, F-163-T04 planned 🧑‍🔧, F-163-T06 planned 🤔 |
| F-174 | Procedures | ⏳ 🧑‍🔧 | F-174-T02 planned, F-174-T03 planned, F-174-T04 planned, F-174-T05 planned, F-174-T06 planned 🧑‍🔧, F-174-T07 planned, F-174-T08 planned, F-174-T09 planned |

### The owner's turn has not come: ⏳ before the face

On main, these records' hand-written cue said the owner acts now. After the migration the face comes from the owner step, and that step still waits on an earlier step, so it shows ⏳ 🧑‍🔧. F-004, F-016, F-157 and F-193 are the four records the earlier comparison could not mark. B-182, B-183 and F-152 wait because their owner check keeps main's dependency on the step it checks (owner, "Hold for both"). The closing sweep closes that step, as it closed B-134-T01, and the check is then ready. B-134-T02 keeps main's dependency too. B-134-T01 is closed, so B-134-T02 is ready and B-134 still shows 🧑‍🔧.

| Record | Cell | Before → After | Its open steps |
|---|---|---|---|
| B-182 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | B-182-T03 planned 🧑‍🔧 |
| B-183 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | B-183-T02 planned 🧑‍🔧 |
| F-004 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | F-004-T10 planned 🧑‍🔧, F-004-T11 planned |
| F-016 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | F-016-T09 planned 🧑‍🔧, F-016-T11 planned |
| F-152 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | F-152-T10 planned 🧑‍🔧 |
| F-157 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | F-157-T01 planned, F-157-T02 planned 🧑‍🔧, F-157-T03 planned |
| F-193 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | F-193-T01 planned, F-193-T02 planned, F-193-T03 planned, F-193-T04 planned, F-193-T05 planned, F-193-T06 planned, F-193-T07 planned, F-193-T08 planned, F-193-T09 planned 🧑‍🔧 |

### Cues main's own steps already give the agent

On main, each of these records had a hand-written owner cue. But main's own step for that check is an agent check (made on 2026-12-04 when the owner said "convert human steps to agent where possible"), or the step is closed. The JSON form derives the cue from the steps, so the mark goes. Each record's notes keep the cue's text word for word ("The cue said: …").

| Record | Cell | Before → After | Main's step |
|---|---|---|---|
| B-123 | Procedures | 🧑‍🔧 → — | B-123-T02 (agent check) |
| B-148 | Procedures | 🧑‍🔧 → — | B-148-T03 (agent check) |
| B-184 | Procedures | 🧑‍🔧 → — | B-184-T02 (closed) |
| B-129 | Procedures | 🧑‍🔧 → — | B-129-T02 (agent check, owner 2026-12-10 "all agents") |
| B-130 | Procedures | 🧑‍🔧 → — | B-130-T02 (agent check, owner 2026-12-10 "all agents") |
| B-135 | Procedures | 🧑‍🔧 → — | B-135-T02 (agent check, owner 2026-12-10 "all agents") |
| B-199 | Procedures | 🧑‍🔧 → ⏳ 🧑‍🔧 | B-199-T03, the owner approves the card, waits on B-199-T02 |
| B-200 | Procedures | 🧑‍🔧 → — | B-200-T02 (agent check) |
| F-148 | Procedures | 🧑‍🔧 → — | F-148-T06 (agent check) |
| F-186 | Decisions | 🤔 → — | F-186-T01 (decided, closed) |

B-129, B-130 and B-135 had the same kind of cue with no step on main. The earlier run of this PR made them agent checks. They are agent live checks (B-129-T02, B-130-T02, B-135-T02: 0.25 h agent, after their closed T01) by the owner's decision of 2026-12-10 ("all agents", below), so their 🧑‍🔧 mark goes: the owner chose it. F-090 and F-142 had a Decision cue with no step: the decisions are now F-090-T16 and F-142-T09 (🤔), so their 🤔 mark is unchanged.

### Owner decisions on 2026-12-10 (review of #1415)

- B-129-T02, B-130-T02 and B-135-T02 become agent checks ("all agents"), as B-123-T02 already is, so B-129, B-130 and B-135 show no owner mark. In B-135-T02 the agent only watches an update the owner starts: a live update stays the owner's.
- B-199 is split ("split it"): T02, the agent starts the codex job; T03, the owner approves its Blue card (⏳ 🧑‍🔧 until T02 is done); T04, the agent checks the output. Before the split, the agent check also approved the card and the record showed no owner mark.
- `maintenance.requireMeasurement` stays true ("keep it on"); the reconcile no longer flips it.

## Hours, effort and the agent cell

| Record | Before → After | Why |
|---|---|---|
| B-129 | 0 h → 0.25 h | B-129-T02, a new agent live check (0.25 h agent) |
| B-130 | 0 h → 0.25 h | B-130-T02, a new agent live check (0.25 h agent) |
| B-135 | 0 h → 0.25 h | B-135-T02, a new agent live check (0.25 h agent) |
| B-199 | 0.5 h agent → 0.75 h agent + 0.25 h owner | split: B-199-T03 (owner approves the card) and B-199-T04 (agent check) |
| B-275 | 1.5 h → 2 h | B-275-T02 (0.5 h agent), opened by this PR for tools/verification.mjs |
| F-090 | 3.5 h agent + 1 h owner → 3.5 h agent + 1.25 h owner | F-090-T16, the decision the cue named (0.25 h owner) |
| F-120 | 3.5 h → 3.5 h agent + 0.25 h owner | F-120-T20, the arduino-cli decision (0.25 h owner) |
| F-142 | 7.75 h agent + 0.25 h owner → 7.75 h agent + 0.5 h owner | F-142-T09, the decision the cue named (0.25 h owner) |
| F-190 effort | 🟡 Medium → 🔴 Large | F-190-T01 is this PR: implemented, 6.5 h agent |
| F-190 | 3 h → 6.5 h | F-190-T01 is this PR: implemented, 6.5 h agent |
| F-190 agent | ⏳ → 🤖 | F-190-T01 is this PR: implemented, 6.5 h agent |
| F-193 | 22 h → 21.5 h agent + 0.5 h owner | F-193-T09's 0.5 h moved from agent to owner hours: it is the owner's procedure (one actor per step) |

## Steps

| Step | Difference | Why |
|---|---|---|
| B-129-T02 | new: status planned, agentHours 0.25, dependsOn B-129-T01, category evaluation | new agent live check (owner 2026-12-10, "all agents") |
| B-130-T02 | new: status planned, agentHours 0.25, dependsOn B-130-T01, category evaluation | new agent live check (owner 2026-12-10, "all agents") |
| B-135-T02 | new: status planned, agentHours 0.25, dependsOn B-135-T01, category evaluation | new agent live check (owner 2026-12-10, "all agents") |
| B-199-T02 | reworded: the agent starts the codex job and never approves its card | owner 2026-12-10, "split it" |
| B-199-T03 | new: status planned, ownerKind procedure, ownerHours 0.25, dependsOn B-199-T02, category owner-check | the owner approves the card |
| B-199-T04 | new: status planned, agentHours 0.25, dependsOn B-199-T03, category code | the agent checks the job's output |
| B-275-T02 | new: status planned, agentHours 0.5, category code | opened by this PR: tools/verification.mjs differs from its 🦺 Harness copy |
| B-301-T01 | new: status implemented, agentHours 0.25, category code | axe finding, fixed in this PR |
| B-302-T01 | new: status implemented, agentHours 0.25, category code | axe finding, fixed in this PR |
| B-303-T01 | new: status planned, agentHours 0.5, category code | axe finding, reported |
| F-090-T16 | new: status planned, ownerKind decision, agentHours 0, ownerHours 0.25, category owner-check | the decision F-090's cue named |
| F-120-T06 | dependsOn F-120-T04 → F-120-T04,F-120-T20 | waits on that decision, F-120-T20 |
| F-120-T20 | new: status planned, ownerKind decision, agentHours 0, ownerHours 0.25, category owner-check | the owner decision F-120-T06 waited on, now a step |
| F-142-T09 | new: status planned, ownerKind decision, agentHours 0, ownerHours 0.25, category owner-check | the decision F-142's cue named |
| F-152-T10 | ownerKind — → procedure | an owner check: ownerKind procedure, so the Workshop shows it as the owner's (main's dependency kept) |
| F-190-T01 | status planned → implemented; agentHours 3 → 6.5 | this PR |
| F-193-T09 | ownerKind — → procedure; agentHours 0.5 → 0; ownerHours — → 0.5 | the owner's procedure: one actor per step, so its 0.5 h is owner time |

## Facts the JSON form would drop

`work-items migrate` drops each record's `**Estimates:**` line, because it treats the line as derived. But many lines held dated history: F-004's added steps, F-011's recalibrations, F-143's revision after the Openverse decision. Before migrating, 177 records turned that line into a plain line, "Estimates before the JSON migration (F-190-T01): …", which the migration keeps in Notes. The other 56 records held only the generator's "Estimated <date> at agent speed; not a measurement.", and their steps hold the hours.

The word check finds nothing else missing:
- F-007: its slice table's header words (Slice, Scope), because the table became a list;
- F-138: a table cell's escaped `\|`, which is now a plain `|`;
- F-190: this step's acceptance, rewritten to what #1415 does.
