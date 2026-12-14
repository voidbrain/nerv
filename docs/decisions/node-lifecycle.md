# Service lifecycle ownership and recovery (F-005-T01)

2026-11-10, baseline main `d869d8c`. This extends the [bootstrap contract](node-bootstrap.md) with implemented **review-only** install/update/uninstall and recovery decisions. It does not extend `nodes apply`, modify existing `service` commands, observe a host, write a receipt or operate an OS service. Fresh-files bootstrap remains the only automated target mutation in `nodes`.

## Why a separate contract

The existing `service` commands render known runtime paths, refuse overwriting a current definition and retain data on uninstall. They also replace legacy Nodo definitions during install and have no fenced lifecycle journal. Reusing them unconditionally in bootstrap would lose the fresh-profile promise and allow another profile's service to be changed. Keep their manual operating procedure unchanged; a future adapter must enforce this contract before reaching them or implement its own fixed service steps.

Alternatives considered: automatically adopt an existing definition by its filename; reject because names prove neither profile nor user ownership. Automatically replace legacy services; reject because migration needs a separate review. Treat a dead PID or lease expiry as permission to retry; reject because descendants/effects can survive. Make this first slice a live installer; defer until target/profile intent and an independently reviewed execution adapter are available. Reconsider exact-byte comparison when supporting older renderers or externally managed definitions, through an explicit versioned ownership adapter rather than a relaxed path match.

## Review interfaces and supplied evidence

`nerv nodes lifecycle-plan --input FILE [--out FILE]` validates a bounded JSON input and returns a canonical digest, expected service-definition digest, blockers, ordered effect descriptions and recovery requirements. The returned `execution` is always `adapter-not-implemented`, even with no blockers. It runs no target, Git, model, database or service command. Its input contains:

| Field | Contract |
|---|---|
| `inspection` | Existing validated local/SSH `nodes inspect` report, at most 24 hours old |
| `action` | `install`, `update` or `uninstall` |
| `checkout`, `home`, `node` | Canonical absolute Unix paths; separate checkout/data below inspected user home; bootstrap journal excluded |
| `revision` | Reviewed installed source's full 40-character commit; the adapter must observe it, not trust its format |
| `nextRevision` | Required only for update; distinct reviewed full commit; compatibility must be checked before mutation |
| `additionalProfile` | Explicit boolean; true blocks every service action |
| `evidence.current`, `evidence.legacy` | `{ "state": "absent" }`, `{ "state": "unknown" }` or `{ "state": "file", "digest": "64 lowercase hex characters", "uid": 501, "mode": 384 }`; mode is numeric permission bits (384 = 0600) |
| `evidence.session` | `available`, `unavailable`, `unknown`; actual current-user service session, never inferred from OS alone |
| `evidence.registration` | `absent`, `matching`, `other`, `unknown`; manager state, separate from on-disk definition |
| `evidence.runtime` | `stopped`, `running`, `unknown`; includes handler and descendants, never inferred from a missing definition |
| `evidence.profile` | `matching`, `other`, `unknown`; selected config/base/private path ownership, including no symlinks |
| `evidence.source` | `clean`, `dirty`, `unknown`; checkout and installed revision evidence |
| `evidence.pending` | `none`, `unresolved`; target-local per-user journal/resource evidence |

These are **supplied attestations**, not an implemented evidence collector or authenticated proof. All evidence must describe the same target/user and observation as `inspection`. Do not fill unknowns with optimistic defaults. The current generic probe does not collect this lifecycle evidence. Actual reports/inputs and stopped-process reasons stay private outside git; outputs use exclusive mode-0600 files. Unknown/private extra fields are discarded, never incorporated into the plan.

macOS and Linux compare existing definitions against the exact current `renderService` output for the selected data/checkout/Node paths, plus matching unprivileged UID and private permissions. Tests exercise the actual renderer/ownership join on both managers. The resource is target-local `user-service:UID:PLATFORM`; different profiles on one target contend for the same service. The plan digest also binds the target locator, inspected identity and every validated evidence field. Another manager registration, legacy definition, unknown ownership, dirty checkout, live runtime or unresolved operation blocks planning. Install requires both current definition and registration absent; update/uninstall require an exact owned definition. A stopped unloaded owned definition may be reconciled when manager registration is absent.

Windows Task Scheduler ownership is deliberately unsupported here: a task XML references a separate launcher, and matching a unit/plist digest would not establish that join. Existing Windows manual service support remains unchanged. No remote target is selected.

## Execution adapter acceptance, still unimplemented

An adapter must freshly inspect same-user paths/ownership without symlinks, current/legacy definitions and manager registration, and validate the authenticated runtime/base/revision. It must distinguish unavailable sessions/permissions from absence. It must compare exact observations under the target-local lifecycle resource before each effect, not replay saved command text. Pin source/lifecycle protocol compatibility and validate builds/dependencies before registration. No root/system service, automatic linger, second-profile service or legacy migration is authorized.

Before effects, atomically accept a digest-bound operation and acquire a monotonic fence/nonce. Record each started effect before running it and each observed completion afterwards. A crash between effect and receipt is uncertain. Persist terminal completion and release ownership in one transaction. Return cached receipts for replay; never restart uncertain, completed or released digests. Bound commands/output (the process-list read keeps only the pid and parent of a process that is not NERV's own, so it stays inside the bound whatever the number of processes; a command past its bound is named), preserve narrow environments and never expose credentials in commands or reports. A failed service install must not delete a changed/foreign definition during cleanup.

Update requires a consistent private data backup and migration/rollback compatibility review; it retains configuration, keys and logs. Build failure or missing post-start acceptance is uncertainty, not success or permission to downgrade. Database rollback remains F-062. Uninstall removes only the exact owned service definition after observed unregistration and stopped descendants; data, checkout, keys and logs remain. No automatic rollback, recursive deletion or credential revocation follows uninstall.

## Recovery decision, no journal mutation

`nerv nodes lifecycle-recovery-check --receipt FILE --evidence FILE [--out FILE]` returns `execution: none` and a decision. Receipt fields are `digest`, target-local `resource`, positive safe-integer `fence`, 32-lowercase-hex `nonce` and `state` (`accepted`, `running`, `completed`, `uncertain`, `released`, `refused`). `refused` is a terminal update outcome: the rehearsal reported a blocker before the checkout changed and the claim was released ([upgrade decision](node-upgrades.md)); like `completed` it needs no release.

For a nonterminal receipt, evidence must match all four ownership fields exactly. Missing explicit `handlerStopped`, `descendantsStopped` or `operatorConfirmed: true` retains ownership. A release recommendation also requires a nonempty bounded single-line `reason`. Lease expiry, PID absence or elapsed timeout is insufficient. Completed/released receipts only return their stored state, never authorize new effects.

A future durable adapter must compare the returned **entire snapshot** in a transaction against the current receipt/resource and only then mark released. This pure decision does not perform that compare-and-swap, check process liveness, stop descendants or release a lock. Release preserves historical receipts and observed effects; a stale decision must fail after another operation changes the fence/nonce/state. A new plan needs fresh evidence and reconciliation, not an automatic retry.

## Acceptance and next decision

Neutral automated tests establish validation, exact-renderer/profile ownership, canonical digest sensitivity, private CLI file handling, no target commands and recovery recommendations. They do not establish actual launchd/systemd ownership, process liveness, durable lifecycle execution or any device/pairing result. F-005 remains open.

For the next local Mac acceptance slice, the owner must choose whether to pair the already-created isolated files-only profile or work toward service management of the existing default installation. The former remains non-running without an explicit foreground/pairing plan and can never install a second service; the latter needs separate existing-service evidence and the execution adapter above. No pairing, service replacement or remote host is authorized by this contract.

## Local Mac execution slice — 10 November 2026

The owner subsequently selected this Mac's existing default profile and authorized service work. `lifecycle-inspect/apply/status/release` now implement that local slice; the earlier `lifecycle-plan/recovery-check` commands retain their review-only contract. No additional profile, system daemon, automatic legacy replacement, linger or Windows/Linux execution adapter is added.

Actual collection binds canonical source/Node/profile paths, private configuration/token/base identity, schema, clean revision, GUI session, exact rendered definition, manager arguments/environment, process tree and authenticated doctor revision. Public base.pub retains its standard644 convention; credentials remain private and key halves must match. A private per-user journal records monotonic fencing and started/completed effects. Uncertain/released/completed replay never restarts effects, and normal startup consults the same retained resource. Its own start requires the exact manager PID/definition, current source/profile and matching live handler birth/argv identity; ownership is checked again after asynchronous verification.

Independent review rejected missing ordinary-startup fencing and marker-only update compatibility. Committed failing regressions8683354 precede their fixes6eda9b7. The supported update boundary now compares the actual schema and every changed Git path with rename detection disabled. Only documentation/README changes are admitted; all executable/dependency/configuration changes remain blocked under F-005-T06. A rename bypass has committed failing regressiond330735 and unchanged-test fix2ab189f. This deliberately limited update path does not establish arbitrary application migrations or rollback compatibility.

Neutral fixtures exercise the production command adapter, manager/process parsing, authenticated doctor and real SQLite/credential backups, alongside real handler interruptions, concurrent writers, stale recovery and cached replay. Exact2ab189f independent follow-up reports no remaining blockers within the restricted scope,22/22 tests passing. Actual launchd startup and full target lifecycle acceptance remain separate; see [review](../reviews/2026-11-10-mac-service.md). F-005 remains open for application updates and platform/device acceptance.

Actual selected Mac acceptance now passes under PR253/full CI42874665479: [dated service evidence](../acceptance/node-service-2026-11-10.md). This supersedes the pending target check above only for its named operations; executable/schema and other platform/device acceptance remain open.

## Stopping for an update: running agent work, signalling authority and release — 9 December 2026

B-270: a descendant still exiting when the service left launchd failed the stop at once and fenced every later update. The owner decided (2026-12-09, "Wait for the jobs") that an update waits for running agent work and never kills it, and that forced stopping is limited to the service's own processes.

**Running coding-agent jobs refuse the update.** A stop, update or uninstall plan is blocked while an EVA job receipt (`eva_jobs`) is `running`. The refusal names the jobs and how to retry: wait for them to finish (`nerv eva jobs` lists them and marks a job whose runner stopped as interrupted), then run `nerv update` again. `nerv update` refuses before it stops anything, so NERV keeps running. The stop step checks again just before it unregisters the service: a job started after the stop was accepted ends the stop as `refused` (the receipt keeps the same message, the claim is released, nothing is stopped). The guarantee that running agent work is never ended rests on these checks: on Linux, `systemctl --user disable --now` lets systemd end the unit's whole cgroup, detached job trees included (the unit sets no `KillMode`), and on macOS a job would lose its runner with the service.

**Signalling authority.** The stop may signal only the service's own processes: planned pids in the process group led by the pid the service manager reports for the service (`servicePid`, from `launchctl print` or systemd's `MainPID`; launchd and systemd start the service as a group leader). The group is read before the service is unregistered; if the manager's pid does not lead its group, nothing is signalled. Never signalled: a detached tree (an EVA job's sandbox, any child started with its own group), a foreground root that is not the service (`nerv serve`, `nerv launch`, a test's `node src/cli.ts serve`) or its children, a pid outside the plan. Windows has no process groups, so a Windows stop signals nothing and only waits.

**Timings.** Once the manager reports the service absent, stopped and without pids (polled up to 20 s), the planned pids get 3 s to exit on their own, then SIGTERM and 3 s, then SIGKILL and 1 s. Any planned pid still alive at the end, signalled or not, fails the stop.

**Identity check.** Before unregistering, the stop records each own pid's identity: its start time and arguments (`ps -o lstart= -o args=`, hashed, as for the handler). Immediately before each signal the pid must still be in the service's group and its identity must equal the record; a reused pid or an unreadable identity is never signalled. A pid the handler may not signal (EPERM) counts as alive.

**What apply's evidence must match (B-286-T01).** Apply inspects again and refuses with "Service evidence changed; make a fresh plan" unless everything the plan observed matches: revision, schema, profile, definition, registration, runtime, the service manager's pid, session, clean checkout, legacy and pending state, running agent jobs, build and prerequisites, and the handler. The one field left out is the service's process list: its children (a tools process, a model call) start and end on their own, so a child started or ended between preview and apply never refuses the stop, and a stop signals the children it finds at the stop as well as those planned (each in the service's process group, each identity read before the signal). A restarted service has another pid and still refuses.

**A failed stop and its release.** A stop that fails after acceptance leaves its receipt `uncertain` under its fence, with recovery naming `nerv update --release-stop FENCE`; a stop refused before acceptance (no receipt, for example "Service evidence changed; make a fresh plan") is reported as refused, nothing stopped. `nerv update` names an unresolved stop and lists what is still alive: the handler that ran it, each planned pid and the service if it is registered or running again. Only when nothing is does it print the release command. `nerv update --release-stop FENCE` observes everything again and releases through `releaseObservedService`, which keeps the transactional checks above: the service unregistered and stopped, the exact digest, resource, fence and nonce compared with the stored receipt and the resource row in one journal transaction, the handler dead; the release is recorded and receipts are kept. Handler and descendant evidence comes from that fresh observation, not from the operator; the typed fence, which must equal the held stop's, counts as the operator's confirmation (`operatorConfirmed`).
