# Parallel work and model assignment

This optional workflow is adopted with `workItems.enabled` in `.harness.json`. Existing projects need no record migration until they opt in. It coordinates cooperating authorized agents; it is not a sandbox, identity provider, permission grant or guarantee of conflict-free merges. Read all applicable project rules before starting.

Moved to [shared claims](claims.md): "Shared claims".

## Records, tasks and source ownership

Keep one stable B-/F- outcome per defect or feature. Split large work into explicit tasks named `F-001-T01` (or `B-001-T01`), each with one goal, acceptance, dependencies, affected resources, validation, privacy and escalation conditions. A bug's reproduction, fix and acceptance tasks retain the original bug identity; its committed failing regression and independent-review requirements still apply. Completing tasks does not close their parent without the parent's full acceptance.

After adoption, `docs/work/records/ID.md` owns each active record; `docs/work/layout.json` owns the ledger introduction and section layout. `docs/BACKLOG.md` is the generated current-status view, preserving stable headings/links and the existing backlog checker. Edit record sources, not their generated copies. Local Markdown links are relative to each source file and are relocated when rendered into the ledger; migration verifies the exact round trip before writing. Titled/multiline/angle/escaped/parenthesized local destinations and reference usages (including shortcuts whose definitions occur elsewhere in the ledger) outside literal code are unsupported and require explicit migration review; the tool rejects them before creating sources rather than silently breaking navigation. The recap generator retains ownership of its marked derived block. Existing archives remain dated evidence, unchanged by migration. New records sort by ID within their B/F group; claim the named `contract:backlog-ids` resource before allocating IDs. Layout/roadmap/shared contracts need separately declared resource ownership too.

`node tools/work-items.mjs migrate` splits a supported ledger without changing its bytes and refuses existing destinations or unsupported grouping. Once the records are files, `migrate` converts each Markdown record to `<ID>.json` and prose `<ID>.md` instead, refusing any record whose conversion would lose words (F-125-T04). Review the exact result before adoption. `build` regenerates the view; `check` validates source/view equality, task dependencies and model-profile structure. Run the existing backlog, dependency, queue, roadmap and archive checks too. Their status and acceptance rules remain authoritative. Adding a task creates no automatic queue priority or permission.

Store one JSON file per task in the configured tasks directory. Fields: `version: 1`, `id`, `parent`, `title`, `goal`, `status` (`planned`, `ready`, `implemented`, `verified`, `closed`), string arrays `acceptance`, `dependsOn`, `resources`, `capabilities`, `validation`, `escalation`, and a `privacy` string. A `dependsOn` entry is a step ID of this repository or `<repo>:<STEP-ID>` of another, and optional `externalMet` lists the external ones already met ([ordering](../backlog/ordering.md)). Optional `suggestedProfile` names an existing model profile. Optional `runner` records who runs the step: `owner`, `agent`, `night` (an unattended night run), `codex`, `gemini` or another lowercase kebab label of up to 40 characters; absent means unknown. Optional `areas` lists project areas the step touches (a non-empty list of up to 16 unique lowercase kebab labels of up to 40 characters); absent means untagged. Both are data for views such as a solution coordinator's lanes and groupings, never a requirement to fill, a claim or a permission. Optional `category` names the kind of work: `code`, `docs`, `research`, `evaluation`, `owner-check`, `night-run`, `purchase` or `hardware` (`npm run new -- step … --category C`); `check:work` refuses any other value. A project that has given every step a category sets `workItems.categoryRequired: true`, and from then on `check:work` and `npm run new` refuse an open step without one; verified and closed steps keep what they had. Optional `relates` settles a step that looks like another (`check:overlap`, F-129): a list of `{ "step": ID or <repo>:<STEP-ID>, "kind": "overlaps" | "supersedes" | "contradicts" | "distinct", "why": text }` ([steps](../backlog/steps.md), "Overlapping steps"). Validation strings describe reviewed checks; the tool does not execute them. A task becomes ready only after its scope, prerequisites and parent/human cues have been reviewed. Known source paths and `directory/**` scopes are resources; `contract:name` and `generated:name` identify shared boundaries/outputs. Unknown scope is a reason to serialize work, not assume independence.

## Free the lane's disk

Every worktree holds its own install (one `node_modules` per worktree: [landing queue](parallel-work-landing.md)) and often build output beside it. On 2026-12-15 about twenty idle lanes, 0.4–1.5 GB each, filled a 926 GB disk and stopped every agent mid-commit (F-147). So an agent removes its worktree's installs and build output (`node_modules`, `dist`, `.angular/cache` and the like) once its work is committed and pushed, and removes the worktree itself once its branch is merged (the lander does that for the PRs it lands). A fix after review reinstalls with `npm run deps:install`, quick from the npm cache. The primary checkout and a worktree another session is using keep theirs.

`npm run worktree:sweep` (`tools/worktree-sweep.mjs`, F-147-T02) lists every worktree of the repository with the size of its installs and build output and says what it would do; with `-- --apply` it frees them in each worktree that is clean, pushed, idle for 30 minutes (`--idle N`) and no process uses (its working folder or an open file is inside), and removes a worktree whose branch is merged (on origin, with commits of its own, all on the default branch; never a detached worktree). It never touches the primary checkout, a locked, dirty or unpushed worktree, or one a process uses, and checks the processes again just before it acts.

The install (`npm run deps:install`) refuses to start below `disk.minFreeGB` of free disk (`.harness.json`, default 10 GB), and a project runs `node tools/worktree-sweep.mjs --check-disk` before other heavy work (full tests, browser runs, builds); `check:freshness` lists the other worktrees holding installs (the sweep gives their sizes) (F-147-T03).

## Landing queue

Moved to [landing queue](parallel-work-landing.md): "Landing queue" (F-133).

## Batches

Moved to [queues and handover](parallel-work-queues.md): "Batches" (F-133).
- NERV's Queue A batches each carry at least one Bricks interim replacement (an interim line of `docs/work/records/F-178.md`, owner 2026-12-11 "force adoption") until the list is empty, first F-164-T48 (the Graph on bx-work-graph). <!-- project -->

## Where a queue lives

Moved to [queues and handover](parallel-work-queues.md): "Where a queue lives" (F-133).

## Handover

Moved to [queues and handover](parallel-work-queues.md): "Handover" (F-133).

## Model suitability and delegation

A model, pilot, host and execution permission are separate choices. Required capabilities and evaluation evidence are more useful than parameter-count minimums or permanent provider rankings. Every model follows the same task, privacy, test and review requirements. Never grant a local/cheap model broader permissions to compensate for weak tool use.

The configured profiles JSON has `version: 1` and a `profiles` array. Each profile has `id`, exact `model` description, `status` (`candidate` or `qualified`), `capabilities` and `evidence` arrays. Record model/version, quantization, runtime, context/concurrency budget, hardware and evaluation date/scope in its evidence; never store credentials or private prompts. Candidate means unmeasured/unqualified, not a minimal capable model. Qualified requires actual reviewed evidence for the named capabilities; schema validation cannot certify its quality. Reevaluate after material model/runtime/context changes.

`acquire --profile PROFILE` rejects unqualified profiles or missing task capabilities. Omitting the option claims work without assigning a model; it does not choose one automatically. A suggested profile is advisory, never a measured pass or execution request. Model/host adapters and command runners remain project-owned; this tool runs none. Keep task context bounded, inspect the diff and run meaningful acceptance. Escalate ambiguity, repeated failures, tool misuse, context loss or higher-risk changes to an appropriate reviewer/model within existing privacy authorization. A larger model is not automatically a better reviewer, and a fallback never silently sends local-only content to a cloud service.

Upfront feature plans (optional): [parallel-work-plans.md](parallel-work-plans.md).
