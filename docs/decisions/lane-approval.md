# Lane approval (F-223)

Status: accepted 2026-12-14. The owner answered the eleven questions in chat (F-223-T02): "1 ok; 2 Runner ok, but only api agents? future local?; 3 ok; 4 several; 5 frozen; 6 ok; 7 ok; 8 ok; 9 ok; 10 ok; 11 ok". Every recommendation
below is adopted. Lanes for local runners came as F-223-T07 (question 2; "Local lanes" below).

2026-12-23: for queues the owner replaced the Telegram tap ([queue setting](queue-setting-approval.md), F-268; not built
yet). Lanes keep it: nothing on this page changes for them.

Today every `coding.start_job` is Pattern Blue (`owner: true` in `src/executors.ts`; `src/policy.ts`: "Pattern Blue
always needs the owner"), so a queue of ten API-credit steps is ten approval cards. A **lane** is one owner approval
that covers a fixed list of those starts, inside a dollar cap and a time limit. Everything else about Pattern Blue
stays as it is.

## What a lane is

| Field | Rule |
|---|---|
| Steps | An ordered, **frozen** list of `repo:STEP-ID` refs; its length is the lane's job count. The owner may pick them one by one or say "the next N steps of category `code` in Workshop order"; NERV resolves that to refs when the lane is **proposed**, stores the pending lane, and every approval channel approves that stored list (never resolved again when tapped). Each ref keeps the Git blob hashes of its task file and its record on `origin/<default>` at proposal. |
| Repositories | Those named by the refs: one or several, each in the coding allowlist. |
| Runner | `claude-sdk` (the one runner whose cost NERV meters in dollars, `api_credit_spend`) or, since F-223-T07, `opencode` on a local model ("Local lanes" below). One runner per lane: a start on another runner is a miss. |
| Model | A claude-sdk lane: one of `SDK_MODELS` (Sonnet or Haiku), the same for every job of the lane, stored as the full model ID. Every name is turned into that ID before comparing: `sonnet`/`haiku` from the CLI, a queue's `default` and a start with no model (the runner's `SDK_MODELS[0]`). |
| Dollar cap | Required for a claude-sdk lane (a local lane has a job count instead, below), at most the day cap. The per-job cap (`jobUsd`) and the day cap still apply under it. |
| Expiry | Required; default the end of the owner's local day, at most 24 h after approval. |
| Concurrency | Up to the **per-repository job limit** (a setting, default 3, F-239) of jobs per repository at a time, in parallel across its repositories; a repository's next job starts when it has fewer running jobs than the limit and passes the exclusion checks ("Per-repository job limit", below). Owner 2026-12-14: "several" projects, each running one job at a time; changed 2026-12-18 ~08:00 CET (F-239) to three jobs per repository, one lander per repository unchanged. |

A lane is stored in SQLite (`lanes`: id, refs with blob hashes, runner, model, cap, expiry, state, stop reason,
created and decided by). Approving it is itself a ledger entry.

**Each job is still its own action.** No queue starts jobs in the service today (agents run queues through
`queue_batch` and `queue_progress`; `coding.start_job` comes only from the CLI, chat and Workshop health). So the lane
proposes its own starts: a **lane starter** in the service (F-223-T06) proposes `coding.start_job` for the lane's next
ref in each of its repositories, with source `lane:<id>` and `trust: trusted`, while a place is free there ("Per-repository
job limit", below). The gate checks it
against the lane and grants it with the reason `covered by lane <id>` instead of making a card. The ledger entry, the
job row and the Blue card history name the lane. The job's arguments are those of `codingJobArgs` for that step: the
fixed "work on backlog step …" prompt, never free text. A start from anywhere else (chat, CLI, Workshop) is never
covered and never touches a lane: it gets its card as today.

## When a lane covers a start, and when it stops

The gate grants a `coding.start_job` from a lane only when **all** hold; any miss gives the usual per-job card, with
the miss named on it:

1. The action is `coding.start_job` from source `lane:<id>`, `trust` is `trusted`, and no MAGI seat vetoes it
   (Casper's intent check still runs).
2. Its `repoId:stepId` is the **next** ref of that repository in the lane's list not yet started; the agent is `claude-sdk`; the model is the lane's.
3. Its prompt equals `codingJobArgs(...)` for that step.
4. The gate fetches once and resolves one commit of `origin/<default>`; at that commit the step's task file and record
   have the blob hashes stored with the lane. The job's worktree starts at exactly that commit (`startRef`), not at a
   second fetch, so nothing pushed between the check and the start runs unchecked.
5. The lane is active, not expired, runs fewer jobs in that repository than the limit and none of the step's record, and
   its remaining cap (settled cost plus
   the reservations its running jobs hold) is at least the per-job floor (below).

The lane **stops** (state `stopped`, reason in words, per-job cards return) when:

- its own next ref cannot be covered (a changed task file or record, the repo left the allowlist); that step gets
  its per-job card. Only the lane's own starts can stop it; an unrelated start elsewhere never does;
- its cap is reached, or the cap left is below the per-job floor;
- it expires;
- two of its jobs in a row end failed (see below);
- the owner revokes it (CLI, Telegram, the dashboard);
- every ref has been started (state `done`).

A stopped lane never restarts: the owner approves a new one.

**A failed job** is one that ended `failed`, timed out, stopped by its cost cap, refused by the day cap, or ended with no
commit on its branch. One failure is shown on the lane; two in a row stop it.

## What a lane can never cover

- Any action other than `coding.start_job`: not `coding.push_pr`, `coding.approve_pr`, `coding.followup_job`,
  `coding.stop_job`, `solution.*_pr`, merging, nor any other Blue or Orange action.
- **`coding.push_pr` stays its own card in v1.** Pushing publishes the job's work under the owner's name; the diff
  summary on that card is the owner's only look at what a job wrote before it leaves the machine.
- Another runner (`claude`, `codex`): no dollar meter and no local model, so no cap to hold. `opencode` only in a local lane (below).
- A step added to the queue after approval, or a step whose task file or record changed since.
- Raising its own cap, extending its expiry or adding steps: a change is a new lane, approved by the owner.
- A start proposed from a tainted conversation, by the chat brain, the CLI or the Workshop: lanes cover only the
  lane starter's own starts. No model-callable tool creates, changes or extends a lane, and no CLI command approves
  one (below).

## Local lanes (F-223-T07)

Owner 2026-12-14 (question 2): "Runner ok, but only api agents? future local?". A lane may run `opencode` jobs on one
local model instead of `claude-sdk`. A local model has no dollar meter, so a local lane is capped by a **job count**
(`--jobs N`, required, a whole number from 1 to its number of steps) and its **expiry** (the same 24 h rule); it takes
no dollar cap, and a `claude-sdk` lane takes no job count. Once it has started that many jobs it stops ("its job count
(N) is reached"); its other steps stay unstarted. Every other rule holds unchanged: one runner and one model per lane,
frozen refs and blob hashes, the per-repository job limit, the canonical prompt, two failed jobs in a row, revoke,
only a Telegram tap turns it on, and `coding.push_pr` is never covered. Its card shows `runner`, `model` and `jobs`
instead of `capUsd`. A model with a `cloud` tag runs remotely, where nothing meters it, and is refused. A covered
start that never launched counts toward the job count (the safe side: fewer jobs, never more). A lane over several
repositories runs that many local jobs at once on the one machine.

```
nerv lane propose <repo:STEP>... --agent opencode --model <local-model> --jobs N [--until HH:MM]
```

## Per-repository job limit (F-239-T01; built, F-239-T02)

Status: **reviewed by the owner 2026-12-18 (F-239-T05); built 2026-12-27, "As built" below.** The owner decided in
chat 2026-12-18 ~08:00 CET: three coding jobs at once per repository, one lander per repository unchanged. Today
`src/queue-supervisor.ts` `locks()` holds a repository while any `eva_jobs` row with `lock_key coding:<repo>` is
`running` or `uncertain`, so with three queues on NERV steps one job runs and the others show the `repo-held` cause.

**The limit.** A setting, default 3, for how many coding jobs may run in one repository (lane starts, queue starts and
the owner's own jobs all count, as `locks()` counts them today). A start is refused while the repository's running
count is at the limit; the wait cause stays `repo-held`, and its text names the limit ("NERV holds 3 of 3 jobs"). Each
job keeps its own worktree, branch, reservation and lane accounting; the lane rules above hold per job. The lock key
moves from one per repository to a count per repository; two jobs never share a worktree.

**Exclusions (known before a job starts).** A start is refused, with its own cause, while a running job in the same
repository belongs to:

- the same **record** (the step's parent: B-445-T03 and B-445-T04 do not run together); cause `same-record`, naming the
  running step;
- the same **area** (the `areas` of the task file, for example `coding-agents`); cause `same-area`, naming the area
  and the running step. A step with no area is excluded only by its record.

**Changed 2026-12-30** (F-239-T08, owner: "yes, if they share no file."). Two steps of one record or area run together
when both name their files (`resources` in the task file) and share none. `folder/**` counts as every file in it, and
what the running job has changed so far counts too. A step that names no file still waits by its record or area.

The refused step waits; the queue supervisor may start another open step of the queue instead, as it skips a held
repository today.

**Two file-overlap checks on top.** Record and area are known before a job starts; its files are not.

1. **Forecast.** The step's files are predicted from the PRs of the step and of its record (`prs` in the task file and
   the record, read as the files each merged PR changed; a step with no PR history gets no forecast). A job whose
   forecast overlaps the forecast or the live files of a running job in that repository waits; cause `file-overlap`,
   naming the first shared file.
2. **Live check.** A running job's worktree diff against its start commit (the files changed so far, committed or not)
   is read when another start is considered. A new job forecast to touch one of those files waits for the same cause.

**What does not block.** Files that are only added to (for example `web/src/i18n.ts`, generated backlog views,
record lists) usually merge on their own, so they are listed in the setting (default list: `web/src/i18n.ts`) and
count in neither check. The note does not promise more than that: a forecast can miss a file and two jobs can still
change the same lines. **A conflict can slip through; the lander's existing send-back (a PR that no longer merges
cleanly is returned to its branch's job) is the safety net**, and the one lander per repository still serialises merges.

**What a job PR runs in CI today.** `ci.yml` runs on every pull request. `tools/plan-verification.mjs` makes it
*scoped* (affected tests and groups only) while the last successful full run is under 7 days old and fewer than 10 PRs
have merged since (`verification` in `.harness.json`); it makes it *full* when a risk-sensitive or unmapped file
changes, or the evidence is old. Every run still pays for `plan`, `checks` (about 30 steps, `npm ci`, lint, format,
`check:*`), `validate`, and, unless the PR is docs-only, the Windows shard. Merge groups and pushes to main run
`ci.yml` too.

**What it should run.** A job PR runs the quick set only: `plan`, `checks`, the affected tests, and no Windows shards
and no extended browser groups unless the PR touches them; the full suite runs once in the lander's train (merge
group), where the three PRs of a train are tested together. F-239-T03 builds this; with three jobs at once, three PRs
paying for full runs is the CI load this avoids. Cost: a break shows in the train, not on the job PR, and the lander's
send-back returns it.

**Tests F-239-T02 will need** (changes to lane tests 5 and the race row): three starts run, a fourth waits with
`repo-held`; a second job of the same record or area is refused with its named cause; the forecast and the live check
each block an overlapping start, and an add-only file does not; two concurrent starts never pass the limit; lane
reservations of three jobs together never pass the lane cap.

**Owner decisions (F-239-T05, 2026-12-18, "ok 1 2 3").** (a) The default add-only list is `web/src/i18n.ts` and the
generated backlog views. (b) `same-area` stays; it is loosened only if the measured day (F-239-T04) shows jobs waiting
on it. (c) The quick CI for job PRs (F-239-T03) is built before the limit is raised (F-239-T02). Spend for three jobs at
once is B-447-T04's open decision, not this note's.

### As built (F-239-T02, 2026-12-27)

- **Settings** in config.json, read at each start: `codingJobsPerRepo` (1 to 8, default 3; 1 is one job after the other,
  with the texts of before) and `codingAddOnlyFiles` (default `web/src/i18n.ts`, `docs/BACKLOG.md`, `docs/work/**`: the
  generated views and the record lists named above; a step's own record files are kept apart by `same-record`).
- **One rule** (`src/job-rules.ts`), asked by the supervisor, `queue.startStep`, the lane starter and, in the write
  transaction that takes the place, the job runner (`EvaJobs.begin`): two starts at once never both take the last place.
  A job that a restart interrupted keeps its place, record and area until the owner reconciles it.
- **Files** (`src/job-neighbours.ts`) are read before a queue's or a lane's start only while another job runs there: the
  files of the merged PRs of the step's record, from GitHub, and each running worktree against the commit its branch left
  the default branch at. A PR of more than 100 files (a train, a sweep) says nothing about one step and is left out.
  Files that are not read yet hold the start (`repo-held`), as strict as one job at a time. A job whose changed files' names
  are over 1 MB holds each step with an expected file until it ends (`file-overlap`), and the wait says so. The owner's own start (chat,
  a job's page) compares the count, record and area; it compares files only when they were read already.
- **A lane** starts a job beside its own only when its cap and the day's have room for a whole job, counting one that has
  not reserved its money yet: with less the runner would refuse it and the lane would stop at its cap too early.
- **The shared Git folder:** fetches for new worktrees run one after the other, as do new branches and the checks of the
  shared config. NERV's git for a job goes by the config as it was before the running ones, also after a restart; each job
  that ran while it was changed fails (docs/decisions/coding-jobs.md, "Which config NERV's git reads for a job").
- **Not counted:** jobs over all repositories together (F-239-T06).

## Threat model

| Threat | What could happen | Defence |
|---|---|---|
| Prompt injection in step text | A task file or record (written by an agent's PR) tells the job to push, spend, or edit other repos. | The job runs under the existing job sandbox: worktree only, the job command list (no `git push`, no `gh`), no web, no subagent but Explore, the search helper, in a `claude` CLI job (`docs/decisions/coding-jobs.md`, B-375, B-561). A lane adds no capability a single approved job lacks. The frozen refs and the task-file and record hashes, checked at the commit the job starts from, keep a step's own text as it was when the owner approved. Other files the job reads (AGENTS.md, code) can change between jobs through merged PRs; that is the same exposure as a per-job approval, where the card does not show them either. |
| Injection reaching the lane itself | A model or tainted input asks for a lane, or a start with a different prompt. | No tool creates lanes; tainted starts and non-canonical prompts fall back to cards (conditions 1 and 3). |
| Cost runaway | Jobs keep starting and spend the credit. | Cap and expiry required; at most the per-repository job limit of jobs per repository at a time (default 3), each holding its reservation against the lane cap (three at once reserve three times a per-job cap, B-447-T04 sets the limits that cover that); per-job cap and day cap still apply; two failures in a row stop it; the lane cannot raise its cap. |
| Spend counted wrong (B-387) | Today a job reserves `min(jobUsd, cap − spent)` and a job that ends without a result keeps its whole reservation; a cap-refused job is stored as `completed`. | The lane counts its jobs' rows in `api_credit_spend` (settled cost plus held reservations): a held reservation counts against the lane, so the error is on the safe side (the lane stops early, never late). A cap refusal counts as a failed job, read from the job's own state. **F-223-T03 depends on B-387-T01**, so a refused job is not read as a success. |
| Stale or lost approval | A lane outlives the owner's intent. | Expiry at most 24 h; revoke from any channel stops new starts at once. A Telegram tap on a lane that is no longer pending does nothing and says so. |
| An agent approving its own lane | An agent with a shell on the base runs `nerv lane approve` and answers `y`. | The CLI only **proposes** a lane (a pending lane and its card); the owner approves it by a tap in Telegram (F-223-T09; the dashboard may only reject or revoke). `nerv approve <id>` already lets a shell approve a single card; a lane would turn that into N jobs, so lanes do not use it (F-223-T05 refuses a lane id there). **Limit (build review, 2026-12-14):** this stops `nerv approve` and the admin API only. A shell that can read the admin token can still mint a dashboard session (`/api/session/codes`, `/api/device/codes`) and approve as the dashboard, or write the `lanes` table in SQLite directly. Owner 2026-12-14 (F-223-T09), "a for now, Telegram": only a Telegram tap turns a lane on; the dashboard, the CLI and the admin API may only reject or revoke it. "For now": the owner may revisit this. |
| A compromised main base | The main base forwards a far base's Telegram tap over Kaji (`/kaji/decide`), labelled as Telegram. | The existing Kaji trust model: only the enrolled main base may call it, and on the main base only the owner-checked Telegram remote does. A compromised main base is out of this note's scope. |
| Race between two starts or a revoke | Two starts, or a start and a revoke, reach the lane at once. | Matching and marking the ref as started is one SQLite transaction that also reads the lane's state; a second start in the same repository sees it busy, so concurrent jobs in other repositories reserve from the cap one after another, a start after the revoke sees it stopped. |
| Confused approval | The owner approves without seeing what is covered. | The card lists every ref with its title, the runner, model, cap and expiry; nothing is filled in after approval. |

**Dollar accounting.** `api_credit_spend` gains a `lane_id` column (null for jobs outside a lane). Before a lane job
starts: lane spent = the sum of its rows; its budget = `min(jobUsd, laneCap − laneSpent, dayCap − daySpent)`. If that
budget is below the floor (`min(jobUsd, $0.50)`) the lane stops with "cap reached". After each job the row settles as
today.

## Approval UI

Built from Bricks parts (F-223-T04 records a Bricks step for any new part).

**Blue card of a `coding.start_job`** (dashboard): two buttons, *Approve this job* and *Approve a lane…*. The second
opens the lane form, prefilled: this card's step as the first ref, then the next steps in Workshop order on the same
repo (a number field, default 5, or ticked refs), model, cap (default: the day cap left), expiry (default: end of day).
Approving the lane approves this card too, as the lane's first job.

**Workshop queue head**: the same *Approve a lane…* form for the queue's next steps.

**Active lane** (approvals view and queue head): `Lane <id> · 3 of 5 started · $1.80 of $10.00 · until 23:59` with each
ref's state and *Revoke*. **Stopped**: the reason in words ("stopped: two failed jobs in a row (F-…-T02, F-…-T03)");
per-job cards return.

**Telegram**: a `coding.start_job` card keeps *✅ Approve once* and *❌ Reject*, and adds *Approve lane (5 steps,
$10, today)*, which approves a pending lane stored when the card was sent, its refs spelled out on the message; a
lane proposed from the CLI arrives as its own card with *Approve lane* and *Reject*; changing them needs the dashboard or
CLI. An approved lane sends one message ("Lane <id> active: 5 steps, $10, until 23:59") with a *Revoke* button; its
jobs send no cards; a stop sends one message with the reason.

## CLI

```
nerv lane propose <repo:STEP>... --model sonnet|haiku --cap-usd N [--until HH:MM]
nerv lane propose --next N --category code [--repo R] --model haiku --cap-usd N   # resolved, proposed and printed
nerv lane list                      # id, state, refs started/left, spent/cap, expiry, stop reason
nerv lane revoke <id>               # stops new starts at once; the running job finishes
```

`--next` takes the first N (at most 30) startable steps of the category in Workshop order, only in `codingRepos`, and
leaves out a step that a running job, an open PR, a claim or another lane holds, and what a queue's freeze leaves out:
another queue's batch, a step done in the last 7 days, a skip with nothing changed since, a night's draft.

The CLI proposes; it never approves. The proposal becomes a lane card in the dashboard and Telegram, and only the
owner's tap there makes it active (see "An agent approving its own lane"). Revoking needs no approval: it only takes
power away. (F-223-T05's title says `approve`; it becomes `propose` if the owner agrees, question 10.)

## Tests F-223-T03 needs

Policy and store (plain TypeScript, `test/`):

1. A matching start is granted with `covered by lane <id>`, has its own ledger entry, and marks the ref started.
2. Each miss gives the per-job card with its reason: a step not in the list; a step out of order; another repo;
   runner `claude`, `codex`, `opencode`; another model; a non-canonical prompt; a changed task-file blob hash;
   `trust: tainted`; a Casper reject or missing verdict.
3. Each stop: cap reached; budget below the floor; expiry (clock injected); two failed jobs in a row (and one failure
   not stopping it); revoke; all refs started gives `done`.
4. `coding.push_pr`, `coding.followup_job`, `coding.approve_pr` and a non-coding Blue action are never granted by an
   active lane.
5. A start past the per-repository limit, or of a running job's record, gets a card; starts in two repositories of the lane run
   together and their reservations together never pass the lane cap; two concurrent starts claim the ref once; a
   revoke racing a start leaves the ref unstarted.
8. A start with no model, with a queue's `default`, or with `sonnet` matches a lane stored with the full model ID.
9. A record edited on `origin` after approval brings back the card; the worktree starts at the exact commit the gate
   checked, even when `origin` moves between the check and the start.
10. A lane that expires while its job runs lets that job finish and starts no other; a lane that crosses midnight
    counts the new day's cap.
11. A start from chat, the CLI or the Workshop is never covered and leaves every lane as it was.
12. A lane proposed from the CLI stays pending until a Telegram approval (F-223-T09; a dashboard approval is refused); `nerv approve` refuses a lane;
    a Telegram tap on a lane no longer pending does nothing.
6. Spend: a held reservation of a timed-out lane job counts against the lane; a cap-refused job counts as a failed job
   and is not a success; lane budget is the minimum of job, lane and day caps.
7. A lane cannot be created, extended or widened through any executor tool (catalog check).

Across the join (service): the lane starter runs a three-step lane with a fake SDK; the first two run without
cards, a step edited on `origin` after approval brings back the card, and the ledger and job view name the lane.

## Owner questions (answered 2026-12-14: every recommendation adopted)

1. **May a lane also cover `coding.push_pr`?** Recommendation: **no** for now. Each PR keeps its card with the diff
   summary; the jobs still run without you, and you approve the pushes in one sitting. Revisit after a week of lanes.
2. **Only `claude-sdk`, or also the subscription `claude` runner?** Recommendation: **`claude-sdk` only**; the others
   have no dollar meter to cap. Owner: "Runner ok, but only api agents? future local?". So `claude-sdk` only for now;
   F-223-T07 adds lanes for local runners, capped by a job count and a time limit instead of dollars, after F-223-T03.
3. **Stop after two failed jobs in a row, or after one?** The F-223 record says one; today's request said two.
   Recommendation: **two**, with "no commit" counted as a failure. (A change to the record's Check.)
4. **May a lane span several repositories?** The F-223 record says one repository; today's request said a set.
   Recommendation: **yes**, as an ordered list of `repo:STEP` refs, one job per repository at a time. (A change to the
   record's Check.) Owner: "several", each project running one job at a time, in parallel across projects.
5. **"Next N steps in Workshop order": fixed when you approve, or live?** Recommendation: **fixed** when you approve,
   shown on the card; a live list would let a step added later by an agent's PR run without your look.
6. **Should a lane step whose task file changed after approval come back to you?** Recommendation: **yes**, per-job
   card for that step and the lane stops.
7. **Longest expiry?** Recommendation: **24 h**, default end of your day.
8. **Revoke: stop the running job too, or let it finish?** Recommendation: **let it finish**; stopping it is the
   existing *Stop job* card.
9. **Wait for B-387-T01 (spend and refused-job state) before building lanes?** Recommendation: **yes**: it is small,
   and without it a cap-refused job looks finished and could count as a success.
10. **Should only your tap in the dashboard or Telegram turn a lane on, with the CLI only proposing it?**
    Recommendation: **yes**: an agent with a shell could otherwise answer the CLI's `y` itself and approve many paid
    jobs at once.
11. **Add the lane starter (F-223-T06, about 2 h), since no queue starts jobs in the service today?** Recommendation:
    **yes**; without it a lane has nothing to cover.
