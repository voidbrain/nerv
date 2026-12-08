# Parallel work and model assignment

This optional workflow is adopted with `workItems.enabled` in `.harness.json`. Existing projects need no record migration until they opt in. It coordinates cooperating authorized agents; it is not a sandbox, identity provider, permission grant or guarantee of conflict-free merges. Read all applicable project rules before starting.

Moved to [shared claims](claims.md): "Shared claims".

## Records, tasks and source ownership

Keep one stable B-/F- outcome per defect or feature. Split large work into explicit tasks named `F-001-T01` (or `B-001-T01`), each with one goal, acceptance, dependencies, affected resources, validation, privacy and escalation conditions. A bug's reproduction, fix and acceptance tasks retain the original bug identity; its committed failing regression and independent-review requirements still apply. Completing tasks does not close their parent without the parent's full acceptance.

After adoption, `docs/work/records/ID.md` owns each active record; `docs/work/layout.json` owns the ledger introduction and section layout. `docs/BACKLOG.md` is the generated current-status view, preserving stable headings/links and the existing backlog checker. Edit record sources, not their generated copies. Local Markdown links are relative to each source file and are relocated when rendered into the ledger; migration verifies the exact round trip before writing. Titled/multiline/angle/escaped/parenthesized local destinations and reference usages (including shortcuts whose definitions occur elsewhere in the ledger) outside literal code are unsupported and require explicit migration review; the tool rejects them before creating sources rather than silently breaking navigation. The recap generator retains ownership of its marked derived block. Existing archives remain dated evidence, unchanged by migration. New records sort by ID within their B/F group; claim the named `contract:backlog-ids` resource before allocating IDs. Layout/roadmap/shared contracts need separately declared resource ownership too.

`node tools/work-items.mjs migrate` splits a supported ledger without changing its bytes and refuses existing destinations or unsupported grouping. Review the exact result before adoption. `build` regenerates the view; `check` validates source/view equality, task dependencies and model-profile structure. Run the existing backlog, dependency, queue, roadmap and archive checks too. Their status and acceptance rules remain authoritative. Adding a task creates no automatic queue priority or permission.

Store one JSON file per task in the configured tasks directory. Fields: `version: 1`, `id`, `parent`, `title`, `goal`, `status` (`planned`, `ready`, `implemented`, `verified`, `closed`), string arrays `acceptance`, `dependsOn`, `resources`, `capabilities`, `validation`, `escalation`, and a `privacy` string. A `dependsOn` entry is a step ID of this repository or `<repo>:<STEP-ID>` of another, and optional `externalMet` lists the external ones already met ([ordering](../backlog/ordering.md)). Optional `suggestedProfile` names an existing model profile. Optional `runner` records who runs the step: `owner`, `agent`, `night` (an unattended night run), `codex`, `gemini` or another lowercase kebab label of up to 40 characters; absent means unknown. Optional `areas` lists project areas the step touches (a non-empty list of up to 16 unique lowercase kebab labels of up to 40 characters); absent means untagged. Both are data for views such as a solution coordinator's lanes and groupings, never a requirement to fill, a claim or a permission. Optional `category` names the kind of work: `code`, `docs`, `research`, `evaluation`, `owner-check`, `night-run`, `purchase` or `hardware` (`npm run new -- step … --category C`); `check:work` refuses any other value. A project that has given every step a category sets `workItems.categoryRequired: true`, and from then on `check:work` and `npm run new` refuse an open step without one; verified and closed steps keep what they had. Optional `relates` settles a step that looks like another (`check:overlap`, F-129): a list of `{ "step": ID or <repo>:<STEP-ID>, "kind": "overlaps" | "supersedes" | "contradicts" | "distinct", "why": text }` ([steps](../backlog/steps.md), "Overlapping steps"). Validation strings describe reviewed checks; the tool does not execute them. A task becomes ready only after its scope, prerequisites and parent/human cues have been reviewed. Known source paths and `directory/**` scopes are resources; `contract:name` and `generated:name` identify shared boundaries/outputs. Unknown scope is a reason to serialize work, not assume independence.

## Landing queue

Parallel agents build in parallel; they land one at a time. Landing several PRs at once multiplies work: each merge puts every other open PR in conflict on the generated views, each update restarts its CI, and the runners and the shared machine fill up, so timing-sensitive tests fail that pass alone (observed 2026-11-23: up to 12 queued CI runs, about N×(N−1)/2 extra runs for N PRs, and failures that passed when rerun alone).

- **Each worktree installs its own dependencies.** Run `npm run deps:install` (`npm ci --prefer-offline`: from the npm cache when it can, so it is quick) in every new worktree, one `node_modules` per worktree; never link `node_modules` from another checkout: a linked install runs this branch against another branch's packages, and an install here deletes the other checkout's modules (the tool refuses a link, F-108-T02, F-117-T01).
- **Agents stop at ready.** Brief a sub-agent with `npm run new -- brief …` (the standard rules). An agent builds in its own worktree, runs the fast checks and the tests of what it changed, pushes, opens its PR with its evidence and marks it ready. It does not merge it, rerun CI on it or update it from `main` while it waits.
- **One lander.** One session (or the project's landing script) takes ready PRs in order: updates the next one from `main`, regenerates the generated views (resolving their conflicts by regenerating from all accepted sources, never by keeping one side), runs the slow checks the project requires (full tests, evaluations), lets CI run, reruns a known flake once, and merges when every check passed on a head that is up to date with `main`: checks that ran against an older `main` do not count (`merge-when-green.mjs` updates a PR that is behind and waits for its new checks). Then the next one.
- **At most two PRs in CI.** The one being merged and the next one warming up. Order is the order PRs became ready, unless the owner reorders it.
- **One heavy local run per machine.** Full test suites and evaluations that share one machine run one at a time (a lock file names the holder); fast checks may run in parallel.
- **A real failure goes back.** A failure that is not a known flake takes the PR out of the queue and back to its owner with the failing output; the queue goes on with the next one. A flake that recurs gets its own bug record.

## Batches

- **Closed batches of ~10 steps.** An agent queue works in closed batches of about 10 steps, taken from the solution order (the coordinator's `work_graph` order, shown in the Workshop). Skip the steps another running batch holds and the steps that depend on them, and prefer steps that touch different files.
- **Frozen at start.** A batch is frozen when it starts; new work goes to the next batch. A second or third agent gets the next ~10 steps; the whole list is not split up front.
- **Closing sweep.** Each batch ends with a closing sweep: one records-only PR per repository that closes the batch's steps whose acceptance is automated and whose PR merged on green CI, citing the PR and the CI run. It lists the steps kept `implemented`, with the reason (a live, visual, device or owner check). Closing sweeps and verify sweeps also close a record, whoever created it, once every one of its steps is closed and the record's Check row is met, citing the steps' evidence in the record; a record whose Check needs the owner, a device or a live check stays open, with that reason.
- **Clean up.** Remove the batch's worktrees and merged branches, local and remote, only those the batch created.
- **Report.** Report per step: its PR and status, the follow-ups, changed test expectations and owner questions.

## Where a queue lives

- A project names where its agent queues live in a project line. Which steps a queue holds is a plan: it lives in git (the solution order or the project's order file) and changes by PR. Progress (running, done, questions) is operational state, kept by a tool. Who holds a step is the claims branch.
- Queue data is JSON or a tool's store; prose (the handover note, the report) is Markdown. A queue links each repository's AGENTS.md and copies none of its rules.

## Handover

- **Batch boundary only.** A queue moves to another agent only at a batch boundary, once the outgoing agent's batch has its closing sweep, clean-up and report done.
- **Handover note.** The outgoing agent writes a handover note in the queue file listing:
  - the repositories handed over;
  - its open PRs and worktrees, if any, with their state;
  - steps blocked, with what they wait on;
  - the owner questions still open;
  - the next batch, taken from the solution order;
  - anything the incoming agent must leave untouched (for example a live service install folder, the owner's tokens or a primary checkout).
- **Repository rules win.** The incoming agent reads each repository's `AGENTS.md` and session-start procedure before its first task there; those rules win over the queue file's general rules.
- **Confirm takeover.** The incoming agent confirms the takeover in the queue file before starting.
- **One agent per queue.** One agent runs a queue at a time; two agents do not work on the same repository's batch.

## Model suitability and delegation

A model, pilot, host and execution permission are separate choices. Required capabilities and evaluation evidence are more useful than parameter-count minimums or permanent provider rankings. Every model follows the same task, privacy, test and review requirements. Never grant a local/cheap model broader permissions to compensate for weak tool use.

The configured profiles JSON has `version: 1` and a `profiles` array. Each profile has `id`, exact `model` description, `status` (`candidate` or `qualified`), `capabilities` and `evidence` arrays. Record model/version, quantization, runtime, context/concurrency budget, hardware and evaluation date/scope in its evidence; never store credentials or private prompts. Candidate means unmeasured/unqualified, not a minimal capable model. Qualified requires actual reviewed evidence for the named capabilities; schema validation cannot certify its quality. Reevaluate after material model/runtime/context changes.

`acquire --profile PROFILE` rejects unqualified profiles or missing task capabilities. Omitting the option claims work without assigning a model; it does not choose one automatically. A suggested profile is advisory, never a measured pass or execution request. Model/host adapters and command runners remain project-owned; this tool runs none. Keep task context bounded, inspect the diff and run meaningful acceptance. Escalate ambiguity, repeated failures, tool misuse, context loss or higher-risk changes to an appropriate reviewer/model within existing privacy authorization. A larger model is not automatically a better reviewer, and a fallback never silently sends local-only content to a cloud service.

Upfront feature plans (optional): [parallel-work-plans.md](parallel-work-plans.md).
