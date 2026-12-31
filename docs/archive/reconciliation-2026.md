# Backlog reconciliation log 2026

## 2026-11-22 — main `ca35645`

[PR #660](https://github.com/voidbrain/nerv/pull/660) reconciles PRs #657–#659, archives 23 Closed records into `docs/archive/backlog-2026.md`, updates recaps, and moves older evidence from `F-008`, `F-016`, `F-021`, and `F-049` into `docs/archive/evidence-2026.md`.

## 2026-11-22 — main `0194d44`

PR #656 refreshed all 8 `nerv-system-flows/*` and 4 `multi-step-agent/*` entries in `evals/gauntlet/ledger.json` against `0194d44` (0 pending Gauntlet cases remaining).

## 2026-11-22 — main `ba5f9bc`

PRs #646–#652 merged on green CI (#646–#648 docs-only; #649–#652 full CI). They advanced F-078, F-101, F-107, F-108, closed B-073–B-104/F-027, and completed F-112 (closed). Reconciled by PR #653.

## 2026-11-22 — main `c1ad6b7`

PRs #636, #637, #635, #639–#644 and #638 merged on green CI. They advanced F-116, F-084, F-091, F-083, F-114, F-078, B-106 and F-006; their owning records and task evidence are current. Reconciled by PR #645.

## 2026-11-22 — main `c8c6b6c`

PR #631 merged on green CI and closed F-006-T14. PRs #621–#630 and #632–#634 remain reconciled by the preceding entry; records are current.

## 2026-11-22 — main `18cf52a`

PRs #621–#630 and #632–#634 merged on green CI. #622 reconciled B-091; #623 closed B-086; #621/#627–#629 advanced F-114; #624–#626 advanced F-056; #630/#634 advanced F-078/F-116; #632 advanced F-084; #633 advanced F-087. Records are current.

## 2026-11-20 — main `5c6e5a0`

PRs #586–#597 reconciled: 11 of 12 own CI runs green; #587 failed Windows/full-suite, while later combined #595 and #597 passed all five jobs. #591 belongs to B-082, #596 to F-110 and #597 to F-008. Full audit opened B-106 for the lint-tooling advisory.

## 2026-11-20 — main `224e0e8`

PRs #584 and #585 merged on green CI. F-079 closed (F-079-T02, run 44732108271); F-027-T02 waits on its confinement review. Five device-run steps re-estimated to 1.5 h; F-111–F-113 opened from the Agentica review.

## 2026-11-20 — main `53b7671`

PRs #579, #580, #581, #582 and #583 merged on green CI. #579 reconciled the backlog (docs-only); #580 implemented F-049-T09, #581 implemented F-049-T10, #582 fixed B-096, and #583 implemented F-110-T03.

## 2026-11-20 — main `c2150218`

PRs #573, #575, #577 and #578 merged on green CI. F-062 gets F-062-T07, the owner's real restore drill; F-005-T15 re-estimated to 1.25 h.

B-102, B-103 and B-104 stay implemented until seen: B-102 on NERV-01's Skills tab after its next update, B-103 and B-104 on CI without reruns. F-062 had every step closed but no real drill, and off-host copies are not configured on NERV-01. Reconciled in [PR #579](https://github.com/voidbrain/nerv/pull/579).

## 2026-11-20 — main `45be5940`

Harness v10.1.0 reconciled in [PR #575](https://github.com/voidbrain/nerv/pull/575): steps tables show Depends on and Unlocks; `check:work` warns on blockers named only in prose (two false positives on its first run, B-068 and F-012, left as they are).

## 2026-11-19 — main `64db43a`

PRs #558, #559, #561, #562, and #564 merged on green CI (#558: F-049-T07 / F-049-T14; #559: B-101; #561: F-083-T06; #562: F-106-T01; #564: F-016-T05). Marked F-049-T07, F-083-T06, F-106-T01, and F-016-T05 verified, unblocking F-016-T06 and F-106-T03. Reconciled in PR #565.

## 2026-11-18 — main `3b02485`

PRs #529–#530 merged (docs only; the full suite is skipped by design). #530 closed F-005-T28, B-093, B-094-T01 and F-107-T01 on live checks. B-095-T01 implemented; B-096, F-108, F-109 and F-110 opened from the owner's dashboard review. Reconciled in PR #531.

## 2026-11-18 — main `228ab45`

PRs #525–#528 merged on green CI. Closed F-005-T11, F-005-T27, F-005-T37, F-006-T13, F-085 and F-097. F-027-T02 also waits on F-049-T05. Reconciled in PR #529.

B-092, B-093 and B-094-T01 stay Implemented until their live checks on NERV-01, which runs #527 since 22:11. F-049-T05's escape tests prove the network confinement F-027-T02 needs.

## 2026-11-18 — main `d8eeba7`

PRs #513–#524 merged on green CI (#513, #514, #520 after reruns). Closed B-077, B-078, B-079, B-083, B-084, B-089, F-105, F-106-T02; B-085, B-088 after review; F-009 and F-005-T26 (Calvary). Reconciled in PR #525.

## 2026-11-18 — main `ec1ed40`

Owner decision: 22 owner steps move to the agent (PR #514); owner remaining 21.75 h → 11.75 h. #508–#512 merged on green CI after reruns; B-073 fixed; B-074 and B-076 bounds raised.

## 2026-11-18 — main `6c9e27c`

Merged PRs #504–#507, all CI green (#507's windows job passed on rerun: B-073). B-071 verified by #504's CI and closed; F-009-T04 closed; B-073 fixed (identity query through the adapter runner).

Per-PR mapping: #504: B-071 (closed); #505: B-057 (B-057-T03 closed), B-072 opened; #506: B-070 (B-070-T01); #507: B-072 (B-072-T01), B-073 opened. B-072 and B-073 close once a Windows job passes without reruns. Reconciled in PR #508.

## 2026-11-18 — main `1b93fca`

Merged PRs #499–#503, all CI green. Harness 10.0.0 reconciled: owner's-turn Next lines show 🧑 with their page; every open record's Next line comes from its steps (B-071). Archived F-023, F-081, F-095, F-104.

Per-PR mapping: #499: reconciliation; #500: F-098 (F-098-T02); #501: F-102 (F-102-T02); #502: F-104 closed, F-105 and F-106 opened; #503: B-069 (B-069-T01), B-070 opened. Steps implemented by #500, #501 and #503 keep their remaining verification. Reconciled in PR #504.

## 2026-11-16 — main `7a48fb8`

Merged PRs #457–#498 except audit-only #487–#488; all 40 CI green. Added 34 PR references; #457 (harness maintenance) and #482 (test stability) have no product record. Reconciled in PR #499.

Per-PR mapping: #457: no record; #458: F-023; #459: B-057, F-081; #460: F-006; #461: F-006; #462: F-048, F-083, F-084; #463: B-067; #465: B-057; #464: B-066; #466: F-006; #467: B-068; #469: F-079; #471: F-048; #470: F-016; #468: F-006; #472: F-008; #477: F-078; #475: F-078; #484: F-101; #482: no record; #473: F-012; #474: F-049; #476: F-008; #479: F-082; #481: F-083; #490: F-085; #480: F-086; #483: F-082; #493: F-012, F-090; #486: F-100; #492: F-088; #489: F-083; #491: F-087; #494: F-084; #485: F-099; #496: F-092; #498: F-103; #497: F-093; #478: F-095; #495: F-089.
- Current work ledger, reviewed 12 November 2026 against main `ed580bc`. PRs #310 (F-043) and #311 (F-005 procedure, B-052) passed CI; harness 6.3.0–7.1.1 reconciled: worktree rule, effort sized from remaining agent hours, Status with its colour, human actions link their procedure. F-007 and F-008 lowered to P3 (owner, PR #313).

- Current work ledger, reviewed 12 November 2026 against main `1f714bc`. PR #309 (harness v6.2.0) passed CI; F-043 reminder time kinds implemented (PR #310); B-052 opened: owner actions link their procedure (F-005 T13 procedure now a page).

- Current work ledger, reviewed 12 November 2026 against main `5700ccf`. PRs #302, #304 and #305 passed CI; F-054-T04 closed. B-043 closed: five full Windows runs after the fix with no queue saturation.

- Current work ledger, reviewed 12 November 2026 against main `5bc2566`. PRs #297–#303 passed CI (F-004-T02–T05 and F-054-T01 closed); F-006-T01 awaits owner agreement; F-004-T05 merged; F-004-T06 awaits owner phone install and push acceptance. Open steps re-estimated at 0.6x from calibration in PR #302 (harness 6.1.0; estimation.since 2026-11-12); F-004 and F-054 left to their running sessions.

- Current work ledger, reviewed 12 November 2026 against main `546f64c`. PRs #295–#296 passed CI; F-006-T01 awaits owner agreement; harness 6.1.0 reconciled in PR #297 (mechanical review: copies and template diff match): estimate calibration reports bugs and features apart.

- Current work ledger, reviewed 12 November 2026 against main `b0cedee`. PRs #276–#280 and #282 passed all five CI jobs; #283 (records only) passed with full-suite skipped. B-046 awaits an owner choice; B-021 fixed in #281.

- Current work ledger, reviewed 12 November 2026 against main `f96b6e6`. PRs #276, #278, #279 (B-046) and #277 (harness 5.6.0; #275 superseded) passed all five CI jobs. B-046 mechanism (3) stays open.

- Current work ledger, reviewed 11 November 2026 against main `c629528`. PR #274 CI 43063434882 passed. Harness 5.4.0 and Gauntlet 0.7.1 reconciled; F-074-T09 has 7 cases pending, F-074-T10 is next.

- Current work ledger, reviewed 9 November 2026 against main `5c7997b`. PR #239 CI42624083120 passed all five jobs/full-suite. F-026-T01 admission/gate limits accepted; runtime and quiet-hour delivery T02 is next. F-027 enforced egress still awaits F-049.

- Current work ledger, reviewed 9 November 2026 against main `cd8142d`. PR #238 CI42621969384 passed scoped checks; full-suite skipped. F-027-T01 accepted, B-047 archived; F-027 egress awaits F-049. Owner continued backlog; F-026 is next.

- Current work ledger, reviewed 9 November 2026 against main `81b1106`. PR #237 CI42614209749 passed all five jobs/full-suite. F-027-T01 provenance is accepted; enforced egress awaits F-049 isolation. B-047 fixture expiry is closed.

- Current work ledger, reviewed 9 November 2026 against main `ff982f4`. PR #236 CI42609550077 passed plan, validate, Windows and native-macos; full-suite skipped. F-074 adoption acceptance is reconciled; model/load campaigns remain unclaimed.

- Current work ledger, reviewed 9 November2026 against main `c5323e5`. PR #235 CI42608578429 passed all five jobs/full-suite. Gauntlet0.3 environment adoption T03 is accepted; model/load campaigns and live native acceptance remain unclaimed.

- Current work ledger, reviewed 9 November 2026 against main `12a24ef`. PR #228 CI42581988579 passed scoped checks; full-suite skipped. F-023-T02 native cards implemented with read-only authority; durable delivery and live acceptance remain open.

- Current work ledger, reviewed 9 November 2026 against main `3ec54b9`. PR #227 CI42581319261 passed scoped checks; full-suite skipped. Staged qualification design integrated; F-023-T01 native authority contract complete, T02 ready.

- Current work ledger, reviewed 9 November 2026 against main `cb06e90`. PR #226 CI42574859898 passed scoped checks; full-suite skipped. Owner resumed backlog work; F-074 smoke remains unexecuted. Combination/host qualification is accepted design under F-006/F-045.

- Current work ledger, reviewed 9 November 2026 against main `8fab24c`. PR #225 CI42573854325 passed all five jobs/full-suite. F-074-T01 adoption complete; owner paused before live Gemma T02 and backlog continuation.

Current work ledger, reviewed 8 November 2026 against main `7d3d091`. PR #220 CI 42522846769 passed scoped checks; full-suite skipped. Target-schema restoration and retirement recheck are recorded under Other changes.

Current work ledger, reviewed 8 November 2026 against main `c7f4f84`. PR #219 CI 42521677029 passed all five jobs including full-suite. Documentation organization is complete; model qualification and remaining task decomposition stay explicit.

Current work ledger, reviewed 8 November 2026 against main `30f8de3`. PR #217 CI 42518246797 passed all five jobs including full-suite. Documentation reorganization and review-index maintenance are recorded below.

Current work ledger, reviewed 8 November 2026 against main `081d166`. PR #216 CI 42517545579 passed all five jobs including full-suite. F-072 adoption and shared registry setup complete; runtime/model/device acceptance remains under its owning records.

Current work ledger, reviewed 8 November 2026 against main `1869340`. PR #215 CI 42504431206 passed applicable scoped checks; full-suite skipped. F-011/F-015 retain their recorded human/device acceptance limits.

Current work ledger, reviewed 8 November 2026 against main `a49c6da`. PR #213 CI 42489975323 passed all five jobs including full-suite. F-011/F-015 owner chose this Mac for companion UI only; service host and signing deferred.

Current work ledger, reviewed 8 November 2026 against main `467667d`. PR #212 CI 42489231643 passed targeted checks; full-suite skipped. F-011 awaits native acceptance/signing selection; F-015 is next.

Current work ledger, reviewed 8 November 2026 against main `1db9bb9`. PR #211 CI 42488651230 passed scoped checks; full-suite skipped. F-005 local Mac acceptance reconciled; queue work continues with F-011.

Current work ledger, reviewed 8 November 2026 against main `958d82c`. PR #210 CI 42488053148 passed all five jobs, including full-suite. F-005 isolated local Mac bootstrap completed; pairing/service and remote acceptance remain open.

Current work ledger, reviewed 8 November 2026 against main `4a5e7af`. PR #209 CI 42480862698 passed scoped checks with full-suite skipped; F-071/B-045 closure reconciled. Owner selected F-005; local Mac first.

Current work ledger, reviewed 8 November 2026 against main `a2f3496`. PR #208 CI 42480170710 passed all five jobs, including full-suite; F-071 and B-045 verified and closed. Scoped verification is adopted.

Current work ledger, reviewed 8 November 2026 against main `3d36ec8`. PR #207 runs 42464810366/42464807017 passed all six jobs; F-014 closure reconciled. F-071 owns scoped verification adoption.

Current work ledger, reviewed 8 November 2026 against main `dde59f6`. PR #206 runs 42464014727/42464012081 passed all six jobs; F-014 verified and closed. Production-host acceptance remains F-009.

Current work ledger, reviewed 8 November 2026 against main `092b8a9`. PR #205 runs 42427150716/42427146445 passed all six jobs; closure and queue reconciled. Owner selected F-014 next.

Current work ledger, reviewed 8 November 2026 against main `7ccc692`. PR #204 runs 42426712622/42426709846 passed all six jobs; B-041 verified and closed. F-009 awaits a target-host choice; F-014 is the next agent-ready queue record.

Current work ledger, reviewed 8 November 2026 against main `c4d3c18`. PR #203 runs 42425786736/42425784575 passed all six jobs; B-042 verified and closed. B-041 is next from backlog-queue.

Current work ledger, reviewed 8 November 2026 against main `b196e59`. PR #202 runs 42424820318/42424816395 passed all six jobs; F-029 verified and closed with failed model evidence retained in B-021. Next: B-042, then backlog-queue.

Current work ledger, reviewed 8 November 2026 against main `fa12753`. PR #201 runs 42421593024/42421597561 passed validate, windows and native-macos; B-044 verified and closed. F-029 evaluation implementation precedes B-042 per owner order.

Earlier reconciliation notes moved out of the [backlog](../BACKLOG.md) header, newest first, as written at the time. The header keeps only the latest reconciliation; when it moves to a newer `main`, the sentence it replaces is added at the top of this list. Dated evidence, not current status.

- Current work ledger, reviewed 7 November 2026 against main `30642bb`. PR #200 runs 42404230022/42404234032 passed validate, windows and native-macos; F-057 verified and closed. Owner resumed F-029, followed by B-042, after the advice-route correction.
- Current work ledger, reviewed 7 November 2026 against main `eb54b23`. PR #199 runs 42402931969/42402936170 passed validate, windows and native-macos. F-053 accepted by owner and closed; F-057 uses Git-verified unique IDs. F-029 paused at owner request.
- Current work ledger, reviewed 7 November 2026 against main `49c6f23`. PR #196 runs 42399703878/42399707747 passed validate, windows and native-macos; the earlier Chrome startup failure passed its explicit retry. F-053 owner feedback requests stronger, more frequent CRT variants.
- Current work ledger, reviewed 7 November 2026 against main `b731b0a`. PR #195 runs 42398922334/42398926076 passed validate, windows and native-macos. B-040 verified and closed; CRT awaits owner look, brief and stale-card investigations remain open.
- Current work ledger, reviewed 7 November 2026 against main `d307175`. PR #194 runs 42398004525/42398009143 passed validate, windows and native-macos. Harness v4.0.0 adoption verified; F-069 closed and archived.
- Current work ledger, reviewed 7 November 2026 against main `4d9d699`. PR #193 runs 42380376754/42380371599 passed validate, windows and native-macos. Harness v4.0.0 published upstream; adoption and operator-flow findings recorded.
- Current work ledger, reviewed 7 November 2026 against main `89925ba`. PR #192 runs 42379685099/42379679262 passed validate, windows and native-macos; F-003 verified, closed and archived. B-021/F-029 assessment distinguishes agent-run acceptance from Human/device evidence.
- Current work ledger, reviewed 7 November 2026 against main `ad08865`. PR #191 runs 42378326649/42378322818 passed validate, windows and native-macos; F-019 verified, closed and archived. F-003 is next, as requested.
- Current work ledger, reviewed 7 November 2026 against main `92be8f8`. PR #190 runs 42376407868/42376404642 passed validate, windows and native-macos; F-063 closure reconciled. Owner order: F-019, then F-003.
- Current work ledger, reviewed 7 November 2026 against main `756eb13`. PR #189 runs 42376072311/42376068960 passed validate, windows and native-macos; F-063 backend accounting verified, closed and archived. F-019 retains dashboard display.
- Current work ledger, reviewed 7 November 2026 against main `89eb167`. PR #188 runs 42373559974/42373555940 passed validate, windows and native-macos; dependency adoption closure reconciled. F-063 implementation in progress.
- Current work ledger, reviewed 7 November 2026 against main `951ff55`. PR #187 runs 42373292192/42373290475 passed validate, windows and native-macos; harness v3.5.0 dependencies verified and F-068 closed.
- Current work ledger, reviewed 7 November 2026 against main `8dc6973`. PR #186 runs 42355908976/42355905032 passed validate, windows and native-macos; harness v3.4.0 reconciliation verified and archived.
- Current work ledger, reviewed 7 November 2026 against main `0d17fdc`. PR #185 runs 42355574146/42355572334 passed validate, windows and native-macos; harness v3.4.0 reconciliation verified and archived.
- Current work ledger, reviewed 7 November 2026 against main `ffb7f2f`. PR #184 runs 42354868215/42354866279 passed validate, windows and native-macos; F-013/F-067 closure reconciliation complete.
- Current work ledger, reviewed 7 November 2026 against main `04a8e44`. PR #183 runs 42354533567/42354530104 passed validate, windows and native-macos; dependency SBOM artifact verified. F-013 and F-067 closed and archived.
- Current work ledger, reviewed 7 November 2026 against main `93114f8`. PRs #181/#182 reconciled through ci:status; #182 runs 42353402738/42353398574 passed validate, windows and native-macos. F-013 verified and archived; F-067 in progress.
- Current work ledger, reviewed 7 November 2026 against main `058b8ee`. PR #180: CI 42351766963/42351762060 validate, windows and native-macos green; harness v3.3.0 adoption verified and archived.
- Current work ledger, reviewed 7 November 2026 against main `55ef703`. PR #179: CI 42314165832/42314159364 validate, windows and native-macos green; F-065–F-067 remain proposed work, not implemented.
- Current work ledger, reviewed 7 November 2026 against main `fe4fd37`. PR #178 reconciled through ci:status (42306441643/42306427872: validate, windows and native-macos green); recap tooling only, no record changed.
- PR #177 reconciled through ci:status (42303818758/42303806635: validate, windows and native-macos green); B-021 implemented, owner check pending.
- PR #176 reconciled through ci:status (42301159928: validate, windows and native-macos green); skill notes on F-045/F-007 and harness v3.2.1 adopted.
- PR #174 and #175 reconciled through ci:status (42296339345/42296334279 and 42295635548/42295631065: validate, windows and native-macos green); header limit enforced, F-002 closed and archived; harness v3.2.1 (MIT licence) adopted.
- PR #173 reconciled through ci:status (42295005293/42294998432: validate, windows and native-macos green); F-002 verified, closed and archived.
- PR #172 reconciled through ci:status (42292736254/42292732322: validate, windows and native-macos green); roadmap status generation and F-062/F-063/F-064 proposal records retained.
- PR #170 reconciled through ci:status (42289559677/42289552958: validate, windows and native-macos green); B-038/B-039/F-061 closed and archived.
- PR #169 reconciled through ci:status (42288451247/42288444283: validate, windows and native-macos green); F-060 remains the proposed Herdr spike.
- PR #168 reconciled through ci:status (42285906460/42285896730: validate, windows and native-macos green).
- PR #167 reconciled through ci:status (42285102671/42285107921: validate, windows and native-macos green).
- PR #166 reconciled through ci:status: runs 42280638858/42280632455 passed validate, windows and native-macos after the queued/cancelled job was rerun.
- PR #165 reconciled 2026-11-06 through ci:status (both runs 42253999910/42253993437 green after the relay-fixture synchronization fix).
- PR #164 reconciled 2026-11-06 through ci:status (both CI runs passed validate, windows and native-macos).
- PR #163 reconciled 2026-11-06 through ci:status (both runs 42250531835 and 42250519742 passed validate, windows and native-macos).
- PR #162 reconciled 2026-11-06 through ci:status (validate, windows and both native-macos runs green, runs 42247286378 and 42247282316).
- PR #161 reconciled 2026-11-06 through GitHub check results (validate, windows and native-macos all green, run 42242239900).
- PR #160 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42241192687).
- PR #159 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42233354933 after the cancelled native job was rerun).
- PR #158 reconciled 2026-11-06 through ci:status (validate including Chrome/axe, windows and native-macos green, run 42226245599).
- PR #157 reconciled 2026-11-06 through ci:status (validate including Linux Chrome/axe, windows and native-macos green, run 42225026067).
- PR #156 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42222074318).
- PR #154 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42220503857).
- PR #153 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42218258228).
- PR #152 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42216691729).
- PR #151 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42216202855).
- PR #150 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42215185296).
- PR #149 reconciled 2026-11-06 through ci:status (validate, windows and native-macos green, run 42141288422).
- PR #1–#148 merged after green checks (#53–#148 read with ci:status on 4–5 November: validate and native-macos green on every run; windows green on #95, #96 and #94 after the B-001 fixes) (PR #7–#9: [NERV M2a plan](https://github.com/voidbrain/nerv/pull/7), [gate and ledger](https://github.com/voidbrain/nerv/pull/8), [approvals API](https://github.com/voidbrain/nerv/pull/9); [model routes](https://github.com/voidbrain/nerv/pull/11); dashboard prototype [#12](https://github.com/voidbrain/nerv/pull/12) and [#13](https://github.com/voidbrain/nerv/pull/13); rename [#14](https://github.com/voidbrain/nerv/pull/14) and repository move [#15](https://github.com/voidbrain/nerv/pull/15); versioned events [#16](https://github.com/voidbrain/nerv/pull/16); English default [#17](https://github.com/voidbrain/nerv/pull/17) and [#18](https://github.com/voidbrain/nerv/pull/18); brand marks [#19](https://github.com/voidbrain/nerv/pull/19); Scrolls file [#20](https://github.com/voidbrain/nerv/pull/20); Casper and executors [#21](https://github.com/voidbrain/nerv/pull/21); grant IDs out of events [#22](https://github.com/voidbrain/nerv/pull/22) and [#23](https://github.com/voidbrain/nerv/pull/23); model roles and reload [#24](https://github.com/voidbrain/nerv/pull/24); dashboard map [#25](https://github.com/voidbrain/nerv/pull/25), [#26](https://github.com/voidbrain/nerv/pull/26) and [#27](https://github.com/voidbrain/nerv/pull/27); Misato loop [#28](https://github.com/voidbrain/nerv/pull/28), [#29](https://github.com/voidbrain/nerv/pull/29) and [#30](https://github.com/voidbrain/nerv/pull/30); `open` [#31](https://github.com/voidbrain/nerv/pull/31); Aoba [#32](https://github.com/voidbrain/nerv/pull/32), [#33](https://github.com/voidbrain/nerv/pull/33) and [#34](https://github.com/voidbrain/nerv/pull/34); Misato resume [#35](https://github.com/voidbrain/nerv/pull/35); live dashboard [#36](https://github.com/voidbrain/nerv/pull/36); conversations [#37](https://github.com/voidbrain/nerv/pull/37); daily brief [#38](https://github.com/voidbrain/nerv/pull/38); dashboard slice 2 [#39](https://github.com/voidbrain/nerv/pull/39); Lilith [#40](https://github.com/voidbrain/nerv/pull/40); base identity [#41](https://github.com/voidbrain/nerv/pull/41); federation decision [#42](https://github.com/voidbrain/nerv/pull/42); Windows basics [#43](https://github.com/voidbrain/nerv/pull/43); Instrumentality [#44](https://github.com/voidbrain/nerv/pull/44); schedules by chat [#45](https://github.com/voidbrain/nerv/pull/45); replicated registry [#46](https://github.com/voidbrain/nerv/pull/46); Lilith panel [#47](https://github.com/voidbrain/nerv/pull/47); lore rows [#48](https://github.com/voidbrain/nerv/pull/48); dashboard polish [#49](https://github.com/voidbrain/nerv/pull/49); revert of a direct push [#51](https://github.com/voidbrain/nerv/pull/51), with branch protection enabled on main; backlog tidy-up [#50](https://github.com/voidbrain/nerv/pull/50); Kaji trust layer [#52](https://github.com/voidbrain/nerv/pull/52); main CI green). F-017 and F-024 verified and closed 2026-11-04 (archive); target-OS and browser acceptance remain pending.


## 2026-11-09 — PR #222

Reconciled main `fd503d3` using authenticated `npm run ci:status -- 222`: CI 42531104052 plan/validate/windows/native-macos succeeded; full-suite skipped. This reconciled scoped F-072 closure and target-document evidence, not B-046 runtime repair. Prior ledger baseline `2943aad` retained PR #221 CI 42530253552, passed after one failed-job retry; unresolved worker-heartbeat evidence remains B-046.


## 2026-11-09 — PR #223

Reconciled main `b15fe37` using authenticated `npm run ci:status -- 223`: CI 42535553841 passed plan, validate, Windows, native-macos and full-suite at exact head737fa53. F-073/T01 accepted and archived after clean-source policy90, six integration tests and independent report-only review. Initial CI 42535069202 failed recap-week validation and an existing Windows remote-card cleanup assertion. Recap was corrected for the owner date, no Telegram/runtime/assertion/timeouts changed, and B-042 remains Investigate despite final CI pass. B-046 remains separate unresolved heartbeat evidence. No model inference/download or production qualification occurred.


## 2026-11-09 — PR #224

Authenticated ci:status confirms CI 42536093191 passed scoped plan, validate, Windows and native-macos; full-suite skipped. Reconciled main8a4f469, F-073 closed and T01 closed. Prior implementation acceptance remains PR #223 / full CI42535553841; no repeat product/model campaign claimed.


## 2026-11-09 — PR #225

Authenticated ci:status confirms CI42573854325 passed plan, validate, Windows, native-macos and full-suite at exacthead11c963c; merged main8fab24c. F-074-T01 adoption accepted; T02 remains planned and unexecuted because the owner requested pause after adoption. No model qualification or real runtime comparison claimed. Expired fence7 was inspected with stopped-writer evidence; automatic review required explicit owner authorization, which was obtained before recovery/reacquisition; fencing/history preserved.


## 2026-11-09 — PR #230 and #231

Authenticated ci:status confirms PR230 CI42585327765 and PR231 CI42586749552 passed scoped plan/validate/windows/native-macos with full-suite skipped. Reconciled main `cba3726`; PR231 registers execution/project ownership assessment and useful F-049/F-006/F-065 acceptance without runtime/upstream changes. Prior full evidence remains PR229 CI42584230832 at merged main `5933855`; F-023-T01/T02 are closed, T03 implementation follows independently. No live Mac or model acceptance follows from these documentation runs.


## 2026-11-09 — PR #232

Authenticated ci:status confirms CI42588026092 passed plan, validate, Windows, native-macos and full-suite at exact head1b23c68, merged maincdb4f6. Linux coverage467: 466 passed, one platform skip; headless3 passed and one Windows skip. T03 durable native approval delivery accepted and closed; F-023 remains Implemented with actual paired-Mac menu/VoiceOver/banner/sleep acceptance required. Fresh-context review found no blocking runtime/security issue and its one stale documentation sentence was corrected. No runtime/model campaign, CI retry or test relaxation followed the full run.


## 2026-11-09 — PR #235

Authenticated ci:status confirms CI42608578429 passed plan, validate, Windows, native-macos and full-suite at exactheadb4cd887, mergedmainc5323e5. Gauntlet0.3 machine/scenario contracts are independently released; NERV consumes the pinned artifact and owns only its assignment/role acceptance map. F-074-T03 closed after neutral wrapper-to-library cross-consumer reuse/admission joins and fresh-context provenance review; first Gemma T02 and F-006 load/placement campaigns remain unexecuted. No CI retry or assertion relaxation was needed. Generic development usage accounting is separately registered as harnessF-048, not measured here.


## 2026-11-10 — PR #244

Reconciled main `d869d8c` using authenticated `npm run ci:status -- 244`: CI42724533046 passed plan, validate, windows and native-macos; full-suite skipped. Owner-selected F-005 then F-006 queue order is retained. This is scoped documentation evidence, not lifecycle/device acceptance; current full evidence remains PR242 CI42687439382.

Prior ledger header context retained: PR242 diagnostic/schema/job-rule adoption T05 accepted; PR240 CI42635119338 established F-026 runtime acceptance. F-026 proactive runtime/quiet delivery accepted and archived; F-027 enforced egress awaits F-049. B-046 session-loss investigation remains open.


## 2026-11-10 — PR #245

Authenticated ci:status confirms CI42775093119 passed plan, validate, Windows, native-macos and full-suite at exactheada965a10; mergedmain77b22da. F-005-T01 review-only Unix lifecycle ownership/recovery contracts accepted and closed. The committed controller-path regression069d9b2 passes unchanged with the target-path renderer fix. Local full suite508 pass/2 skips plus stale-built-version failure; rebuilt dashboard30 pass unchanged. No service observation/execution or device acceptance follows. Owner selected isolated-profile enrollment testing; existing-default service work and remote targets remain deferred.


## 2026-11-10 — PR #246

Authenticated ci:status confirms CI42776413148 passed scoped plan/validate/windows/native-macos; full-suite skipped. Mergedmain8d1cf09 retains PR245/fullCI42775093119 as the deterministic baseline. Isolated-profile enrollment preparation is recorded, not completed enrollment. Subsequent owner terminal unlock failed before signing; read-only reconciliation confirms no registry enrollment or target-root/database change. Root-passphrase/payload validity remains unresolved; never reset trust to bypass it.


## 2026-11-10 — PR #247

Authenticated ci:status confirms CI42777729124 passed scoped plan/validate/windows/native-macos; full-suite skipped. Mergedmain42a853c records the rejected unlock/no-enrollment checks; full evidence remains PR245 CI42775093119. Owner then confirmed no original passphrase or recovery backup. F-005 existing-root enrollment is blocked pending a new scope decision; two enrolled bases retain existing trust. No root replacement/reset or disposable test root has been authorized.


## 2026-11-10 — PR #248

Authenticated ci:status confirms CI42778028106 passed scoped plan/validate/windows/native-macos; full-suite skipped. Mergedmainf0e9a29 recorded the existing-root access blocker. Owner subsequently explicitly authorized real root regeneration/migration under F-005-T03, after considering a candidate passphrase and pausing disposable test trust. Private staging preparation/neutral fixtures do not activate a root or migrate either base. Prior full baseline remains PR245 CI42775093119.


## 2026-11-10 — PR #249

Authenticated ci:status confirms CI42779886527 passed scoped plan/validate/windows/native-macos; full-suite skipped. Mergedmain48a8b69 records replacement-root preparation. Owner-generated stage is now verified and selected Tabgha read-only SSH/public-trust checks pass; existing absolute Node24.22.2 used, no install/service/trust writes. T03 preparation complete; T05 owns activation/history/backup/recovery and T04 owns owner-selected Mac default-profile service execution. No live migration or service effect is claimed. Full baseline remains PR245 CI42775093119.


## 2026-11-10 — PR #250

Authenticated ci:status confirms CI42786283211 passed scoped plan/validate/windows/native-macos; full-suite skipped. Mergedmaine846279 accepts staged-root and selected-host read-only evidence and T03 preparation. Owner explicitly said proceed with both activation and Mac default-profile service work, and confirmed independent encrypted-root backup. T05 candidate activation code and T04 service execution remain separately verified outcomes; no live activation/service effect follows from the documentation merge. Full baseline remains PR245 CI42775093119.


## 2026-11-10 — PR #252

Authenticated ci:status confirms full CI42823700687 passed at94228b0; mergedmainc3a550b has the same tree. The unchanged Windows150ms-heartbeat worker-approval test failed attempt1 and passed attempt2 without code/assertion changes; no blanket absence-of-bugs claim. Initial PR251 was closed unmerged after independent blockers; regressions/fixes and independent exact-ee8501f follow-up are retained. Actual Mac/Windows root activation, preservation and authenticated peer/isolated-public-import evidence are recorded separately. T02 files-only enrollment closes; T05 harmless capability approval and T04 selected Mac service execution remain open.


## 2026-11-10 — PR #253

Authenticated ci:status confirms full CI42874665479 passed at6f21738, merged12a9cfd tree-identical. Actual selected Mac default-profile service install/status/start/stop/uninstall/reinstall, interrupted-operation recovery/startup fencing and forward identical-runtime update passed with retained credentials/data and verified private backups. T04 closes; T06 executable/schema compatibility and broader platform/device acceptance remain explicit. Earlier review/CI failures are preserved in dated review/acceptance evidence; a green merge alone is not the OS acceptance.


## 2026-11-11 — PR #255

Authenticated ci:status confirms CI42889510020 passed plan, validate, windows, native-macos and full-suite; merged main b68802d. Planning and harness4.7.0 reconciliation only: F-005 keeps its dated initial T06–T11 plan, no acceptance advances and no runtime/service/engine effect follows. Previous header: reviewed 10 November 2026 against main `2f85f06`. PR #253 full CI42874665479 passed at6f21738; merged tree matches. T02/T04/T05 selected enrollment, root migration and Mac service accepted. PR #254 CI42878276038 passed plan/validate/platform jobs; its docs-only scope does not claim a new full marker. F-005 remains open with initial T06–T11 delivery plan.


## 2026-11-11 — PR #256

Authenticated ci:status confirms CI42928609476 passed plan, validate, windows, native-macos and full-suite; merged main 65a79ad. Harness v4.8.0 copied tool/guide and maintenance receipt only; no NERV rule, runtime or service change. No Claude allowance snapshot observed yet. Previous header: reviewed 11 November 2026 against main `b68802d`. PR #255 CI42889510020 passed all five jobs/full-suite; F-005 stays open with T06–T11 planned, T06 safe upgrades next.


## 2026-11-11 — PR #257

Authenticated ci:status confirms CI42930317635 passed plan, validate, windows, native-macos and full-suite; merged main ee9cbb6. F-005-T06 first slice (reader contract, review-only rehearsal); update admission unchanged and no rehearsal was run on actual private data. The review fixes had no second independent review. Previous header: reviewed 11 November 2026 against main `65a79ad`. PR #256 CI42928609476 passed all five jobs/full-suite: harness v4.8.0 reconciled.


## 2026-11-11 — PR #258

Authenticated ci:status confirms CI42973361363 passed plan, validate, windows, native-macos and full-suite; merged main 119ac42. F-005-T06 second slice: journaled rehearse step and refused outcome; admission unchanged, no independent review of this slice yet and not exercised on the actual Mac service. One local full-suite run saw the known B-042 one-channel timing failure, which passed three isolated reruns and CI. Previous header: reviewed 11 November 2026 against main `ee9cbb6`. PR #257 CI42930317635 passed all five jobs/full-suite: F-005-T06 first slice merged.


## 2026-11-11 — PR #259

Authenticated ci:status confirms CI42974448234 passed plan, validate, windows, native-macos and full-suite; merged main d2bb481. Vendored Gauntlet 0.5.0 (tag v0.5.0); `gauntlet:compare` now needs 2–64 reports and returns the new upstream shape; expanded pack not wired; no model run. Independent review found the first wording understated the compare change; corrected before merge. Previous header: reviewed 11 November 2026 against main `119ac42`. PR #258 CI42973361363 passed all five jobs/full-suite: F-005-T06 journaled rehearsal merged.


## 2026-11-11 — PR #260

Authenticated ci:status confirms CI42980951125 passed plan, validate, windows, native-macos and full-suite; merged main 84a5de6. Prettier 3.9.10 with a CI format check; mechanical reformat of 148 files, literals equal to the previous main and one redundant-parenthesis difference. Independent review found a reformatted Angular template and an author check that had not run; both corrected before merge and not re-reviewed. Previous header: reviewed 11 November 2026 against main `d2bb481`. PR #259 CI42974448234 passed all five jobs/full-suite: Gauntlet 0.5.0 pinned.


## 2026-11-11 — PR #261

Authenticated ci:status confirms CI42984056330 passed; merged main 6a960bf. Timing reassessment report, a todo regression reproducing the B-046 mechanism and record updates; no runtime code changed and no status changed. Previous header: reviewed 11 November 2026 against main `84a5de6`. PR #260 CI42980951125 passed all five jobs/full-suite: Prettier adopted.


## 2026-11-11 — PR #262

Authenticated ci:status confirms CI42986531117 passed plan, validate, windows, native-macos and full-suite on attempt 2; merged main 565a302. F-005-T06 third slice: admission of application upgrades that descend from the installed revision, with a forward-migration refusal; independent review found no blocker and its two findings had failing regressions before the fixes; the fixes were not re-reviewed. Attempt 1 failed only the Windows job: `test/windows-service.integration.ts` ended with `EPERM` removing its temporary directory after the service test, in code this PR does not touch; the unchanged-head rerun of the failed jobs passed. A passing retry is not a causal fix. It recurred on the first attempt of PR #263 and is recorded as B-048. Previous header: reviewed 11 November 2026 against main `6a960bf`. PR #261 CI42984056330 passed its checks: timing reassessment of B-042/B-043/B-046 recorded.

## 2026-11-11 — PR #263

Authenticated ci:status confirms CI42989892523 passed plan, validate, windows, native-macos and full-suite; merged main 2a3448d. Harness 5.0.0 reconciled: ESLint and the tooling check in CI, reconciliation folded into working PRs; independent review found the first revision also excluded NERV's own tools, corrected; B-048 opened for the intermittent Windows service cleanup failure. Previous header: reviewed 11 November 2026 against main `565a302`. PR #262 CI42986531117 passed all five jobs on attempt 2: update admission for schema-preserving application upgrades merged. F-005-T06 stays in progress: forward recovery and a real-target upgrade remain.

## 2026-11-11 — PRs #264 and #265

Authenticated ci:status confirms CI43005607280 (#265) and CI43007427908 (#264) passed plan, validate, windows, native-macos and full-suite; merged main 73a96cc. #265 fixed B-048 (the root-migration check now waits up to 5 s for a database lock); its Windows job passed, and B-048 stays Implemented until five clean runs on `main`. #264 recorded the owner-approved lettered slices for F-005, F-006, F-016 and F-007 as tasks and moved the harness stamp to 5.0.2 (no copied file changed); it conflicted with main after #265 and was resolved by merging main into it, keeping both sides; its run on that head (CI43007427908) is a PR run, not a `main` run; a `node_modules` worktree symlink committed by mistake was removed; fresh-context review of the stamp found no blocker. Previous header: reviewed 11 November 2026 against main `2a3448d`. PR #263 CI42989892523 passed all five jobs: harness 5.0.0 reconciled (ESLint, tooling check). B-048 implemented (#265): CLI commands failed with "database is locked" while the service started. Mac service runs 2a3448d (T06d); owner approved the lettered slices for F-005, F-006, F-016 and F-007 (#264).

## 2026-11-11 — PR #266

Authenticated ci:status confirms CI43010405505 passed plan, validate, windows, native-macos and full-suite; merged main 00b0b22. Harness 5.1.0 reconciled: reviewer agents and `check-harness --strict` copied, Independent review paragraph reconciled by hand; fresh-context design review found no blockers, its should-fix items applied before merge. A further Windows failure on that run's history is recorded on B-046. Previous header: reviewed 11 November 2026 against main `73a96cc`. PRs #264 and #265 passed all five jobs: approved F-005/F-006/F-016/F-007 slices recorded as tasks; B-048 fixed, awaiting five clean `main` runs. Harness 5.1.0 reconciled (PR #266).

## 2026-11-11 — PR #267

Authenticated ci:status confirms CI43013239139 passed plan, validate, windows, native-macos and full-suite; merged main 74c3cee. Harness 5.1.1 reconciled (`node_modules` symlink ignored, CI clones the template at v5.1.1). The first run on that PR (CI43012116246) failed Windows on the B-042 one-channel case with no runtime change; recorded on B-042, and the next push passed. Previous header: reviewed 11 November 2026 against main `00b0b22`. PR #266 CI43010405505 passed all five jobs: harness 5.1.0 reconciled. Harness 5.1.1 reconciled (PR #267); B-048 awaits five clean `main` runs.

## 2026-11-11 — PR #268

Authenticated ci:status confirms CI43015017327 passed plan, validate, windows and native-macos; full-suite skipped by scoped verification (records only); merged main a40f89d. F-074 gained T06–T09 after the gap where the 0.5.0 pin's expanded pack was never run. Previous header: Reviewed 11 November 2026 against main `74c3cee`. PR #267 CI43013239139 passed all five jobs: harness 5.1.1 reconciled. F-074 gains T06–T09: every common Gauntlet pack consumed, new packs raise a run (PR #268); B-048 awaits five clean `main` runs.

## 2026-11-11 — PR #269

Authenticated ci:status confirms CI43016078610 passed plan, validate, windows and native-macos; full-suite skipped by scoped verification (records only); merged main 3c4a283. F-074-T07 now adopts upstream detection (gauntlet-protocol PR #33, F-010; project-harness PR #109, F-052). Previous header: Reviewed 11 November 2026 against main `a40f89d`. PR #268 CI43015017327 passed plan, validate, windows and native-macos (full-suite skipped, records only): F-074 T06–T09 planned. T07 now adopts upstream Gauntlet F-010 and harness F-052 (PR #269); B-048 awaits five clean `main` runs.

## 2026-11-11 — PR #270

Authenticated ci:status confirms CI43017157201 passed plan, validate, windows and native-macos; full-suite skipped by scoped verification (records only); merged main 0c3de0f. F-074 listed its steps T01–T09 in the record (NERV had no featurePlans setting). Previous header: Reviewed 11 November 2026 against main `3c4a283`. PR #269 CI43016078610 passed plan, validate, windows and native-macos (full-suite skipped, records only): F-074-T07 adopts upstream Gauntlet F-010 and harness F-052. F-074 now lists its steps T01–T09 (PR #270); B-048 awaits five clean `main` runs.

## 2026-11-11 — PR #271

Authenticated ci:status confirms CI43021907516 passed plan, validate, windows, native-macos and full-suite; merged main aade3c8. Upfront feature plans adopted (featurePlans: true): 24 features got initial plans and 26 tasks estimates. Its first run (CI43020769457) failed Windows on two F-014 worker-link tests with the B-046 stall assertion, recorded on B-046. Previous header: Reviewed 11 November 2026 against main `0c3de0f`. PR #270 CI43017157201 passed plan, validate, windows and native-macos (full-suite skipped, records only). Feature plans adopted: every feature lists its steps (PR #271); B-048 awaits five clean `main` runs.

## 2026-11-12 — PRs #307, #308

Authenticated ci:status confirms #307 CI43240473540 passed plan, native-macos, windows and validate (full-suite skipped by scoped verification) and #308 CI43238639679 passed plan, windows, native-macos, validate and full-suite; merged main e821c11. F-016 names the passing run; B-046 was already closed and archived by #308. Previous header: Current work ledger, reviewed 12 November 2026 against main `33126e6`. PR #306 passed CI (B-043 closed). B-046 closed: 11 CI runs after remedy (a) (#293) passed every worker-link heartbeat test on Windows and Linux coverage.

## 2026-11-12 — PR #309

Authenticated ci:status confirms #309 CI43255004715 passed plan, native-macos, windows, validate and full-suite; merged main 1f714bc. Reconciled harness v6.2.0 and PRs #307, #308. Previous header: Current work ledger, reviewed 12 November 2026 against main `e821c11`. PRs #307 (F-016-T01 decision) and #308 (B-046 closed) passed CI; harness v6.2.0: a re-estimated step names its baseline (`1 h (planned 1.5)`).

## 2026-11-12 — PR #315

Authenticated ci:status confirms #312 CI43276538572 (plan, windows, native-macos, validate, full-suite passed; merged main 5bcf955) and #313 CI43276077765 (plan, native-macos, windows, validate passed, full-suite skipped by plan). #313's F-007/F-008 records and #312's harness reconcile needed no further record change. Previous header: Current work ledger, reviewed 12 November 2026 against main `ed580bc`. PRs #310 (F-043) and #311 (F-005 procedure, B-052) passed CI; harness 6.3.0–7.1.1 reconciled: worktree rule, effort sized from remaining agent hours, Status with its colour, human actions link their procedure. F-007 and F-008 lowered to P3 (owner, PR #313).

## 2026-11-12 — PR #316 (F-074-T09)

Authenticated ci:status confirms #314 CI43282005793 and #315 CI43280986607 passed; merged main 8c58ee5. #314 updated its own F-042 and F-043 records; #315 is this session's F-005-T13 record. Previous header: Current work ledger, reviewed 12 November 2026 against main `5bcf955`. PRs #310 (F-043 closed), #311 (F-005, B-052), #312 (harness 7.1.1) and #313 (F-007, F-008 P3) passed CI; F-005-T13 done (f8b8116); F-042 agency read tools implemented (PR #314).

## 2026-11-12 — PR #318 (B-008)

Authenticated ci:status confirms #316 CI43289305898 passed plan, native-macos, windows, validate and full-suite (an earlier run, 43286749372, failed validate on the F-029 test recorded as B-053); merged main 78d946d. #316 updated its own F-074 and B-053 records. Previous header: Current work ledger, reviewed 12 November 2026 against main `8c58ee5`. PRs #314 (F-042 read-only agency tools, F-043 records) and #315 (F-005-T13) passed CI; F-074-T09 done: every Gauntlet pack has a ledger-covered run.

## 2026-11-12 — PR #319 (B-008 closed)

Authenticated ci:status confirms #318 CI43290861912 passed plan, native-macos, windows and validate (full-suite skipped by plan); merged main 1d5cc15. #318 updated its own B-008, B-054 and B-055 records. Previous header: Current work ledger, reviewed 12 November 2026 against main `78d946d`. PR #316 (F-074-T09, B-053) passed CI; B-008 not reproduced on Tabgha at 8c58ee5 (owner decides closure); B-054 and B-055 opened.

## 2026-11-12 — PR #322 (F-015-T02)

Authenticated ci:status confirms #317 CI43292206806, #319 CI43291684068 and #320 CI43295160685 passed; merged main 5a18130. #317 and #320 updated their own F-005 records; #319 is this session's B-008/F-015 change. Previous header: Current work ledger, reviewed 12 November 2026 against main `1d5cc15`. PR #318 (B-008 reproduction, B-054, B-055) passed CI; B-008 closed as not reproduced (owner); F-015 trial moves to the agent.

## 2026-11-12 — PR #325 (F-015-T03)

Authenticated ci:status confirms #321 CI43298181723 and #322 CI43297509679 passed; merged main ca0cd66; #323 (CI read with ci:status) merged as 4154b84 and updated its own F-005 records. #321 updated its own F-005 records; #322 is this session's F-015-T02 record. Previous header: Current work ledger, reviewed 12 November 2026 against main `5a18130`. PRs #317 (F-005-T14), #319 (B-008 closed) and #320 (F-005-T07) passed CI; F-015-T02 Keychain trial done, B-056 opened.

## 2026-11-12 — PR #329 (harness 8.0.0)

Authenticated ci:status confirms #324 CI43308935497, #326 CI43307205792 and #327 (CI read with ci:status) passed; merged main 4e55eb5. All three updated their own F-005 records. Review: fresh-context reviewer (Opus) on PR #329, no blocker; one should-fix fixed (an unescaped pipe in the recap test's regex); BACKLOG-RULES paragraphs byte-identical to v8.0.0; the nine cue kinds confirmed; missing procedure/options links on seven of them stay B-052's debt. Previous header: Current work ledger, reviewed 12 November 2026 against main `4154b84`. PRs #321 (F-005-T08), #322 (F-015-T02) and #323 (F-005-T16) passed CI; F-015-T03 live failure cases done, F-015 verified, owner decides closure; B-057 opened.

## 2026-11-12 — main `fbd5458`

PRs #328 (F-005-T18), #331 (F-005-T20, CI43314523726) and #330 (F-005-T09, CI43318667103) passed CI; harness 8.1.0 reconciled (PR #332, fresh-context review: no blockers).

Previous authored header, now retired: Current work ledger, reviewed 12 November 2026 against main `4e55eb5`. PRs #324 (F-005-T19), #326 (F-005-T17) and #327 (F-005-T10) passed CI; harness 8.0.0 reconciled: human cues name Procedure, Decision or Both, and the Require Human table shows both kinds per column.

## 2026-11-13 — PR #346 (harness 8.2.0 queue order)

Owner request: the ledger listed F-021 right after F-005 although it waits on F-049. Template release v8.2.0 (project-harness PR #147, F-067) lists an open prerequisite, with its own first, just above the first record that waits on it and keeps the priority order otherwise. `tools/work-items.mjs` takes that ordering block, identical to v8.2.0; the Optional work queue paragraph of BACKLOG-RULES is carried verbatim; the ledger is rebuilt (F-005, F-045, F-025, F-049, F-021, F-006, F-012, …), no source record or priority changed. Review: fresh-context mechanical reviewer (Haiku) on PR #346, no blocker: the ordering block and the rule paragraph are identical to v8.2.0, the ledger diff is pure reordering, every active prerequisite sits above its dependent; one note answered in the PR (the maintenance receipt is rewritten at each review and reads the primary checkout's local measurement log). Left open: `tools/work-items.mjs` still carries the unreleased template F-066 code (project-harness PR #139) and `.harness.json` names 8.1.0, which has no tag; both wait on that PR's release.

## 2026-11-13 — PR #349 (harness 8.3.0 owner steps)

Owner request: F-005 has ready owner steps (a decision, two acceptance runs) but was listed under neither Procedures nor Decisions. Template release v8.3.0 (project-harness PR #149, F-068) marks the generated cells from ready owner steps as well as from the record's cue (`effort.ownerKind`; planned or ready, prerequisites verified or closed); the record keeps its 💻 line and stays among the agent candidates. `tools/check-backlog.mjs`, `tools/backlog-queue.mjs` and `tools/solution.mjs` are byte copies of v8.3.0; `tools/work-items.mjs` takes the 8.2.0 to 8.3.0 changes; three BACKLOG-RULES sentences carried in this project's wording; ledger and recap rebuilt (F-005 under Procedures and Decisions; F-060, F-006 and F-062 under Procedures), no source record or task changed. Review: fresh-context mechanical reviewer (Haiku) on PR #349, no blocker: the three tools are byte copies of v8.3.0, the work-items changes match the release, and an independent script over 42 records and 203 task files found every Procedures and Decisions cell and the Require Human table as expected; its one should-fix (singular Decision left in BACKLOG-RULES) was checked and does not apply, the rules already say Decisions. Left open as before: `tools/work-items.mjs` still carries the unreleased template F-066 code (project-harness PR #139) and `.harness.json` names 8.1.0.

## 2026-11-13 — main `1340f92`

PRs #374–#382 merged with required CI green; scoped full-suite jobs skipped only for records-only plans. F-021-T02 closed from PR #381 CI 43496658350; F-021 remains open. Merged records already reconcile the other work.

## Archived Other changes (moved from BACKLOG.md on 2026-11-13)

**Harness v10.1.0 reconciliation, 2026-11-20** (moved here 2026-11-26 by the v10.21.4 reconciliation, [PR #797](https://github.com/voidbrain/nerv/pull/797)). Template F-085, asked from NERV on 2026-11-19: `tools/work-items.mjs` copied from v10.1.0; `docs/backlog/steps.md` and `docs/backlog/ordering.md` carried from the template diff v10.0.0..v10.1.0. Each open step now shows its Depends on and Unlocks steps in the steps table, and `check:work` warns on a blocker named only in prose. Its first run flagged B-068 → F-011 and F-012 → F-006; both are false positives (B-068's text says F-011 waits on B-068, and F-012's match is in 2026-11-13 history whose date format the warning does not split on; F-012-T03's prerequisite, F-006-T07, is closed), so nothing changed. [PR #575](https://github.com/voidbrain/nerv/pull/575).

**Harness v5.6.0 reconciliation (5.5.0 included), 2026-11-11 ([PR #277](https://github.com/voidbrain/nerv/pull/277)).** Template F-057 and F-058: `tools/work-items.mjs`, `tools/backlog-queue.mjs`, `tools/backlog-dependencies.mjs` and `tools/check-freshness.mjs` copied byte-identically from v5.6.0; the Linked prerequisites, Optional work queue, Optional upfront feature plans and Estimate calibration paragraphs of BACKLOG-RULES carried verbatim; CI clones the template at v5.6.0.

**Harness v5.4.0 and Gauntlet 0.7.1 reconciliation, 2026-11-11 ([PR #275](https://github.com/voidbrain/nerv/pull/275), superseded by [PR #277](https://github.com/voidbrain/nerv/pull/277)).** Template F-053–F-056: NERV adopts queue order and backlog totals; 158 open steps backfilled with `days` and `baselineDays`; Gauntlet pinned to 0.7.1.

**Harness v5.2.0 reconciliation, 2026-11-11 ([PR #272](https://github.com/voidbrain/nerv/pull/272)).** Template F-052: `.harness.json` `evaluations` declares Gauntlet (`node tools/gauntlet.mjs pending`).

**Upfront feature plans adopted, 2026-11-11 ([PR #271](https://github.com/voidbrain/nerv/pull/271)).** `workItems.featurePlans` enabled across 24 features.

**Harness v5.1.1 / v5.1.0 / v5.0.0 reconciliations, 2026-11-11 ([PR #267](https://github.com/voidbrain/nerv/pull/267), [PR #266](https://github.com/voidbrain/nerv/pull/266), [PR #263](https://github.com/voidbrain/nerv/pull/263)).** `.gitignore` worktree fix, reviewer definitions, Prettier + ESLint tooling enforcement (`check:tooling`), and reconciliation cadence rules.

**Formatter, 2026-11-11 ([PR #260](https://github.com/voidbrain/nerv/pull/260)).** Prettier 3.9.10 added for `src/`, `test/`, and `web/src`.

**Harness reconciliations & assessments, 2026-11-08 – 2026-11-11 ([PR #256](https://github.com/voidbrain/nerv/pull/256), [PR #255](https://github.com/voidbrain/nerv/pull/255), [PR #237](https://github.com/voidbrain/nerv/pull/237), [PR #231](https://github.com/voidbrain/nerv/pull/231), [PR #241](https://github.com/voidbrain/nerv/pull/241)).** Usage/allowance tooling (v4.8.0), F-005 initial plan (v4.7.0), task-context guide (v4.3.0), execution-boundary assessment, B-046 CI evidence, and external-project references.

**Harness v6.0.0 reconciliation, 2026-11-12.** Template F-059 (owner request): `tools/work-items.mjs`, `tools/check-backlog.mjs` and `tools/backlog-queue.mjs` copied byte-identically from v6.0.0; the Record and evidence requirements, Optional upfront feature plans and Optional work queue paragraphs of BACKLOG-RULES carried from the template diff v5.6.0..v6.0.0; CI clones the template at v6.0.0. Bugs and features are one `Work items` list (`{"records": "all"}`); each record's summary table now reads Status, Priority, Effort, Remaining, Depends on, Unlocks, Procedures, Decision. [PR #295](https://github.com/voidbrain/nerv/pull/295).

## 2026-11-13 — main `ee11385`

41 PRs (#332–#373) passed CI; full audit archived 11 closed records, cited #337, #339, #342–#345, and opened F-075 (evals), F-076 (main CI) and F-077 (alerts).

Full audit of 2026-11-13 ([report](../audits/2026-11-13-full.md)). `npm run ci:status` read all 41 PRs merged since `fbd5458`: every run green (`full-suite` skipped by scoped verification on #341, #342, #343, #345 and others). Archived as Closed 2026-11-13: B-042, B-050, B-052, B-053, B-055, F-025, F-042, F-045, F-046, F-052, F-074. Records that did not cite their PR: B-056 (#342), B-057 (#343), B-052 (#345), F-005 (#337 T23/T25, #339 T21), F-007 (#344 T06, next action moved to T01 or T07). F-051: two steps added (T06 EVA cage labels, T07 peer inspection scope). A full CI run on main was dispatched (run 43461834506).


## 2026-11-14 — main `a18ebb2`

PR #402 passed all required CI jobs and merged F-078-T03's 144-case Neo Tokyo-3 smoke campaign; the first Windows attempt had one transient temp-directory cleanup failure and its rerun passed unchanged.

## 2026-11-14 — main `dcab6b4`

PR #401 passed all five CI jobs and merged F-062-T06; its record and ledger updates were already included in that PR. This session advances F-078-T03 with the approved Neo Tokyo-3 smoke campaign.

## 2026-11-14 — main `ed203d4`

PR #400 passed CI (F-062-T03 closed); F-062-T06 (encrypted copies to Tabgha over the Kaji line) implemented in #401.

- CI read with `npm run ci:status -- 400`: plan, validate, windows, native-macos and full-suite green.
- Placed first among the 2026-11-14 entries, as CI's single-commit checkout keeps the first of a same-day tie until harness v8.14.0.

## 2026-11-14 — main `f5f435b`

9 PRs (#391–#399) passed CI; F-020-T01 closed; F-066, B-062 and B-063 closed and archived, F-062-T02 closed, F-062-T03 implemented in #400, F-005-T22 steps 1–2 passed on the VM; step 3 opened B-064.

- CI read with `npm run ci:status`: every run green (`full-suite` skipped by scoped verification on #391 and #393).
- F-062-T06 (copies to Tabgha over the Kaji line) split from F-062-T03; the owner agreed to the new Kaji message type (2026-11-14).
- The entry sits before the 7f826ba entry of the same day: CI checks out one commit, so the generator cannot order same-day entries by git ancestry there and keeps the first.

## 2026-11-14 — main `7f826ba`

17 PRs (#374–#390) passed CI; their records were updated in each PR (B-059 Implemented by #390). F-023 gets owner step F-023-T04 (paired Mac check, which had no step). Owner jobs case study: F-082–F-094 opened at P2; F-095 (long source files) opened.

- CI read with `npm run ci:status`: every run green, including #374 (full audit), #380 (owner decisions), #384 (B-060-T01) and #390 (B-059).
- F-023: T01–T03 closed with the record still awaiting the owner's paired-Mac procedure; that session is now its own step.
- [Owner jobs case study](../design/owner-jobs-case-study-2026-11-14.md): fourteen jobs mapped to owning records; thirteen new records F-082–F-094, placed on the roadmap.

## 2026-11-14 — main `1ec80b2`

#403 (F-078-T03 closed) merged; CI green, jobs skipped by scoped verification. Harness 8.14.2 reconciled from 8.11.0: rules load by trigger, quiet outputs, reconcile:draft, work:next, code:map.

- AGENTS.md keeps the always-on rules and project lines; Angular rules moved verbatim to `docs/agents/angular.md`; BACKLOG-RULES is an index over `docs/backlog/` (project text carried into documentation.md and review.md). All 9 AGENTS project lines and the BACKLOG-RULES project line kept.
- Copied tools and guides refreshed from v8.14.1 (18), new ones adopted (14); `.npmrc`, `.test-report.txt`, a CI rule-load step, and the quiet reporter on `npm test`. This reconcile is [#404](https://github.com/voidbrain/nerv/pull/404).

## 2026-11-14 — main `cfa31a9`

Harness 8.14.3 reconciled; rule load within every budget (owner decision): five NERV project lines moved verbatim to pull-requests.md and the BACKLOG-RULES index; always loaded 3,558 → 3,064.

- Moved: scoped verification and the review brief (AGENTS → `docs/agents/pull-requests.md`); the ledger and roadmap lines (AGENTS) and the 400-character header rule (`docs/backlog/review.md`) → `docs/BACKLOG-RULES.md`. Link targets adjusted for the new folders only.
- 8.14.3: `reconcile-draft` and `rule-load` (generated pages have no file budget); the re-estimation sentence in `docs/backlog/estimates.md`. This change is [#405](https://github.com/voidbrain/nerv/pull/405).

## 2026-11-14 — main `3a0e15c`

Re-estimated 33 open feature implementation steps from their current estimates to 0.75 h each (open agent work 71.25 → 85 h); `estimation.since` 2026-11-14.

- Evidence: since 2026-11-13 eleven steps closed at a median of 1.0x their current estimate; feature implementation (F-066-T01, F-066-T02, F-062-T03, F-044-T01) took 0.75–1 h where the 0.25x pass had set 0.25–1 h, while bug, evidence and small UI steps took 0.25–0.5 h. The freshness reminder (F-062-T03 at 0.33x) compared with the original baseline; against its re-estimate that step took 1.0x.
- Method (harness 8.14.3): start from each step's current estimate and revise only the steps that resemble the misses; never one ratio for all ([#406](https://github.com/voidbrain/nerv/pull/406)). Unchanged: owner, decision, plan, feasibility, campaign, report, evidence-closing, documentation and refactor steps, bug steps, and steps already at 0.75 h or more.

## 2026-11-14 — main `4a70cc2`

Record-level dependencies moved to steps (owner decision): F-021-T03 and F-027-T02 wait on F-049-T04 (EVA-03 isolation); F-056-T01 waits on F-021-T05 (all of F-021).

- F-050's row on F-048 dropped: F-048-T01–T03 are verified and no F-050 step does load-based forwarding. Rows on closed records (F-045, F-042) stay. [#407](https://github.com/voidbrain/nerv/pull/407)

## 2026-11-14 — main `f83b6a1`

Owner plan for FPV and cooking: F-008 rescoped to batteries inside NERV (T05–T12; the app-adapter steps T01–T04 superseded); new F-098 fleet diary, F-099 build knowledge, F-100 blackbox, F-101 sharing; F-083 gains T05–T09.

- Requirements, proposed defaults for the owner's decisions and the sharing options: [design note](../design/fpv-and-cooking-plan-2026-11-14.md). Implementation steps at 0.75 h (harness 8.14.3); feasibility first for F-099 and F-100.

## 2026-11-14 — main `4bf3d35`

Owner follow-ups: B-065 (a revoked base drawn on the map as offline), F-102 (scheduled automatic updates with advance notice), F-083-T10 (recipe photos), F-008 unparked to P2.


## 2026-11-14 — main `dfb0b84`

PRs #410–#413 passed CI (B-054, B-060, B-061, B-064 closed & archived); B-066 opened for owner decision on worker-link IPC decoupling ([#414](https://github.com/voidbrain/nerv/pull/414)).

- `npm run ci:status` read PRs #408–#413: #408 (CI 43619602075) and #409 (CI 43620729177) already reconciled above; #410 (CI 43622463226, B-054), #411 (CI 43622889287, B-060-T02), #412 (CI 43622417765, B-061) and #413 (CI 43622666273, B-064) passed plan, validate, native-macos, windows and full-suite.
- B-060 closed per owner instruction with root-cause decoupling of `src/worker-link.ts` frame verification from per-frame `nervous` SQLite IPC opened as B-066 (`B-066-T01` decision in `docs/decisions/worker-heartbeat-liveness.md`, `B-066-T02` implementation).

## 2026-11-15 — main `49a9d88`

PRs #414–#426 merged on green CI and their owning records are current. Harness 8.15.0 and Gauntlet 0.9.0 reconciled; the new focused packs remain pending under F-078-T08, and F-097 retains the seven source-changed system reruns. This update is PR #427.

## 2026-11-15 — main `fe91bc4`

PRs #427–#450 reconciled on green CI: nine records closed and archived, F-095 and F-048 get new steps. Harness 8.16.0 reconciled; 16 steps re-estimated; F-103 and F-104 opened. F-097 retains the seven system reruns. This update is PR #451.

Closed: F-020, F-044, F-050, F-054, F-064, F-065, F-077, F-080, F-096 (six PRs skipped only the optional full suite). F-095-T06: cli.ts, runtime.ts and server.ts still over 1,000 lines. F-048-T04: the owner extension had no step. 8.16.0: Who cell of implemented steps and the done steps table; F-005-T15 names its owner procedure. Re-estimation (owner-approved): 16 product steps to 0.5 h from the calibration. F-103: service health and link load between bases; F-104: architecture and token cost compared with outside systems.

## 2026-11-15 — main `abe2f3b6`

PRs #451–#455 merged with green CI (reconcile 8.16.0, B-067, F-006-T04/T05, eight owner decisions, B-068). Harness 8.17.0 reconciled: `check:freshness` empty-backlog/roadmap check, `work-usage` suggested pauses, and `feature-plans.md`.

## 2026-11-19 — main `16bfcc0f`

PRs #531–#540 merged with green CI. Closed B-090; B-094-T02, B-086-T01/T02, F-110-T02 and five expensive reruns closed. F-005-T29 updates on NERV-01 and NERV-03. B-086-T04 from review; B-098 opened.

## 2026-11-19 — main `f66efbcc`

PRs #541–#545 merged with green CI (#545 after Windows reruns: B-066 worker-link, then a Dummy Plug timeout). Closed B-098; B-086-T04 and F-008-T10 closed. B-094-T03 merged, waits on the owner's live check. F-021-T03 implemented.

## 2026-11-19 — main `3cc599a`

PRs #546 and #547 merged with green CI (#546 after a Windows rerun, B-066 worker-link). F-021-T03 closed. F-016-T03 stays for its open follow-up PR #548, which edits the same record. B-099 opened (EVA-03 orphan escape) and implemented; F-049-T05 narrowed and implemented, F-049-T13 opened.

## 2026-11-19 — main `f7e7a43f`

PRs #548 and #549 merged with green CI. F-016-T03 (#546) and F-016-T13 (#548) are left to the open F-016-T14 work, which holds that record; F-049-T05 and B-099-T01 closed. F-049-T06 implemented.

#549 had a fresh-context review: EVA-03 process containment is best effort; B-099-T02 for a dedicated job user. An earlier #549 run failed `test/evaluation.browser.mjs` once (axe `color-contrast` on the waiting flow, a surface #549 does not touch); it passed on the next push. A second occurrence opens a B- record.

## 2026-11-19 — main `161f32d4`

PRs #550 and #551 merged with green CI. F-049-T06 closed; F-016-T14 left to the F-016 work that holds that record. F-049-T13 implemented; B-100 opened.

## 2026-11-19 — main `a5d88c65`

PR #552 merged with green CI. F-016-T03, F-016-T13, F-016-T14 and F-016-T15 closed (#546, #548, #550, #552). F-049-T13 implemented after a fresh-context review.

## 2026-11-19 — main `fc53e05c`

PR #553 merged with green CI after two reruns (GitHub had no macOS runner; nothing ran). F-049-T13 closed. F-021-T04 implemented.

## 2026-11-19 — main `09c8579c`

PRs #554–#556 merged with green CI. F-008-T11, F-016-T04 and F-021-T04 closed. F-049-T07 narrowed and implemented; F-049-T14 opened.

Reruns: #554's Windows test step hit its 18-minute limit once (no test failed); #556 and #553 waited on GitHub macOS capacity.

## 2026-11-19 — main `1bc73812`

PR #557 merged with green CI. B-091-T01 waits on its live check on Tabgha. F-049-T07 reviewed and fixed in PR #558.

## 2026-11-19 — main `37e0a248`

PR #559 merged with green CI: B-101-T01 waits to be seen on NERV-01's dashboard (#558 and #561 are reconciled in #565). #560 (B-100-T01) closed unmerged. F-021-T05 implemented.

## 2026-11-20 — PR #610 (harness PR conventions)

Reconciled `docs/agents/pull-requests.md` from `voidbrain/project-harness#224` in [PR #610](https://github.com/voidbrain/nerv/pull/610) (PR title backlog ID and agent signature rules); fresh-context review passed with no findings.

## 2026-11-21 — main `ed872cc`

PRs #598–#614 merged green. Automated steps closed; #610 is harness maintenance recorded above. Pending Gauntlet cases remain under F-078-T08, B-086-T05 and F-115-T02. Reconciliation: [PR #615](https://github.com/voidbrain/nerv/pull/615).

## 2026-11-21 — main `404f8ff`

PRs #615–#620 merged green. #615 was reconciliation-only; B-105, F-111 and F-056 are current. #617 records F-005/B-091 recovery; #620 merged the fixes, with Tabgha verification pending. Reconciliation: [PR #622](https://github.com/voidbrain/nerv/pull/622).

## 2026-11-23 — main `57fac5a8`

PRs #660–#663 merged green (#660 archive, #661 WorkerLink/model.infer, #662 F-006-T11/FPVBuddy, #663 Italian fleet intent). Reconciled harness v10.3.0 and closed F-006-T15 plus 7 verified tasks in [PR #664](https://github.com/voidbrain/nerv/pull/664).

## 2026-11-23 — main `5438e2ae`

PRs #664–#672 merged green (#664 reconciliation, #665–#667 dashboard fixes for B-107, #668 backlog closures, #669–#671 F-117-T01 install folder, #672 B-108 updater). Reconciled with F-093-T03 in its PR.

## 2026-11-23 — main `2c1c5785`

PRs #673, #675 and #678 merged green (#673 B-108 updater fetch precheck, #675 F-093-T03 shared desktop adapter, #678 F-113-T02 subject index). Reconciled with F-093-T05 in its PR.

## 2026-11-23 — main `9ab9139f`

PRs #680 and #683 merged green (#680 B-110 Update now placement, #683 F-093-T05 macOS desktop driver). Reconciled with F-089-T04 in its PR.

## 2026-11-23 — main `b07508c8`

PRs #681 and #686 merged green (#681 B-111 health samples in serve, #686 F-089-T04 Chrome DevTools browser driver). Reconciled with F-094-T02 in its PR.
## 2026-11-23 — harness v10.4.0 ([PR #689](https://github.com/voidbrain/nerv/pull/689))

Reconciled harness v10.4.0 (template F-088, owner decision for every project): agents land their PRs through the landing queue, one at a time with at most two in CI (`AGENTS.md` "On its own", `docs/agents/parallel-work.md` "Landing queue", `docs/agents/claims.md`); copied `tools/check-rules.mjs` (v10.3.1, B-048 glob escaping). Enabled the periodic skill discovery review (`reviews.skills.days` 30, owner request); its first run becomes a record in this backlog. Nothing skipped.

## 2026-11-24 — harness v10.7.0 ([PR #696](https://github.com/voidbrain/nerv/pull/696))

Reconciled harness v10.7.0 from v10.4.0 (owner approved 2026-11-24). 10.5.0 (template F-090): `AGENTS.md` re-adapted to the lean template, with the safety block and every project line kept; the Documentation section moved to `docs/backlog/documentation.md` "Top-level documents" (NERV's `docs/guides/` example kept as a project line); copied `docs/agents/work-usage.md`. 10.6.0 (F-089): copied `docs/agents/skills.md`. 10.6.1 (B-049): copied `tools/friction.mjs` and `docs/agents/rule-review.md`, so friction samples now land in the primary checkout. 10.7.0 (F-091): copied `tools/work-items.mjs`, reconciled `docs/backlog/closure.md` and added `npm run work:close`. No new required settings. Nothing skipped.

## 2026-11-24 — main `1cf531c`

PRs #674–#719 (40) merged on green CI; reconciled in PR #723: 23 steps closed, B-109, B-114, B-116, B-117, F-100 and F-119 archived, B-126 and B-127 opened. Windows test reruns continue (B-066, B-076, B-126).

Reconciled in [PR #723](https://github.com/voidbrain/nerv/pull/723), excluding the records still changed by open PRs (F-016, B-121, B-124, B-125 in #721; F-121 in #722; B-123 in #720). `npm run ci:status` for all 40: every merged run green; #692, #697, #709, #711 and #712 are docs-only (full suite skipped). Flake history read from the failed attempts of 2026-11-23/24 before closing anything. Closed steps: B-076-T03, B-109-T01, B-114-T01, B-116-T01, B-117-T01, B-122-T01, F-006-T12, F-006-T23–T27, F-094-T02, F-098-T05, F-098-T06, F-100-T04, F-113-T02, F-117-T02, F-118-T01, F-118-T02, F-118-T03, F-118-T05, F-119-T01. Kept open for a live or owner check: B-108 and B-122-T02 (Update now on NERV-01), F-089-T04 and F-090-T04 (live binding, closes with F-089-T03 and F-090-T03, whose procedure pages are still to write), B-110, B-111, B-112, B-113, B-119 (F-006-T29), B-120 (F-016-T09), F-006-T28, F-087-T04, F-093-T03, F-094-T04, F-098-T04, F-099-T04, F-117-T05, F-118-T04. Not verified: B-066, B-076-T01 and B-118 (Windows reruns on 2026-11-24). New: B-126 (`pilot-model.test.ts` on Windows, three runs), B-127 (F-118-T02 browser test under load). Evidence moved to `docs/archive/evidence-2026.md`: F-006, B-118, B-066, F-098, F-118. Estimate drift (`node tools/work-items.mjs calibrate`): overall median 0.94x over 38 closed steps (bug 1.0x, feature 0.85x), within range; outliers B-074-T01 0.25x, B-117-T01 0.17x, F-006-T14 0.33x, F-006-T25 0.33x, F-016-T05 0.33x, F-119-T01 0.25x, all faster than baseline on steps whose estimate had already been revised or whose kind has no open look-alike; no open estimate changed; `workItems.estimation.since` set to 2026-11-24. #696 (harness v10.7.0) has its own entry above.

## 2026-11-24 — harness v10.9.0 ([PR #727](https://github.com/voidbrain/nerv/pull/727))

Reconciled harness v10.9.0 from v10.7.0 (template backlog empty; template `bb3bc58`, tag v10.9.0). 10.8.0 (template F-093, procedures fit their budget): copied `docs/agents/skills.md`, `procedures.md` and `work-usage.md`, added the copied children `skills-discovery.md` and `work-usage-launch.md`; added the adapted children `docs/backlog/human-action.md` and `ledger-header.md` and carried the template diff into `BACKLOG-RULES.md`, `records.md`, `estimates.md` and `review.md` (the moved bullets held no project lines; the NERV section of BACKLOG-RULES is unchanged); the AGENTS job-usage row names the launch child; new files registered in `.harness.json` `copied`, `adapted` and `maintenance.inputs`. 10.8.1 (B-050) and 10.9.0 (F-094): copied `tools/work-items.mjs`, added `npm run work:pr`, carried the `work:pr` sentence into `docs/agents/pull-requests.md` (its NERV section unchanged) and review step 7. No new required settings. Nothing skipped.

## 2026-11-25 — main `774a08f`

PRs #720–#730 (11) merged on green CI (#727, harness v10.9.0, has its own entry); reconciled in PR #736: 14 steps closed, B-121 and F-115 archived, B-133 opened, F-016 and F-121 evidence archived. Open PRs #731–#735 not reconciled.

Reconciled in [PR #736](https://github.com/voidbrain/nerv/pull/736), excluding the records changed by open PRs (B-129, B-130 in #731; F-006, B-119, B-131 in #732 and #735; F-089 in #733; B-124 in #734). `npm run ci:status` for all 11: every merged run green; #723, #724, #728 and #730 are docs-only (full suite skipped). Flake history read from every failed attempt on the merged branches before closing anything (jobs 138686221613, 138694223651, 138724380031, 138768438517, 138799244220). Closed steps: B-121-T01, B-121-T02, B-123-T01, B-128-T01, F-004-T08, F-016-T07, F-016-T08, F-016-T16 to F-016-T20, F-121-T01, F-121-T02. Closed records: B-121 (P1; every Check item automated, Review: #721's four fresh-context design reviews), F-115 (coordinator gap review: both steps closed, `test/cli-help.test.ts` 4/4 at `774a08f`). Kept open for an owner check, each with a copy-paste page: B-123-T02 (Update now shows the updater's status, `docs/acceptance/b123-update-status.md`), B-128-T02 (scan the Settings QR, `docs/acceptance/b128-pairing-qr-tailnet.md`), F-004-T06 (phone push, now the owner's turn); F-016-T09 waits for B-124-T01. Kept Implemented: F-121-T04, whose own cache-probe test failed once on Windows on the PR head (698 ms against 300 ms): new B-133, and F-121-T03 waits for it. Flakes added: B-066 (three worker-link timeouts, #721), B-076 (runtime-load and isolation, #727), B-126 (telegram and watch-runtime "nervous process not ready", #721: the cause is shared). Evidence moved to `docs/archive/evidence-2026.md`: F-016, F-121. Estimate drift (`node tools/work-items.mjs calibrate`, since 2026-11-24): median 1.17x over 11 closed steps, not due; no open estimate changed. Harness v10.10.0 is out and not reconciled: the template backlog is not empty.

## 2026-11-25 — main `9d0e80f`

PRs #731–#745 (15) merged on green CI; reconciled in PR #750: B-119, B-124, B-126, B-131 and B-132 closed, F-089-T06 closed, B-136 and B-137 opened. Open PRs #746–#749 not reconciled.

Reconciled in [PR #750](https://github.com/voidbrain/nerv/pull/750), excluding the records changed by open PRs (F-123 in #746, F-122 in #747, F-125 in #748, F-120 in #749). `npm run ci:status` for all 15: every merged run green; #736, #743 and #744 are docs-only (full suite skipped). F-021 (#743) and B-082 (#744) were closed and archived in their own PRs. Closed: B-119 (live P3 probes over 15 s, F-006-T29), B-131 (fix #735, live F-006-T31 check in #738), B-126 (fix #739; five Windows `npm test` runs since 07:53Z on heads with the fix, first attempt, no "database is locked": 45572380286, 45573197048, 45577116814, 45580660697, 45589471622; main pushes skip the Windows suite), B-132 (#733, every Check automated), B-124 (P1; #734, every Check automated; Review: #734 review and re-check, findings fixed in the PR), and step F-089-T06 (#733). Implemented, waiting: B-118 (after B-118-T04, #741, four Windows runs of 352–506 s against a median of about 700 s before; one more needed), B-125 (#740; NERV-01 on `2627d483` and NERV-02 on `1c407fb8` use the bound-reply format; NERV-03 offline for 3 days, must update when back: [page](../acceptance/b125-nerv03-update.md)), B-091 (#742; a fenced stop on Tabgha once it is on `2627d483`), B-135 (#745), B-129 and B-130 (#731), B-134 (#737), each with its owner check. F-006-T30 closed and F-006-T31 implemented in #738. Flakes added: B-076 (`runtime-load.test.ts:11` 20 s timeout in run 45539534019, `brief.test.ts:158` in run 45553326990, both distinct from B-126), B-133 (`print-transfer.test.ts:476` "answered in 331 ms", run 45553326990). F-098-T04 owner run: the fleet on NERV-01 is empty (0 drones since 2026-11-19), so the owner registers the drone and reruns ([page](../acceptance/f098-t04-fleet-crash-live.md)); not a NERV defect. New: B-136 (every `nerv chat` first gets an "(invalid reply)"), B-137 (fleet chat reads a drone's model and version as part categories). B-124's closure makes F-016-T09 (two-device relocation, with B-120's live check) the owner's turn: owner page written ([page](../acceptance/f016-t09-two-device-relocation.md)). Evidence moved to `docs/archive/evidence-2026.md`: B-118, B-091, B-076, F-016. Harness v10.17.0 is out and not reconciled here.

## 2026-11-25 — main `9db5bf8`

PRs #746–#753 and #755 (9) merged on green CI; reconciled in PR #758: F-120-T01, F-122-T01, F-123-T01 and F-125-T01 closed, F-128 opened (F-084 gap). B-126 stays Investigate. Open PRs #754, #756 and #757 not reconciled.

Reconciled in [PR #758](https://github.com/voidbrain/nerv/pull/758), excluding the records changed by open PRs (F-127 in #754, B-139 in #756); #757 (B-126-T03) opened during this reconcile, so B-126 gets evidence only. `npm run ci:status` for all 9: every merged run green; #747, #748, #750, #751 and #752 are docs-only (Windows suite skipped). #750 and #751 are records-only and their changes need no reconcile. Closed steps: F-120-T01 (#752, the coverage review), F-122-T01 (#747, the design; F-122 keeps its four 🧑 owner questions), F-123-T01 (#746, `test/mcp-remote.test.ts`; F-123-T02 is the owner's), F-125-T01 (#753, harness v10.21.1). No record closed. Kept Implemented: F-120-T03 (#749 pins gauntlet-protocol 0.11.1; 54 pending cases wait for the owner-approved run), B-126-T02 (#755, diagnostics; B-126-T03 waits for a failure with the new message). Flake history read from every failed attempt: B-126 (#746 run 45602256057 attempt 1: four "nervous process not ready", before the diagnostics; #754 run 45632224825 already in the record), B-076 (`one-channel.test.ts:180` on Linux, #749 run 45615770730; `runtime-load.test.ts:11` on #746 and #754 attempt 2; `root-migration.test.ts:192` ×4 on #746; `node-bootstrap-execution.test.ts:216` on #754 attempt 3), B-066 (three worker-link 30 s timeouts, #749 run 45618960815 attempt 1). B-118: six first-attempt Windows runs within 12 minutes since #741, but #746 and #749 needed test reruns, so two clean of five. macOS: `native-macos` cancelled with no runner acquired on #752 (run 45622970251 attempt 1) and #755 (run 45640302693 attempt 1), and CodeQL `Analyze (swift)` on #754 (run 45644029795); B-139 (open PR #756) covers it. New: F-128, the F-084 closure check's instruction-load admission and step handoffs (owner approved, from the F-120-T01 finding). The rule tying a closed feature to a Gauntlet case is not placed: the owner's decision is open.

## 2026-11-26 — main `3647998`

PRs #754, #756, #757, #759–#777 (21) merged on green CI; reconciled in PR #779: B-125, B-126, B-139 and F-127 closed, 12 steps closed, F-130-T18 planned (Angular 22.3 and @voidbrain/bricks). B-118 has seven clean runs, not consecutive.

Reconciled in [PR #779](https://github.com/voidbrain/nerv/pull/779). `npm run ci:status` for all 21: every merged run green; #770 and #772–#776 are docs-only (Windows, macOS and the full suite skipped, B-139). Closed records: B-125 (NERV-03 Calvary updated 2026-11-25 ~17:30 CET from `9613f0df` to `eff68a3a` by hand, since that revision predates `nerv update` (#693): service stop, database backup, detached `origin/main`, `npm ci`, build, start; doctor skew false; `kaji list` on NERV-01 and NERV-03 shows all three enrolled; the [page](../acceptance/b125-nerv03-update.md) now documents that path), B-126 (five full-suite Windows `npm test` runs with #767, each Windows job passing on its first attempt, with no "nervous process not ready" and no start-up watch line; evidence before #758 moved to `docs/archive/evidence-2026.md`), B-139 (P1; CodeQL default setup `not-configured`, docs-only PRs skip both OS jobs; independent review before merging, per the pull-request rules), F-127 (`check:conventions` reads `web/src` and `src`, 194 files). Closed steps: F-004-T09, F-124-T01, F-124-T03, F-126-T01, F-130-T01, F-130-T15 and B-139-T02, besides the closed records' own. Verified steps: B-137-T01 and B-138-T01; their live check is the F-098-T04 rerun, which now depends on both and is the owner's once NERV-01 runs a main with #762 and #764 (page step 0). Kept Implemented with an owner or live check: B-140, B-141, B-142, B-143, B-144, B-145, B-146, F-125-T02 (seven of about ten PRs logged, no view incident). F-131-T03 depends on fpvbuddy:F-011-T03 and fpvbuddy:F-011-T05 (Show warehouse and Show drones); no default ships disabled. F-004-T10 is the owner's turn. Flakes added from every failed attempt: B-066 (worker-link admission and heartbeat timeouts on #760, #762, #763, #764 and #777's earlier head, including the 2026-11-25 note's `worker-link-admission.test.ts:201`, run 45677154639); B-076 none new (the notes' entries were already recorded in #758); B-118: five more full Windows runs of 347–435 s on the first attempt, seven clean since #741 but runs with reruns in between, so an independent review decides. Evidence moved to `docs/archive/evidence-2026.md`: B-126, B-118, F-098, F-004, F-125. Still over the record budget: F-130 (current inventory and plan) and F-125 (the incident log), F-004 by about 30 tokens.

## 2026-11-26 — main `ec3fe38`

PRs #778–#798 (21) merged on green CI; #791 passed on a rerun (two B-076 flakes). Reconciled in PR #799: B-127, B-133 and B-150 closed; B-136, B-148, B-149 and F-133 merged and waiting on their owner or live checks. Harness on v10.21.4 (#797).

Reconciled in [PR #799](https://github.com/voidbrain/nerv/pull/799). `npm run ci:status` for all 21: every merged run green; docs-only PRs (#779–#781, #783, #784, #787, #789, #790, #792, #794) skipped Windows, macOS and the full suite. Only #791 needed a second attempt ([run 45776271597](https://github.com/voidbrain/nerv/actions/runs/45776271597)): Windows `process-client.test.ts:172` and Linux `headless.integration.ts:32`, both added to B-076. Closed: B-127 (#793; the cause was `test/gauntlet.test.mjs` moving the shared `dist/web/browser`, not load), B-133 (five first-attempt Windows runs after #788: #793, #795, #796, #797, #798), B-150 (#796; Windows passes on #796, #797 and #798). Updated: B-136 (#778 merged; the NERV-01 check remains), B-148 (#782 merged; owner step B-148-T03 now carries the Procedure cue), B-149 (#785) and F-133 (#786) wait on the owner's phone checks. #780 (F-120 docs) is named in no record; F-120, F-006 and B-118 (#791, #794, #795, #798) were recorded by their own PRs and are left as they are.
Closed B-137 and B-138 in [PR #804](https://github.com/voidbrain/nerv/pull/804) on their CI evidence ([#764](https://github.com/voidbrain/nerv/pull/764), [#762](https://github.com/voidbrain/nerv/pull/762)) by owner decision in chat 2026-11-26; their only live check, the F-098-T04 rerun, was cancelled in [#802](https://github.com/voidbrain/nerv/pull/802).

## 2026-11-26 — main `60bd396`

PRs #799–#802 merged on green CI; reconciled in #806 (F-134-T02, full audit): B-151 and F-134-T01 closed; B-152 and B-153 opened.

#804 recorded its own closures (B-137, B-138); F-120 (#800) is left to its open PR #803; #799 was the previous reconciliation.

`npm run ci:status` for all four: every merged run green; #799, #800 and #802 are docs-only (Windows, macOS and the full suite skipped, B-139); #801 passed all five jobs. The same PR records the 2026-11-26 full audit and opens B-152 and B-153.

## 2026-11-26 — main `6847226`

PR #806 (full audit) merged on green CI, all five jobs; F-134 closed in [#807](https://github.com/voidbrain/nerv/pull/807) (F-134-T01 #802, F-134-T02 #806). B-152 and B-153 stay open.

## 2026-11-26 — main `0c9bfe9`

PRs #803, #805 and #807–#819 (15) merged on green CI. Closed B-157, B-158 and B-159 (B-152, B-153, B-165, F-134 and F-120-T04/T07 closed in their PRs) and 9 steps; reconciled harness v10.24.0 (F-125-T03) and calibrated live-campaign estimates (`since` 2026-11-26).

`npm run ci:status` for all 15: every merged run green; #807, #810, #811, #814, #815 and #819 are docs-only (Windows, macOS and full-suite skipped, B-139); #803, #805, #808, #809, #812, #813, #816, #817 and #818 passed their selected OS and full-suite jobs on the first attempt (no new flake). #807 closed F-134 on #806's green CI; #814 closed B-152; #819 closed B-153 and B-165; #815 opened F-135–F-141, B-161–B-166 and F-125-T03. Closed records here: B-157 (#805, run 45801615629: `native-macos` ran 64 macOS-only Node tests with 0 skipped, catching and fixing B-099's macOS 15 staging rename), B-158 (#809, run 45804069260), B-159 (#811, #813, run 45806519489). Closed steps: B-154-T01/T02 (#816, run 45808453265; B-154-T03 open), B-155-T01/T02 (#812, run 45806056526; B-155-T03 open), B-156-T01 (#805; B-156-T02 waits for the 2026-11-30 scheduled run), F-086-T05 (#808, run 45804293106; F-086-T04 is the owner's turn), F-092-T05 (#817, run 45814589972; F-092-T04 is the owner's turn), F-125-T02 (all 50 merges #763–#819 published on `backlog-views` through `c1e91229` with zero view incidents; F-125-T02 switch prose moved to `docs/archive/evidence-2026.md`). Estimate drift (`node tools/work-items.mjs calibrate`, `F-120-T04` 4.5x outlier vs 1.0x overall median over 25 steps): live-model campaign steps F-113-T03 (1 → 1.5 h) and F-126-T02 (2 → 2.5 h) re-estimated; `workItems.estimation.since` set to `2026-11-26`. Harness v10.24.0 reconciled (F-125-T03).

## 2026-11-26 — main `661ebdd8`

PR #824 reconciles the harness to v10.24.1 (from 10.24.0); the owner authorised it in chat on 2026-11-26 ("ok to all") although the template backlog is not empty (F-125-T03, #823). CI pending at this entry.

## 2026-11-26 — hidden-code sweep, NERV follow-up

Owner decision in chat 2026-11-26 on the hidden-code sweep (coordinator `docs/reviews/2026-11-26-hidden-code.md`): "3 ok". The sweep's nerv findings (undocumented `NERV_TELEGRAM_API`, `NERV_PORT`/`NODO_PORT`, the verification-tool variables and the test-only `ajv-formats` packages) are documented in `docs/INSTALL.md`, "Environment variables" ([PR #827](https://github.com/voidbrain/nerv/pull/827)).

## 2026-11-26 — harness v10.24.2

PR #828 reconciles the harness to v10.24.2 (from 10.24.1; project-harness B-129). The owner approved on 2026-11-26 ("yep") that coordinator-only harness files are not copied into ordinary projects: `docs/agents/solution-dashboard.md`, `docs/agents/solution-refresh.md`, `docs/agents/solution-gaps.md` and `tools/solution.mjs` (no npm script ran it) are deleted and dropped from `.harness.json` `copied`; the procedures table and `solution-profile.md` name them as coordinator paths; AGENTS.md's solution-profile row no longer says "(refresh inside)". CI pending at this entry.

## 2026-11-26 — coordinator references

PR [#830](https://github.com/voidbrain/nerv/pull/830) renames `solution:ID` references to `coordinator:ID` in records and tasks (owner decision 2026-11-26, coordinator:F-020). References only.

## 2026-11-26 — main `89d6791`

PRs #825, #824, #826, #827, #828, #829, #830, #832, #831, #833 merged on green CI. #825: F-142, F-143; #826: F-144; #829: B-167, F-120; #832: F-145, F-146; #831, #833: B-167 (closed); #824, #827, #828, #830: no record.

## 2026-11-26 — main `40615c4`

PRs #835, #834, #836 and #837 merged on green CI (#835, #836, #837 docs-only: F-147, B-169, F-123 closed; #834 all five jobs after one Windows B-076 rerun, B-168 closed after fresh-context review). Closed F-125 (#820–#828 green) and reconciled harness v10.24.3.

## 2026-11-27 — main `b02b82b`

PRs #838–#861 (24) merged on green CI; #854 and #856 after one Windows B-076 failure each. Closed B-171; 23 steps closed on green CI. B-175-T04 step 2 failed: B-175-T08. Owner checks open: B-170-T06, B-172-T03, B-176-T04, B-177-T03, F-006-T35.

## 2026-11-27 — main `a1646b6`

PRs #864, #865, #863, #866 and #862 merged on green CI. #866 closed archived B-176 after the owner's check; #862 fixed B-178. Reconcile draft reported #866 as unnamed because its record was already archived.

## 2026-11-27 — main `f50f48a`

PR #867 merged on green CI; its changes are recorded in F-120, F-126, F-146, F-149 and F-153. It added the Grover dose skill and owner-approved model steps; no model ran for the PR.

## 2026-12-01 — harness v10.26.0

PR [#897](https://github.com/voidbrain/nerv/pull/897) reconciles `project-harness` to v10.26.0 (from v10.24.3: optional step `runner` field in work-items/parallel-work/steps, `behaviour.mjs` B-127, `solution-profile.md` F-110) and sets `template.path` to `../project-harness`.

## 2026-12-02 — main `163855a`

Reconciliation PR: [#915](https://github.com/voidbrain/nerv/pull/915).

PRs #868–#911 (41) merged on green CI. Closed B-181, B-186, B-188, F-162; B-180 owner check formalised (T02). Opened B-190 (/full update-prompt gap). #890 closed F-060 (archived); #897 harness v10.26.0 (log 2026-12-01); #907 F-090, #909 F-156 (own PRs). Open: #902 F-150, #903 B-185, #910 B-189.

## 2026-12-03 — main `7770d1f1`

Reconciliation PR: [#957](https://github.com/voidbrain/nerv/pull/957).

PRs #902–#956 (48) merged; 47 on green CI at merge, #903 green on its rerun (run 46775420948; the first run was superseded). #921 is a Dependabot bump of cross-spawn (lock file only): no record. Closed records: B-185 (#903), B-191 (#924), B-198 (#944, #952; later Windows runs #954–#956 passed without the flake). Closed steps on green CI with automated acceptance: B-192-T01 (#928), B-193-T01 (#934), B-196-T01 (#939), B-199-T01 and B-200-T01 (#954), F-130-T18 (#919), F-154-T01 and F-155-T01 (#916). Owner re-checks added: B-192-T02 and B-196-T02 (one reorder from the Order tab), B-193-T02, B-199-T02, B-200-T02. Kept implemented: UI, live-model and live-wiring steps that wait on an owner check (F-090, F-149, F-150, F-152, F-154–F-156, F-159, F-160, F-164, B-194, B-195, B-197), and B-076 (CI flake history).

## 2026-12-03 — harness v10.27.0

PR [#968](https://github.com/voidbrain/nerv/pull/968) reconciles `project-harness` to v10.27.0 (from v10.26.0: optional step `areas` field in work-items/parallel-work/steps). One-time owner exception (🚦 Coordinator:F-035-T01): reconciled although the harness backlog is not empty; 10.27.1 and 11.0.0 skipped.

## 2026-12-03 — areas (🚦 Coordinator:F-035-T03)

PR [#969](https://github.com/voidbrain/nerv/pull/969) adds `docs/areas.json` (this project's ordered area list) and tags every open step with its record's area. Owner decision 2026-12-03; the owner confirms the lists in 🚦 Coordinator:F-035-T04.
- 2026-12-03: owner ("go with all", coordinator:F-035-T05): docs/ROADMAP.md moved to [docs/archive/roadmap-2026.md](roadmap-2026.md); the milestones' scope and acceptance moved into docs/areas.json; tools/roadmap-status.mjs, its test, `roadmap:status`, `check:roadmap` and the roadmap impact row removed. Left for the harness: the copied docs/backlog/documentation.md, docs/backlog/ordering.md and tools/check-freshness.mjs still name docs/ROADMAP.md (project-harness:F-107-T05).

## 2026-12-04 — main `34f45d8`

Reconciliation PR: [#999](https://github.com/voidbrain/nerv/pull/999). PRs #957–#998 (41) merged with no failing check; B-205 closed; B-201, B-203 and F-164 code steps wait on owner visual checks.

Code: B-201-T01 (#981), B-203-T01 (#982), F-164-T07 (#966), F-164-T15 (#978), F-164-T24 (#970) stay Implemented pending owner visual checks; B-205 closed (#995, #997); F-149 bricks bumps (#971, #988); harness v10.27.0 (#968). The rest are planning docs named in their titles' records (F-164, F-170, F-173–F-176, F-126, F-090, F-004, 🚦 Coordinator:F-035). Harness 10.27.1 and 11.0.0 skipped: template backlog open, not an agent-speed release.

## 2026-12-05 — main `7358c3a`

Reconciled in the F-169-T05 PR. PRs #989, #1000–#1064 (65) merged with no failing check; Implemented steps stay open for their checks; harness 11.1.0 skipped (template backlog open).

Each PR names itself in its step's `prs` (the draft's "no record" lines read only record files). Code: F-164 Workshop steps (T17–T19, T23, T25–T36, T59), F-166-T02/T03/T06 Summary tab, F-169-T01/T02 search and notes, bug fixes B-204, B-206, B-207, B-209, B-212, B-214–B-218, B-220, B-076-T07. The rest are planning docs. Harness 11.1.0 is not an agent-speed release.

## 2026-12-05 — main `01357c9`

Reconciled in the F-164-T73 PR. PRs #1065–#1100 (35) merged with no failing check; #1065 is named in F-164-T12's step. Implemented steps stay open for their checks; harness 12.0.0 not reconciled here.

## 2026-12-06 — main `aab2155`

Reconciled in the B-227-T01 PR. PRs #1102–#1145 (43) merged with no failing check, each named in its records (F-164, F-166, F-169, F-178, B-221, B-223–B-225, B-233–B-240). Implemented steps stay open for their checks; harness 12.0.0 not reconciled here.

## 2026-12-08 — main `f142056`

Reconciled in #1254. PRs #1146–#1253 (106) merged with no failing check, each named in a record or a step's prs. Implemented steps stay open for their checks; harness 12.2.2 adopted (F-184-T12, F-184-T02).

Records: F-004, F-005, F-083, F-089, F-090, F-093, F-101, F-102, F-120, F-126, F-129, F-130, F-133, F-141, F-146, F-149, F-151–F-156, F-159, F-161, F-163, F-164, F-166–F-171, F-173–F-176, F-180–F-184; B-076, B-108, B-149, B-178–B-180, B-184, B-190, B-195, B-201, B-204, B-206, B-215, B-219, B-221, B-227–B-231, B-234, B-240–B-264. #1218, #1221, #1225–#1229, #1233, #1240, #1243 and #1253 are named only in step files (`prs`), which `npm run reconcile:draft` does not read (project-harness:B-144).

## 2026-12-09 — merge train #1355

Merge train #1355 (owner 2026-12-09: "merge train ok"): records-only PRs #1293, #1307, #1321, #1339, #1340, #1342, #1343, #1348, #1353 and #1354, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1358

Merge train #1358 (owner 2026-12-09: "merge train ok"): #1310, #1316, #1333, #1345, #1346, #1357, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.
## 2026-12-09 — merge train #1356

Merge train #1356 (owner 2026-12-09: "merge train ok"): #1329, #1338, #1341, #1344, #1312, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1360

Merge train #1360 (owner 2026-12-09: "merge train ok"): #1347, #1291, #1292, #1295, #1305, #1359, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.
## 2026-12-09 — merge train #1361

Merge train #1361 (owner 2026-12-09: "merge train ok"): #1308, #1302, #1319, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1363

Merge train #1363 (owner 2026-12-09: "merge train ok"): #1362, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1364

Merge train #1364 (owner 2026-12-09: "merge train ok"): #1309, #1315, #1311, #1337, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1365

Merge train #1365 (owner 2026-12-09: "merge train ok"): #1215, #1216, #1322, #1325, #1328, #1330, #1296, #1297 and #1298 (F-130), merged in order from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1384

Merge train #1384 (owner 2026-12-09: "merge train ok"): #1369, #1372, #1375, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-09 — merge train #1394

Merge train #1394 (owner 2026-12-09: "merge train ok"): #1391, #1381, #1368, #1373, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1414

Merge train #1414: #1410, #1411, #1413, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1436

Merge train #1436: #1421, #1426, #1431, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1446

Merge train #1446: #1425, #1428, #1429, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1447

Merge train #1447: #1430, #1435, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1455

Merge train #1455: #1419, #1423, #1432, #1437, #1438, #1442, #1449, #1452, #1453, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1462

Merge train #1462: #1434, #1439, #1440, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1463

Merge train #1463: #1451, #1456, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1466

Merge train #1466: #1458, #1461, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1468

Merge train #1468: #1444, #1445, #1457, #1459, #1464, #1465, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-10 — merge train #1471

Merge train #1471: #1433, #1467, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1478

Merge train #1478: #1473, #1475, #1476, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1507

Merge train #1507: #1502, #1506, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1509

Merge train #1509: #1503, #1504, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1514

Merge train #1514: #1505, #1512, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1517

Merge train #1517: #1515, #1516, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1519

Merge train #1519: #1513, #1518, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — merge train #1528

Merge train #1528: #1520, #1526, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-11 — 🦺 Harness 13.0.0 reconcile (#1529)

Owner 2026-12-11 in chat: "Update NERV to 🦺 Harness 13.0.0", an exception to the usual rule of reconciling only when the template backlog is empty. B-335-T01 in #1529: 12.9.1 → 13.0.0, 17 copied files from the tag, three adapted backlog pages and CI's views step by hand; built views were already on, `views: "built"` kept explicit. Not reconciled: tools/verification.mjs (B-275-T02). Follow-up B-335-T02 (64 open steps without an area).

## 2026-12-11 — merge train #1531

Merge train #1531: #1529, #1524, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-12 — merge train #1533

Merge train #1533: #1527, #1532, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-12 — closing sweep #1536

[#1536](https://github.com/voidbrain/nerv/pull/1536), records only, on main `1d51aa0`: 48 implemented steps whose PRs merged since 2026-12-11 close with their PRs and the green main CI run of their last PR's merge commit on each step; 17 records archived (B-297, B-304, B-309, B-315, B-317, B-318, B-320, B-322 to B-325, B-330 to B-334, F-210). Kept implemented, the reason on each step: B-293-T01, F-164-T78, F-178-T06, F-181-T13 (a look, device or owner check not done); B-219-T02, B-319-T01, F-185-T02, F-185-T13, F-185-T14, F-185-T16, F-191-T05 (their merge commits' main runs 48812162002 and 48825724034 did not pass and were not rerun). Recorded: B-336 (browser suites interfere when run together, found by #1535).

## 2026-12-12 — merge train #1537

Merge train #1537: #1535, #1536, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-12 — merge train #1547

Merge train #1547: #1545, #1546, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-12 — 🦺 Harness 13.1.1 reconcile (#1548)

Agent-speed release, reconciled at once (13.1.0 and 13.1.1 change only the lander and its page), an exception to reconciling only when the template backlog is empty. B-344-T01: 13.0.0 → 13.1.1, tools/merge-when-green.mjs and docs/agents/parallel-work.md copied from the tag; no adapted file changed. Not reconciled: tools/verification.mjs (B-275-T02). No new friction sample: the measurements of 2026-12-11 are within the review interval.

## 2026-12-12 — merge train #1560

Merge train #1560: #1556, #1557, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-13 — merge train #1580

Merge train #1580: #1577, #1578, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-13 — merge train #1592

Merge train #1592: #1588, #1590, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.
## 2026-12-13 — main `5458610`

Health sweep #1594: PRs #1112–#1586 (212) merged with no failing check; 31 implemented steps closed on green main CI, 12 records archived. Harness reconcile not done here.

[#1594](https://github.com/voidbrain/nerv/pull/1594), records only, solution health sweep of 2026-12-13 on main `5458610`: the CI of every PR merged since the previous entry was read (none failed); PRs named by no record until this entry, all records-only sweeps, reconciles, releases or dependency bumps: #1416 (css-what bump).

Closed, each with its PRs and the green main run of its last PR's landing commit on the step: B-163-T01, B-163-T02, B-177-T04, B-219-T01, B-256-T01, B-269-T01, B-284-T01, B-298-T01, B-301-T01, B-302-T01, B-335-T02, B-337-T01, B-341-T01, B-344-T01, B-349-T01, F-128-T01, F-144-T05, F-151-T05, F-151-T07, F-164-T37, F-165-T01, F-166-T16, F-169-T15, F-170-T17, F-170-T20, F-170-T21, F-186-T02, F-187-T01, F-196-T04, F-198-T04, F-201-T03. Archived: B-269, B-284, B-298, B-301, B-302, B-335, B-337, B-341, B-344, B-349, F-186, F-187.

Kept implemented: 30 with an owner, live or device check; 135 held by their own notes (a look, mock comparison, later release, skipped part or pending item); 41 with no PR recorded; 22 needing judgement (F-130 dashboard migration, F-172, design steps); 6 under a P1 record (fresh-context review first); 20 named by another open record; F-170-T04 (unlocks an owner step with no copy-paste page); B-219-T02, F-110-T04, F-164-T65, F-166-T23, F-166-T28 (a check on their PR did not pass); B-271-T01, B-292-T02, B-307-T01, B-310-T01, F-196-T01 to F-196-T03, B-296-T02, B-296-T03, F-170-T19 (the main run of their landing commit did not pass); F-151-T03, F-151-T04 (no main run found for #858).

F-203, added 2026-12-10 from a branch cut before the migration, was still a legacy Markdown record: work-items migrate converted it (the built view is unchanged but for the empty Components and Decisions rows); 🦺 project-harness:B-164 asks check:work to refuse such a record.

## 2026-12-14 — 🦺 Harness 13.2.0 reconcile

Owner-instructed ecosystem reconcile (coordinator:B-030-T03 waits on its tar fix). B-371-T01: 13.1.1 → 13.2.0, ten copied files from the tag (backlog-index, check-backlog, check-freshness, merge-when-green, new, work-items, work-usage, backlog-views.yml, parallel-work, session-start); template diffs carried into BACKLOG-RULES, backlog/records and backlog/feature-plans; CI's work-items check step gets GH_TOKEN (B-167). Not reconciled: tools/verification.mjs (B-275-T02). No new friction sample.

## 2026-12-14 — merge train #1611

Merge train #1611: #1608, #1609, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1615

Merge train #1615: #1596, #1587, #1603, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1622

Merge train #1622: #1616, #1617, #1581, #1618, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1635

Merge train #1635: #1624, #1621, #1627, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — step categories (🦺 Harness:F-127-T03)

[#1640](https://github.com/voidbrain/nerv/pull/1640), records only: every step names its category, from `work-items.mjs categories` and the owner's answer of 2026-12-14 (only the rows without a proposal named); `workItems.categoryRequired: true` records the project as migrated. 371 open steps: 289 code, 61 owner-check, 10 docs, 10 evaluation, 1 night-run. 904 verified and closed steps: 807 code, 64 owner-check, 23 evaluation, 10 docs.
## 2026-12-14 — merge train #1638

Merge train #1638: #1620, #1623, #1630, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1639

Merge train #1639: #1619, #1628, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1651

Merge train #1651: #1614, #1634, #1648, #1641, #1625, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1656

Merge train #1656: #1632, #1636, #1646, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1664

Merge train #1664: #1643, #1645, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — closing sweep, main `19cd68a`

Reconciled by PR #1679.

PRs #1591–#1664 (27 merged: #1592, #1591, #1593, #1595, #1597, #1594, #1600, #1605, #1611, #1598, #1612, #1606, #1613, #1615, #1610, #1601, #1599, #1607, #1604, #1622, #1629, #1635, #1638, #1639, #1651, #1656, #1664) merged on green CI; the PRs reconcile:draft lists as unnamed are merge trains, named by their log entries above. Closed 12 implemented steps (B-273-T01, B-362-T01, B-364-T01, B-365-T01, B-371-T01, B-372-T01, B-373-T01, B-374-T01, B-379-T01, B-382-T01, B-384-T01, B-386-T02): every PR merged with a green CI run, tests cover the acceptance, no owner, model or live check remains, and the merge commits are in the live install (~/.nerv-app at 19cd68aa4). Kept implemented: B-305-T02 (CodeQL alert evidence after the change), B-346-T01, B-361-T01, B-381-T01, F-181-T30–T44, F-214-T02 and the F-170-T28/T29/T31 forecast steps (screenshot against the approved mock or owner view needed); B-369-T01 (needs 5 CI runs under budget), B-375-T01 (job sandbox needs a real job run), B-385-T01 (real-CLI check on macOS, native-macos skipped), F-185-T03 (build awaits its own check). Steps named by open PRs (#1602, #1626, #1633, #1640, #1650, #1657, #1659–#1673 etc.) were not touched.
## 2026-12-14 — merge train #1698

Merge train #1698: #1652, #1660, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1711

Merge train #1711: #1669, #1671, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1716

Merge train #1716: #1677, #1715, #1705, #1704, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-14 — merge train #1717

Merge train #1717: #1602, #1702, #1699, #1696, #1687, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1718

Merge train #1718: #1665, #1633, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1719

Merge train #1719: #1657, #1659, #1673, #1710, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1720

Merge train #1720: #1713, #1654, #1679, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1721

Merge train #1721: #1686, #1709, #1681, #1690, #1712, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1730

Merge train #1730: #1650, #1678, #1694, #1695, #1700, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.
## 2026-12-15 — main `ec3d063`

39 PRs #1591–#1721 merged on green CI; the unnamed ones are merge trains (#1592 #1611 #1615 #1622 #1635 #1638 #1639 #1656 #1664 #1698 #1711 #1716–#1721), named by their entries, and #1594, a records-only sweep. Closed B-197, B-273, B-365, B-371–B-374, B-379, B-382, B-384, B-386, F-209.

Closing sweep 2026-12-15 (branch docs/sweep-1215, landing in records PR #1734 with the owner answers and planned steps; it also closes F-049-T14 and F-164-T48 there). Steps the merged PRs implemented were already marked implemented by those PRs; the planned steps they name (B-328-T01, B-389-T01, F-122-T07, F-172-T04/T05, F-221-T01/T04, F-229-T01, F-230-T01, B-316-T01, B-321-T01, B-391-T01, F-166-T26/T42/T43, F-170-T36, F-138-T03) were only recorded there and stay planned. Each closed record has every step closed with its PR's green CI as evidence (B-3xx steps closed by #1679, B-197 by #1699, F-209 by the owner's 2026-12-11 decision, nothing to build). Kept open: B-108 (closes with the live Update now on NERV-01, B-122-T02, still planned). Open PR #1694 adds evidence lines to the closed B-3xx steps only; this sweep changes none of those step files. Records the queue lanes, owner-answer, plan-steps and eval branches and other open PRs change were not touched.

## 2026-12-15 — merge train #1732

Merge train #1732: #1706, #1724, #1725, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1737

Merge train #1737: #1703, #1723, #1726, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1742

Merge train #1742: #1728, #1729, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1744

Merge train #1744: #1637, #1722, #1740, #1743, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1747

Merge train #1747: #1697, #1733, #1745, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1752

Merge train #1752: #1739, #1734, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1755

Merge train #1755: #1748, #1626, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1756

Merge train #1756: #1741, #1749, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1759

Merge train #1759: #1746, #1753, #1750, #1751, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — 🦺 Harness 14.6.1 reconcile (#1805)

14.5.3 → 14.6.1 (B-188 work-items buffer, B-189 note fragments and style guide entries, B-191 lander gate jobs, F-148 parallel-work split). Copied from the tag: check-backlog, check-freshness, merge-when-green, new, reconcile-draft, work-items, parallel-work and procedures; new copied page docs/agents/parallel-work-tasks.md. Fork tools/check-pr-record.mjs merged to base 14.6.1: NERV's places (records .md and .json, the reconciliation log) kept, the template's note fragments added. Template diffs carried into AGENTS (style guide line), BACKLOG-RULES, backlog/records and STYLE-GUIDE (## Components with the `<!-- style-entries -->` line). `.harness.json` `lander.gateJobs: ["validate"]` (validate becomes the gate job with #1788). Existing ## Notes are not migrated (14.6.0: nothing to migrate). NERV's readers of record notes (task panel, step recap next action) read the Coordinator's record_document, which serves the raw record file without fragments: recorded as B-425.
## 2026-12-15 — merge train #1789

Merge train #1789: #1762, #1772, #1769, #1736, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1814

Merge train #1814: #1784, #1775, #1788, #1793, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-15 — merge train #1815

Merge train #1815: #1813, #1810, #1807, #1804, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — B-420-T01 before its record

PR [#1790](https://github.com/voidbrain/nerv/pull/1790) implements B-420-T01 (Misato's system message headroom). Record B-420 is opened by #1764, which lands after this PR, so the PR is named here; whoever lands #1764 marks B-420-T01 implemented and names #1790 in it.
## 2026-12-16 — merge train #1816

Merge train #1816: #1803, #1802, #1795, #1794, #1791, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1817

Merge train #1817: #1776, #1771, #1785, #1783, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1818

Merge train #1818: #1811, #1808, #1798, #1787, #1796, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1819

Merge train #1819: #1792, #1790, #1758, #1761, #1763, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1820

Merge train #1820: #1805, #1812, #1799, #1797, #1782, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1821

Merge train #1821: #1781, #1773, #1767, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1822

Merge train #1822: #1764, #1766, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1823

Merge train #1823: #1662, #1768, #1774, #1779, #1780, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — 🦺 Harness 14.8.1 reconcile (#1830)

14.6.1 → 14.8.1 (F-149-T02 newer PR push cancels the older run, F-150-T01 new.mjs record numbers from the live index, B-192-T01 lander gate rerun, B-195-T01 one bad note fragment fails only its record). Copied from the tag: merge-when-green, new, work-items, docs/backlog/records.md; new adapted page docs/backlog/records-json.md (in `adapted` and the maintenance inputs); docs/agents/parallel-work-tasks.md re-copied (already `copied`). tools/solution.mjs and tools/backlog-index.mjs are the Coordinator's, not in NERV. ci.yml takes 14.7.0's concurrency (a run-id group outside PRs, cancel only on a PR); test/verification-policy.test.mjs's B-156 and trigger tests changed on purpose for it. No `liveIndex` key yet. Maintenance review recorded (inputs changed by template copies only). No review: check-harness --strict matched v14.8.1 for the copied files; ci.yml and the test are project files, a few lines.
## 2026-12-16 — merge train #1833

Merge train #1833: #1824, #1826, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1838

Merge train #1838: #1661, #1829, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1844

Merge train #1844: #1834, #1837, #1831, #1830, #1800, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1849

Merge train #1849: #1845, #1847, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1865

Merge train #1865: #1857, #1856, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-16 — merge train #1866

Merge train #1866: #1861, #1863, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-17 — merge train #1895

Merge train #1895: #1892, #1891, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-17 — merge train #1896

Merge train #1896: #1893, #1894, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — main `84d0c79`

73 PRs #1730–#1916 merged on green CI (ci:status read for each); the unnamed ones are merge trains, named by their entries. Closed B-376, B-425, B-427, B-428, B-429, B-431, B-433, F-196, F-217; 41 steps closed; B-444-T03 opened.

Closing sweep 2026-12-18 (branch sweep/2026-12-18, records-only PR #1920). Each closed step names its merged PRs (train members read through their trains), the tests CI runs for its acceptance, and that its merge is in the live install (~/.nerv-app at 9039ac9, #1904; #1916 is not yet). Live evidence used: queue 1's claude job b-434-t01 started and its commits reached #1862 after #1851 and #1852 (B-431-T01, B-433-T01); queue 2's claude-sdk jobs opened #1855, #1869, #1886 (F-213-T04, F-185-T20); job PRs name their runner and queue (F-173-T04). B-403-T02's check is superseded by B-369-T02 (B-403 was archived 2026-12-16). Marked implemented, open: F-121-T07 (#1909) and B-443-T01 (#1915), the first LAN print and a chat print from the owner; F-185-T34 (#1888), the live queue approval; B-444-T01 and B-444-T02 (#1910), the next full Windows runs. Kept implemented with what is left in each step: live update B-364-T03; CI evidence B-369-T02; open work B-441-T01, B-441-T02, F-238-T02 (Bricks band line); owner or device checks F-087-T05, F-087-T08, F-083-T08, F-109-T04, F-110-T05, F-120-T12, F-155-T10, F-174-T10, F-178-T04, F-185-T24, F-191-T10, F-230-T01, F-231-T01; visual F-170-T15, F-181-T31, F-181-T39, F-181-T43, F-181-T48. Steps the 2026-12-16 sweep kept for a visual, live or owner check were not changed. Planned steps the PRs only recorded stay planned; F-121-T08 and F-121-T09 are named by open PRs #1913 and #1917 and were not touched. New: B-444-T03 (5 s RPC timeouts on a loaded runner, evidence from #1913), and notes on B-444 and F-174 (F-174-T02 adds @xterm/xterm and @xterm/addon-fit itself from Bricks 0.37).

2026-12-18 05:30: the threat map ASI05 row still named B-376 as an open gap after #1920 archived it, so test/threat-map.test.mjs failed on main; [#1926](https://github.com/voidbrain/nerv/pull/1926) names it closed, tested in test/coding-job.test.ts. Lesson: a sweep that archives records runs the threat-map test too.

## 2026-12-18 — merge train #1931

Merge train #1931: #1929, #1930, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1938

Merge train #1938: #1937, #1935, #1934, #1932, #1925, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1952

Merge train #1952: #1947, #1936, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1956

Merge train #1956: #1939, #1954, #1953, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1959

Merge train #1959: #1955, #1958, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1963

Merge train #1963: #1950, #1946, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1970

Merge train #1970: #1907, #1944, #1948, #1949, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1973

Merge train #1973: #1964, #1965, #1966, #1967, #1968, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1974

Merge train #1974: #1972, #1971, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1983

Merge train #1983: #1980, #1975, #1981, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1989

Merge train #1989: #1987, #1984, #1985, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-18 — merge train #1990

Merge train #1990: #1977, #1961, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — verification sweep on main `1802ff0`

Verification sweep 2026-12-19 (branch records/verify-sweep-1219-1, records-only PR #2002; owner OK 2026-12-19 00:30). All 149 implemented steps (246 h) read; 28 closed (51.5 h) and B-241-T02 (its planned CI check, done by the same run); closed B-206, B-241, B-385, B-392, B-434, B-437, B-440, B-446, B-450. Each closed step names its merged PRs, the CI run on its merge commit and the run where its tests ran: pushes to main run only checks, so test evidence is the PR or train run (browser groups A to K green in PR run 50274253719; full suites in each PR's run); real-CLI tests from Native macOS run 50401465168 (82 passed, 0 skipped). Merge runs 50377570196 and 50387850705 failed on GitHub fetch errors, unrelated; the 2026-12-14 flags on #1412, #1440 and #1451 were the Native macOS job cancelled. The live install runs main at 1802ff0f5; GET /api/coding/jobs probed read-only. New notes, kept implemented: B-436-T02 (live 5000 ms timeouts after the latest start), B-448-T01 (a second Q-0N formatter), B-444-T03 (Windows timeouts continue), F-185-T33, B-356-T01, F-181-T46 (visual), F-166-T31 (device). Other steps keep the reasons earlier sweeps wrote (visual, owner, device, live or open work). PR #1870 is superseded: its 15 steps were closed by #1920.

## 2026-12-19 — merge train #2006

Merge train #2006: #2000, #1998, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2010

Merge train #2010: #1994, #1986, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2012

Merge train #2012: #1991, #1993, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2014

Merge train #2014: #2001, #1858, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2019

Merge train #2019: #2015, #2016, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2020

Merge train #2020: #2009, #1999, #1996, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2028

Merge train #2028: #2018, #2013, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2031

Merge train #2031: #2011, #2027, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2032

Merge train #2032: #2021, #2022, #2025, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — B-467-T01 before its record lands

B-467-T01 (freeze leaves out steps a job cannot finish) is implemented in [#2059](https://github.com/voidbrain/nerv/pull/2059). Its record and task file are on records PR #2057, still open when #2059 was opened; once #2057 lands, B-467-T01's prs names #2059.

## 2026-12-19 — merge train #2070

Merge train #2070: #2057, #2058, #2060, #2061, #2063, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2076

Merge train #2076: #2036, #2066, #2068, #2069, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2085

Merge train #2085: #2062, #2073, #2074, #2072, #2080, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2087

Merge train #2087: #2081, #2071, #2084, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2108

Merge train #2108: #2075, #2083, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2111

Merge train #2111: #2097, #2099, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2113

Merge train #2113: #2103, #2105, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2119

Merge train #2119: #2091, #2109, #2112, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2120

Merge train #2120: #2078, #2089, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-19 — merge train #2126

Merge train #2126: #2095, #2123, #2121, #2116, #2115, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2134

Merge train #2134: #2131, #2132, #2133, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2138

Merge train #2138: #2129, #2128, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2142

Merge train #2142: #2086, #2102, #2104, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2153

Merge train #2153: #2139, #2151, #2147, #2141, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2157

Merge train #2157: #2093, #2114, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2159

Merge train #2159: #2140, #2150, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2168

Merge train #2168: #2122, #2124, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2173

Merge train #2173: #2067, #2135, #2136, #2149, #2154, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2194

Merge train #2194: #2158, #2165, #2182, #2183, #2187, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2201

Merge train #2201: #2177, #2178, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — 🦺 Harness 14.9.0 reconcile (#2208)

14.8.1 → 14.9.0 (14.8.2 F-151-T01, F-152-T01, and B-198-T01 held: it lives in the held files, adopted by F-245-T01; 14.9.0 F-159-T01 records-only PRs land in their own trains before code trains, B-199-T01 fork PRs never join a train and `--no-join`, B-197-T01, F-154-T01 closing-rule wording, F-153-T01, F-158-T01; NERV defers adopting F-157-T01 to F-245-T01). Copied from the tag byte for byte: merge-when-green, work-items, rule-load, docs/agents/parallel-work.md, parallel-work-landing.md, parallel-work-queues.md, parallel-work-tasks.md, architecture-review.md, audit.md, audit-findings.md, audit-outputs.md, session-start.md. Adapted by hand: AGENTS.md (the sweep exception to "deleting what it did not create"), BACKLOG-RULES.md (closure wording, both summary lines), archive/README.md and docs/backlog/closure.md, ledger-header.md, ordering.md, records.md, records-json.md, review.md, steps.md, step-fields.md; every `<!-- project -->` line kept. docs/BACKLOG.md is a built view, not committed: nothing to carry. Held: tools/check-conventions.mjs stays at v14.8.1 and docs/agents/angular.md keeps its 14.8.1 text, both moved to `forked` (base 14.8.1, why naming F-245-T01), because the 14.9.0 copy names 284 shared imports missing from docs/entities.json and fails CI's check:conventions; F-245-T01 adopts both with the registry. NERV's CI docs-only paths already match the lander's `RECORDS_ONLY`. Maintenance review recorded (inputs changed by template copies only).
## 2026-12-20 — merge train #2205

Merge train #2205: #2192, #2199, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2211

Merge train #2211: #2195, #2043, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-20 — merge train #2213

Merge train #2213: #2170, #2180, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2236

Merge train #2236: #2232, #2225, #2208, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2240

Merge train #2240: #2210, #2215, #2207, #2202, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2245

Merge train #2245: #2176, #2241, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2249

Merge train #2249: #2218, #2206, #2167, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2256

Merge train #2256: #2169, #2125, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2257

Merge train #2257: #2227, #2243, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2259

Merge train #2259: #2251, #2252, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2266

Merge train #2266: #2253, #2238, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2270

Merge train #2270: #2258, #2264, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2274

Merge train #2274: #2272, #2271, #2269, #2267, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — main `da46e29`

117 PRs #1913–#2275 merged on green CI (statusCheckRollup read for each); trains and records-only PRs are named by their entries. 26 records and 63 steps closed; the records are listed in the sweep note below.

Closing sweep 2026-12-21 (branch records/closing-sweep-2026-12-21b, records-only PR #2282). Closed records: B-352, B-368, B-387, B-409, B-424, B-432, B-438, B-453, B-454, B-469, B-470, B-478, B-480, B-482, B-483, B-484, B-487, B-490, B-495, B-496, B-499, B-500, B-502, F-228, F-229, F-252. Each closed step's acceptance is automated and names its implementing PR and that PR's green CI run. Flake history read from the 36 failed CI runs since 2026-12-20 14:00Z (108 green since): the queue-jobs-join race ('This card is not the card') did not recur after #2036 and #2210 (B-444-T04, B-444-T08); test/workshop-calendar-paste.browser.mjs last failed before #2221 (B-496-T01); test/queue-standing-grant.test.ts:293 last failed before #2231 (B-499-T01, B-500-T01). Found with merged code and a stale status: F-121-T08, B-467-T01 and B-483-T01 (closed), F-121-T06 and F-121-T09 (marked implemented, kept). Kept implemented with what is left in the step: B-418-T01 (real run on the Mac), B-441-T06 and F-181-T51 (River mock check), F-174-T14, F-174-T17, F-174-T20 (owner design approval), F-185-T37 (live service), F-193-T03 (no caller yet), F-239-T03 (trains run as pull_request on train/* branches, so NERV_FULL_CHECKS stayed false on train run 50773830081), and 120 steps whose earlier sweep notes still hold (F-121-T07 closed: its LAN print ran on 2026-12-20).
## 2026-12-21 — merge train #2279

Merge train #2279: #2273, #2260, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — 🦺 Harness 14.9.1 reconcile (#2290)

14.9.0 → 14.9.1 (Harness B-201-T01: a claim never holds the AGENTS.md placeholder resource `npm run new` writes, so two steps whose only resource is the placeholder can both be claimed; a real shared resource still conflicts). Copied from the tag byte for byte: tools/task-claims.mjs, tools/work-items.mjs, docs/agents/parallel-work-tasks.md (each was byte-equal to its v14.9.0 source before). No adapted file changed in the release; tools/check-conventions.mjs and docs/agents/angular.md stay forked at base 14.8.1 until F-245-T01, which also takes 14.9.1's F-157-T02 check-conventions fix (Harness #638, landed in the release's merge train; check-harness reports both merges clean). Maintenance review recorded (inputs changed by template copies only).
## 2026-12-21 — merge train #2295

Merge train #2295: #2282, #2283, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2299

Merge train #2299: #2289, #2293, #2296, #2297, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2305

Merge train #2305: #2304, #2302, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2306

Merge train #2306: #2276, #2294, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2308

Merge train #2308: #2303, #2307, #2263, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2314

Merge train #2314: #2309, #2310, #2311, #2313, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2317

Merge train #2317: #2315, #2312, #2287, #2280, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2319

Merge train #2319: #2301, #2288, #2285, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2321

Merge train #2321: #2320, #2318, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2345

Merge train #2345: #2324, #2337, #2328, #2326, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-21 — merge train #2351

Merge train #2351: #2261, #2346, #2341, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2352

Merge train #2352: #2347, #2340, #2339, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2353

Merge train #2353: #2335, #2338, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2355

Merge train #2355: #2354, #2343, #2284, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2356

Merge train #2356: #2332, #2333, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2357

Merge train #2357: #2344, #2349, #2348, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2359

Merge train #2359: #2292, #2358, #2350, #2331, #2330, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2378

Merge train #2378: #2329, #2327, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2401

Merge train #2401: #2361, #2248, #2369, #2389, #2391, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2404

Merge train #2404: #2375, #2387, #2381, #2374, #2371, #2366, #2376, #2380, #2242, #2370, #2384, #2397, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2405

Merge train #2405: #2388, #2402, #2393, #2394, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2411

Merge train #2411: #2396, #2383, #2399, #2400, #2403, #2247, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2413

Merge train #2413: #2406, #2412, #2410, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2417

Merge train #2417: #2395, #2398, #2407, #2408, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2434

Merge train #2434: #2414, #2418, #2427, #2429, #2430, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2438

Merge train #2438: #2409, #2436, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2442

Merge train #2442: #2431, #2437, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2454

Merge train #2454: #2390, #2422, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — 13 archive entries whole again (#2458)

Records only: merges of entries added at the same place had kept their shared lines once, so B-049, B-058, B-071, B-082, B-137, B-151, B-168, B-372, F-021, F-075, F-123, F-125 and F-132 had lost lines to a neighbour (project-harness B-219). Each is back as it was before its merge, F-015 between B-058 and F-075 too, with every line main had kept; the PR names the source commit of each.
## 2026-12-22 — merge train #2457

Merge train #2457: #2435, #2439, #2262, #2443, #2445, #2450, #2453, #2451, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-22 — merge train #2464

Merge train #2464: #2447, #2452, #2455, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — merge train #2482

Merge train #2482: #2421, #2468, #2462, #2459, #2474, #2478, #2476, #2479, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — merge train #2493

Merge train #2493: #2472, #2471, #2483, #2467, #2473, #2466, #2487, #2488, #2489, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — merge train #2496

Merge train #2496: #2441, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — merge train #2501

Merge train #2501: #2477, #2465, merged together from main and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — main `c63a1b8`

Closing sweep #2515, records only: PRs #2279–#2512 reconciled. 78 steps and 20 records closed; the CI of each closed step's PRs was read (#2420 landed in green train #2493).

## 2026-12-23 — main `c63a1b8`

Records whose steps were all closed, read one by one (first batch, #2532), records only: 30 records closed. Kept open: B-108 (live Update now, B-122-T02) and B-307 (live search check, new B-307-T02).

## 2026-12-23 — main `c63a1b8`

Records whose steps were all closed (second batch, #2533), records only: 21 closed. Kept open: B-456 (real print on Tabgha, B-456-T03) and B-494 (slice on Tabgha, B-494-T02).

## 2026-12-23 — merge train #2539

Merge train #2539: #2532, #2533, merged together from main with PRs that their steps' history names, and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-23 — main `3d7f8c5`

Steps landed in train #2558, records only (#2561): B-558-T02, B-568-T03, B-589-T02 and B-597 closed; the CI of the train was read. Kept open: B-589-T01 (the next busy update) and B-596-T01 (a full `npm test` that leaves no folder).

## 2026-12-23 — merge train #2579

Merge train #2579: #2570, merged together from main with PRs that their steps' history names, and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-24 — merge train #2605

Merge train #2605: #2598, merged together from main with PRs that their steps' history names, and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-24 — merge train #2612

Merge train #2612: #2588, merged together from main with PRs that their steps' history names, and tested by one CI run; each PR keeps its own merge commit and its own record names.

## 2026-12-27 — main `360151a`

PRs #2561 to #2871 merged on green CI, 99 of them since the last entry; each is named by its records or steps. A reader who did not build them closed 39 steps on evidence and archived B-528, B-529, B-533, B-612, B-620 and B-622. Reconciled by PR #2888.

## 2026-12-27 — main `d7b6e06`

#2885 and #2883 merged on green CI. #2885 carried #2860 to #2863, #2865 to #2869 and #2872 to #2876; F-174-T51 now names #2862 and #2865, which no record did. #2883 closed F-191-T11. Reconciled by PR #2888.

## 2026-12-28 — main `252ec64`

#2966, landed in #2970, records only. Open again, because a step is not closed: B-483 (B-483-T03 planned) and B-439 (B-439-T10, its look on the live service left). Archived: B-343, B-588 and B-629.

No other archived record has an open step. The three archived ones had every step closed, and their check was read again on main. Kept open with every step closed: B-108 (a live Update now, B-122-T02) and B-604 (the owner reads the Save line).

## 2026-12-31 — merge train #3320

Merge train #3320: #3086, merged together from main with PRs that their steps' history names, and tested by one CI run; each PR keeps its own merge commit and its own record names.
