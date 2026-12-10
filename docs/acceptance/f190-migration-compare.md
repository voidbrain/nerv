# F-190-T01: the Workshop before and after the record migration

2026-12-10, 𖣂 NERV#1415. **Before** is the ledger rendered by `tools/work-items.mjs` at 5cea78fce, the last commit before `work-items migrate`, with the 23 refused records already fixed. **After** is the ledger rendered at the branch head, after the migration and the owner-cue fixes below. The Coordinator's index reads each record's status, remaining hours and owner faces from this ledger, and each step's owner kind and hours from its task file. So this comparison is what the Workshop shows.

How the comparison was made: render both ledgers with `renderLedger`, then compare each record's summary row (Status, Priority, Remaining, Agent, Procedures, Decisions).

## Counts

- Before: 235 records. After: 235 records, with the same IDs.
- Identical in every compared cell: 137.
- Differing: 98, and every one has its reason below:
  - 63 corrected statuses (Open → Implemented);
  - 29 statuses that a still-open step keeps Open (Implemented → Open);
  - 2 records whose remaining owner hours grew by a new decision step;
  - 4 records whose owner face waits for its turn.
- Unexplained differences: 0.

## Why statuses change: the status is derived from the steps

A JSON record has no written status (docs/backlog/records.md, "Records kept as JSON"). The status is now derived from the record's steps:
- `hold` if the record has one;
- Verified if it has a verification;
- Implemented if it has steps and none of them is planned or ready;
- otherwise Open.

The Markdown records had their status written by hand, so it could lag behind the steps.

### Corrected statuses: Open → Implemented

Every step of these records is implemented, verified or closed, but their written status still said Open. The derived status is the correction.

| Record | Status | Steps |
|---|---|---|
| B-076 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-076-T01 implemented, B-076-T02 closed, B-076-T03 closed, B-076-T04 closed, B-076-T05 closed, B-076-T06 implemented, B-076-T07 implemented |
| B-161 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-161-T01 implemented, B-161-T02 implemented, B-161-T03 implemented |
| B-162 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-162-T01 implemented, B-162-T02 implemented, B-162-T03 implemented |
| B-164 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-164-T01 implemented, B-164-T02 implemented |
| B-166 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-166-T01 implemented, B-166-T02 implemented |
| B-201 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-201-T01 implemented, B-201-T02 closed |
| B-202 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-202-T01 implemented |
| B-203 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-203-T01 implemented |
| B-206 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-206-T01 implemented, B-206-T02 closed |
| B-207 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-207-T01 implemented |
| B-208 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-208-T01 implemented |
| B-209 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-209-T01 implemented |
| B-211 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-211-T01 implemented |
| B-212 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-212-T01 implemented |
| B-214 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-214-T01 implemented |
| B-216 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-216-T01 implemented |
| B-217 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-217-T01 implemented |
| B-218 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-218-T01 implemented |
| B-220 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-220-T01 implemented |
| B-222 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-222-T01 implemented |
| B-223 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-223-T01 implemented |
| B-224 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-224-T01 implemented |
| B-225 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-225-T01 implemented |
| B-227 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-227-T01 implemented |
| B-228 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-228-T01 implemented |
| B-229 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-229-T01 implemented |
| B-231 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-231-T01 implemented |
| B-232 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-232-T01 implemented |
| B-233 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-233-T01 implemented |
| B-234 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-234-T01 implemented, B-234-T02 implemented |
| B-235 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-235-T01 implemented |
| B-236 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-236-T01 implemented |
| B-237 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-237-T01 implemented |
| B-238 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-238-T01 implemented |
| B-239 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-239-T01 implemented |
| B-241 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-241-T01 implemented |
| B-243 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-243-T01 implemented |
| B-245 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-245-T01 implemented |
| B-253 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-253-T01 implemented |
| B-257 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-257-T01 implemented |
| B-258 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-258-T01 implemented |
| B-259 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-259-T01 implemented |
| B-263 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-263-T01 implemented |
| B-264 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-264-T01 implemented |
| B-265 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-265-T01 implemented |
| B-270 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-270-T01 implemented |
| B-272 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-272-T01 implemented |
| B-279 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-279-T01 implemented |
| B-282 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-282-T01 implemented |
| B-283 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-283-T01 implemented, B-283-T02 implemented |
| B-285 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-285-T01 implemented |
| B-291 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-291-T01 implemented |
| B-301 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-301-T01 implemented |
| B-302 | 🔴 Open → 🟡 Implemented | no step is planned or ready: B-302-T01 implemented |
| F-145 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-145-T01 closed, F-145-T02 implemented, F-145-T03 closed |
| F-149 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-149-T01 implemented, F-149-T02 closed, F-149-T03 implemented, F-149-T04 implemented, F-149-T05 implemented, F-149-T06 implemented |
| F-150 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-150-T01 implemented |
| F-154 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-154-T01 closed, F-154-T02 closed, F-154-T03 implemented, F-154-T04 implemented, F-154-T05 closed |
| F-167 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-167-T01 closed, F-167-T02 implemented, F-167-T03 implemented |
| F-177 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-177-T01 implemented |
| F-180 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-180-T01 implemented, F-180-T02 closed, F-180-T03 closed |
| F-182 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-182-T01 closed, F-182-T02 implemented |
| F-190 | 🔴 Open → 🟡 Implemented | no step is planned or ready: F-190-T01 implemented |

### Implemented → Open: a step is still open

Each of these records has a planned step left, the check that verifies the record. Under the derived rule a planned step keeps a record Open. The written "Implemented" meant "merged, check pending". Each record lists the check below.

Ten of them (marked) are open because F-190-T01 turned their owner cue into an agent check step: the owner's 2026-12-04 instruction to convert owner checks to agent work where possible. Each step holds the cue's check word for word.

| Record | Status | Why |
|---|---|---|
| B-056 | 🟡 Implemented → 🔴 Open | open: B-056-T02 (Owner live check: refused and unconfirmed renewal in the companion) |
| B-096 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-096-T02 (Agent check: the live dashboard draws the apartment → Debrief route) |
| B-107 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-107-T02 (Agent check: Pilots panel cards on the live dashboard) |
| B-110 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-110-T02 (Agent check: one Update now, in Health, only when an update is availab) |
| B-112 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-112-T02 (Agent check: Sephirot routes on live sorties) |
| B-113 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-113-T02 (Agent check: the dashboard stays signed in through an update) |
| B-122 | 🟡 Implemented → 🔴 Open | open: B-122-T02 (Agent check: Update now during a foreground nerv launch is refused wit) |
| B-123 | 🟡 Implemented → 🔴 Open | open: B-123-T02 (Agent check: Update now shows the updater's status in Health) |
| B-128 | 🟡 Implemented → 🔴 Open | open: B-128-T02 (Owner: scan the Settings pairing QR from the Mac with the phone) |
| B-129 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-129-T02 (Agent check: Run doctor shows its answer on the live dashboard) |
| B-130 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-130-T02 (Agent check: an unused Misato's Apt keeps its normal look on the live ) |
| B-134 | 🟡 Implemented → 🔴 Open | open: B-134-T02 (Owner: the iPhone shows a nerv remind push and Health reads the Phone ) |
| B-135 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-135-T02 (Agent check: a slow health check is named as such during an update) |
| B-141 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-141-T02 (Agent check: the updater status box and the two-column Settings on the) |
| B-142 | 🟡 Implemented → 🔴 Open | new agent check step (F-190-T01); open: B-142-T02 (Agent check: Health service sample and link rows on the live dashboard) |
| B-148 | 🟡 Implemented → 🔴 Open | open: B-148-T03 (Agent check: the files tool is no longer suspended on NERV-01 after th) |
| B-149 | 🟡 Implemented → 🔴 Open | open: B-149-T03 (Owner: a reminder read in the app does not reach Telegram) |
| B-170 | 🟡 Implemented → 🔴 Open | open: B-170-T06 (Owner check: a tapped push is recorded as opened and never reaches Tel) |
| B-172 | 🟡 Implemented → 🔴 Open | open: B-172-T03 (Owner check: kaji adopt on NERV-01, then kaji standby NERV-02 seeds an) |
| B-180 | 🟡 Implemented → 🔴 Open | open: B-180-T02 (Owner: Mark as read stops the Telegram fallback on the deployed dashbo) |
| B-182 | 🟡 Implemented → 🔴 Open | open: B-182-T03 (Owner phone check: no zoom-out past 100 %, no zoom on a field) |
| B-183 | 🟡 Implemented → 🔴 Open | open: B-183-T02 (Owner: re-subscribe the phone once and read the push line) |
| B-192 | 🟡 Implemented → 🔴 Open | open: B-192-T02 (Owner: a reorder from the Order tab opens its coordinator PR) |
| B-193 | 🟡 Implemented → 🔴 Open | open: B-193-T02 (Owner: a failed approved action says why on its card) |
| B-196 | 🟡 Implemented → 🔴 Open | open: B-196-T02 (Owner: a reorder from the Order tab finds gh) |
| B-199 | 🟡 Implemented → 🔴 Open | open: B-199-T02 (Agent check: a coding job finds codex from the service) |
| B-200 | 🟡 Implemented → 🔴 Open | open: B-200-T02 (Agent check: a repository outside codingRepos is refused before the ca) |
| F-011 | 🟡 Implemented → 🔴 Open | open: F-011-T02 (Live menu, service-button and login acceptance on the Mac); F-011-T03 (Live notification permission acceptance); F-011-T05 (Record the evidence of F-011-T02 and close it); F-011-T06 (Record the evidence of F-011-T03 and close it) |
| F-133 | 🟡 Implemented → 🔴 Open | open: F-133-T04 (Owner: a brief arrives on the phone first) |

## Owner cues

All 23 records that `work-items migrate` refused are fixed, and every owner cue is kept as a step with `effort.ownerKind`.

A record's 🧑‍🔧 or 🤔 face is now derived from its owner steps: the face shows once an owner step is ready, meaning planned and with every prerequisite verified or closed (docs/backlog/steps.md, "Owner steps and the steps table").

To keep the faces of the hand-written cues, the following were fixed in the records:

| Record | Fix |
|---|---|
| B-134 | New owner procedure B-134-T02 (the iPhone push check). It no longer depends on B-134-T01, which is implemented and merged: this check is what verifies it, so waiting for B-134-T01 to be verified would never end. |
| B-182 | B-182-T03 no longer depends on B-182-T02, for the same reason; its page is the record. |
| B-183 | B-183-T02 no longer depends on B-183-T01, for the same reason; its copy-paste steps are in the record's Notes. |
| F-152 | F-152-T10 gets `ownerKind: procedure` and no longer depends on F-152-T07, for the same reason; its copy-paste steps are in the record's Notes. |
| F-090 | The cue's decision (confirm F-090-T12's reading of approve) had no step. It is now F-090-T16, a 🤔 decision taking 0.25 h of owner time. |
| F-142 | The cue's decision (pick a use for vision in chat; the record is parked on it) had no step. It is now F-142-T09, a 🤔 decision taking 0.25 h of owner time. |
| F-120 | New owner decision F-120-T20 (install arduino-cli or not now), which F-120-T06 waited on. |
| F-193 | F-193-T09 gets `ownerKind: procedure`; its 0.5 h moved from agent to owner time. |

The F-090 and F-142 decision steps are the only change in remaining hours:

| Record | Remaining |
|---|---|
| F-090 | 3.5 h agent + 1 h owner → 3.5 h agent + 1.25 h owner (the new decision step) |
| F-142 | 7.75 h agent + 0.25 h owner → 7.75 h agent + 0.5 h owner (the new decision step) |

### Owner faces that wait for their turn: open, owner decision

| Record | Before | After | The owner step and what it waits on |
|---|---|---|---|
| F-004 | 🧑‍🔧 | — | F-004-T10 (procedure) waits on B-170-T06, the owner's own check, which shows 🧑‍🔧 on B-170. |
| F-016 | 🧑‍🔧 | — | F-016-T09 (procedure) waits on B-172-T03, the owner's own check, which shows 🧑‍🔧 on B-172. |
| F-157 | 🧑‍🔧 | — | F-157-T02 (procedure) waits on F-157-T01, the agent's guide, still planned. The cue said "after F-154 and F-156 are built". |
| F-193 | 🧑‍🔧 | — | F-193-T09 (procedure) waits on F-193-T08, the end-to-end step, still planned. |

These four cues are not obsolete. Each one names owner work that comes after a step that is still open, and the step and its `ownerKind` are kept: the Workshop's step cards still show these owner steps. Only the record-level face is gone until its turn.

The harness rule "a step that still waits on another step marks nothing" (steps.md) hides that face. Keeping it would mean changing `tools/work-items.mjs`, a copied harness file: for example, a waiting owner step could show ⏳ 🧑‍🔧 in the record's Procedures cell. That is a harness rule change, and AGENTS.md "Changing a harness file" says to ask before making it.
