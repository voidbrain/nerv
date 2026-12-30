# Actions in EVA instances: class map and base plan (`F-049-T15`)

Planning note, 20 December 2026. It maps every action and tool to the EVA class it is admitted to, and to the receipt, events and limits of that class, and it plans the macOS, Linux (`bwrap`) and Windows bases. **It builds nothing and enables nothing.** `F-049-T16` (macOS, read-only and local classes) and `F-049-T17` (Linux and Windows, remaining classes) build from it. Contract: [eva-runner.md](eva-runner.md); Linux mechanism: [eva-linux-enforcement.md](eva-linux-enforcement.md).

**Open** (F-049-T19): may the read-only and local groups run in EVA instances on macOS before the job user `_nervjob` is set, with containment best effort until then? Owner, 2026-12-30 in chat: "groups 1 and 2 ok". The page he answered did not say that this loosens a protection, so he is asked once more, by name; nothing starts before.

## Where actions run today

- Built-in tools (`builtinTools` in `src/executors.ts`) run **in the scheduler process**, after the gate: `Ledger.propose` and `Ledger.authorize` decide, the executor then runs in process. The dashboard says so for EVA-02.
- Only three things run in an EVA instance: MCP tool servers (`nerv eva run-tools-03`, `runToolsProcessInEva03`), the script-plan worker (`src/script-plan.ts`, class `eva-03`) and the first EVA job on Calvary (`F-049-T12`). All are `eva-03`.
- Admission (`admitEvaJob`, `src/eva-classes.ts`) already exists as data and tests; nothing calls it for built-in tools.

## How a class is chosen

One rule, no per-tool table to keep in sync. It is the rule `admitEvaJob` (`src/eva-classes.ts`) applies; admission compares two classes and either admits or refuses, it never moves a job to another class.

1. **Needed class**, from the effect (`minimumClassForJob`): `read` and `write-local` → `eva-00`; `write-external` → `eva-01`; `irreversible` and `physical` → `eva-02`. Tainted input on a `read` or `write-local` effect → `eva-03` (`executorOf`, `src/policy.ts`; a `read` of a tool marked `allowTainted` is the exception there).
2. **Ceiling**, the most confined of: the stage or proactive executor (`prototype → eva-00`, `test → eva-01`, `production → eva-02`; a proactive sortie of a non-Production pilot → `eva-00`), the pilot's own class (`evaClass`) and the tool's grant class (`tool.eva`), when set. Tainted local work sets the ceiling to `eva-03`.
3. **Refusal** (`blocked: 'isolation'`): a needed class above the ceiling is refused; so is a requested class above the ceiling or below the effect's minimum. Otherwise the job runs in the requested class, or in the needed class when none is requested. So a `write-external` action under a prototype pilot is refused, not run in `eva-00`; Balthasar likewise rejects an external effect in an `eva-00` executor (`balthasar`, `src/policy.ts`).

Pattern (Green, Orange, Blue) is separate: it decides who approves, the class decides where it runs.

## Map: built-in actions to classes

"Minimum class" is the needed class of rule 1; tainted input on a local effect raises the need to `eva-03`. A pilot, stage or tool ceiling below the minimum refuses the job; it never runs it in a lower class. Class limits are in the next section.

| Group | Tools | Effect | Minimum class | Notes |
|---|---|---|---|---|
| Local reads | `reminders.list`, `memory.recall`, `docs.list`, `docs.show`, `docs.compute`, `sorties.explain`, `approvals.list`, `agency.status`, `work.agenda`, `tools.read`, `lists.show`, `batteries.list`, `batteries.due`, `pantry.check`, `fpv.blackbox_report`, `fpv.wiring_answer`, `solution.runner_suggest`, `printer.status` | read | `eva-00` | `printer.status` (F-087-T11) reads a device on the home network, so it stays on the base the printer is on. The others read pinned inputs the job is handed; no NERV state mount, so the scheduler passes the data in (as `work.agenda` already does). |
| Local writes | `reminders.add/update/cancel/restore`, `memory.remember/edit/forget(_episode)/restore_episode`, `docs.save/edit/forget`, `lists.add_items/set_done/remove_item`, `settings.schedule`, `pilots.*`, `batteries.chat/resistance`, `fleet.chat`, `fleet.print`, `pantry.purchase/shelf_life`, `fpv.import_build/add_doc`, `queue.start_batch/set`, `coding.start_job/stop_job/followup_job`, `lane.approve` | write-local | `eva-00` | The instance computes the change and returns it; the **write into NERV state stays in the scheduler**, under the grant, because no class may mount NERV state. |
| Outside reads | `gmail.search`, `gmail.read`, `weather.forecast` | read, `outside` | `eva-01` (network grant), `eva-03` once tainted | The effect alone needs `eva-00`, but `eva-00` denies the network: these reads need an `eva-01` tool class with an endpoint grant (egress proxy on macOS), so a ceiling below `eva-01` refuses them. Their result taints the sortie. |
| External writes | `gmail.draft`, `kaji.run`, `coding.push_pr`, `coding.install_package`, `coding.approve_pr`, `solution.*_pr`, `bambu.handoff`, `browser.click`, `github.update_branch`, `github.rerun_failed`, `github.land_pr`, `github.train_add` | write-external | `eva-01` | Network only to the granted endpoint; credentials only through a scoped proxy, never in the instance. Most are `card: true` or `owner: true`: the card comes first, the instance runs after the grant. |
| Desktop recording | `desktop.record` | write-local, `outside` | `eva-00` | It captures this machine: like `desktop.replay`, it stays on the base the device is on. |
| Irreversible and physical | `gmail.send`, `desktop.replay`, `printer.start`, `printer.pause`, `printer.resume` | irreversible, physical | `eva-02` | Always Blue. One exception to the card, not to the class (owner 2026-12-22, F-087-T16): a pause of the print on the owner's own words in chat ([print hand-off decision](bambu-print-handoff.md)). `desktop.replay` and the `printer.*` tools act on this machine or a device: they stay on the base the device is on. |
| Unregistered tools | any tool without a registration | treated as irreversible | `eva-02`, Blue | Never auto-granted. |
| MCP and skill tools | tools of `src/tools-process.ts`, script-plan workers | granted per tool (`tool.eva`) | the grant's class, `eva-03` if tainted | Already in an instance (`eva-03`). |

## Receipt, events and limits per class

**Receipt:** every instance gets a durable receipt and an exclusive resource lock before it runs (`eva_jobs`, `EvaJobs` in `src/eva-jobs.ts`); a replay of a job ID never runs; a killed runner leaves the receipt `running`/`uncertain` until `nerv eva reconcile`. The same receipt applies to every class; the action's own ledger row (`Ledger.propose`/`authorize`, grant ID) is linked to it by sortie.

**Events:** `eva03.started`, `.completed`, `.failed`, `.timed`, `.cancelled`, `.recovered`, `.reconciled` (`src/events.ts`) on the job's sortie. They are named `eva03` for the class they were built for; `F-049-T16` decides whether to rename them to a class-neutral `eva.*` family (with a migration of stored events) or to carry the class in the payload. Until then no action outside `eva-03` emits them.

**Limits** (`EVA_CLASS_SPECS`, `src/eva-classes.ts`), per instance; machine limits come from `config.json` `eva.limits` through `EvaPool` (waiting in order, refused when it can never fit):

| Class | Filesystem | Network | Credentials | CPU s | Memory MB | Processes | Wall |
|---|---|---|---|---|---|---|---|
| `eva-03` | ephemeral, read-only inputs | deny | none | 30 | 256 | 8 | 30 s |
| `eva-00` | ephemeral workspace | deny | none | 60 | 512 | 16 | 60 s |
| `eva-01` | scoped workspace | granted endpoints only | scoped proxy | 180 | 1024 | 32 | 180 s |
| `eva-02` | granted workspace | granted ports | by grant | 300 | 2048 | 64 | 300 s |

No class mounts `$HOME`, NERV state or grader paths.

**Gaps this plan leaves to later steps**

- Writes to NERV state from `write-local` actions need an explicit return channel (instance returns a result frame, scheduler applies it); `F-049-T16` designs and tests it per class.
- Tools whose work is only a SQLite write and takes microseconds may cost more as an instance than the write: `F-049-T16` measures the overhead before moving them; a group that fails that measure is recorded here with its reason, not moved silently.
- The `eva01`/`eva02` network path on macOS depends on the egress proxy (see eva-runner.md) and cannot filter by host without it.

## Base plan

| Base | State today | Plan | Step |
|---|---|---|---|
| **macOS** (primary base) | Seatbelt profile and runner: `eva-03` runs MCP tools and scripts; `eva-00`..`eva-02` built in `runEvaJob`, gate tests 1–5 on `eva-03`. Containment is best effort until the dedicated job user (`_nervjob`) is set. | First base for actions: `eva-00` read-only and local groups, with receipt, events and limits and a join test across scheduler, runner and ledger per group. | `F-049-T16` |
| **Linux** (`bwrap`; Calvary, CI) | `buildEvaBwrapArgs`; gate tests 1–5 run in Linux CI; `eva-03` ran on Calvary (`F-049-T12`). `eva-01`/`eva-02` share the host network until the egress proxy lands. | Same groups as macOS after it, with the same join tests; `eva-01` and `eva-02` run only where the proxy exists. | `F-049-T17` |
| **Windows** | No enforcement mechanism chosen. The runner refuses with `EvaSandboxUnavailableError`; no action runs in an instance (the descendant tracker already notes there is no `ps`). | Stays refused. `F-049-T17` writes the options (for example AppContainer, job objects, Windows Sandbox, WSL2 with `bwrap`) against the eva-runner.md boundaries, each with its limits, for the owner to choose; it builds only the chosen one. | `F-049-T17`, owner choice first |

**Owner decisions this note does not take.** Any change to which bases can run actions (enabling Windows, or running a class on Linux before the egress proxy) goes to the owner first; until the owner decides, Windows runs none and every unsupported host fails closed.

🧑 **Owner question: macOS without the dedicated job user.** Containment on macOS stays best effort until `_nervjob` is set. Whether `F-049-T16` may run the `eva-00` groups on macOS before `_nervjob` exists, or waits for it, is the owner's choice; it is asked in `F-049-T19`, and `F-049-T16` depends on that answer.
