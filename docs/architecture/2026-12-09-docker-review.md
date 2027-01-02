# Architecture review: NERV and the live index in Docker

Date 2026-12-09. Baseline: `main` at `11a3dd6c`. Requested by the owner on 2026-12-04 ("Docker for NERV and the live index"). Procedure: [architecture review](../agents/architecture-review.md). Result: **retain** the native services; a container is worth an experiment only on a Linux base, and only if a need appears (below). The owner decides.

## Scope

In scope: how NERV runs on a base (install, lifecycle update, data, local models, host features) and whether a container would serve it better; the coordinator live index only where it sits next to NERV. Out of scope: building images, CI containers (the test suite already runs on hosted Linux runners), and the live index's own design, which its own repository owns.

Inspected: `src/service.ts`, `src/node-lifecycle-*.ts`, `src/install-move.ts`, `src/update-cli.ts`, `src/eva-runner.ts`, `src/desktop-*.ts`, `src/model-setup.ts`, `src/snapshots.ts`, [runtime](runtime.md), the decisions [node lifecycle](../decisions/node-lifecycle.md), [runtime boundaries](../decisions/runtime-boundaries.md), [EVA macOS enforcement](../decisions/eva-macos-enforcement.md) and [Mac operating conditions](../decisions/mac-operating-conditions.md).

## How NERV runs today

- One service per base: launchd on macOS (`io.nerv.agent`), a systemd user unit on Linux, a logon task on Windows, each running `node --use-system-ca src/cli.ts serve` from the install folder (`~/.nerv-app`), with data in `~/.nerv`.
- Updates go through the lifecycle: fetch into the install folder, preview, refuse before stopping, stop, backup, rehearsal, build, start, verify, and put the old revision back on a late failure. It is fenced and journaled in `~/.nerv-lifecycle`.
- SQLite on the local disk, one writer ([runtime](runtime.md): "never a database file mounted over the network"); nightly snapshots and off-host copies.
- Local models through Ollama on the host (Metal on Apple silicon).
- Host features: desktop control and recording (macOS Accessibility, the service's own `node` holds the grant), EVA jobs confined with `sandbox-exec` on macOS and `bwrap` on Linux, the browser adapter, notifications, the slicer hand-off.
- The live index runs beside it as its own launchd service (`io.voidbrain.coordinator-index`), from its own checkout, with its own data.

## The questions

| Question | Evidence | Weighs |
|---|---|---|
| What would a container solve now? | No measured failure points at the host setup: the last service incidents were a pulled checkout the service did not run (solved by the install folder) and fences after interrupted moves (solved in the lifecycle). Installing on a new base is `npm ci`, `npm run build`, `nerv init`, `nerv service install`. | Little to solve today. |
| Local models | Docker on macOS runs a Linux VM with no Metal access: Ollama inside a container runs on the CPU only. NERV would keep Ollama on the host and reach it over `host.docker.internal`, so the model stack stays native anyway. | Against on the Mac. |
| Host features | Desktop control and recording need macOS Accessibility granted to a host binary; `sandbox-exec` confinement of EVA jobs is a macOS host mechanism; the slicer and browser hand-offs open host apps. None of these can run in a Linux container. | Against on the Mac: the main base would lose features or need a host helper, a second service. |
| Data | SQLite WAL across a bind mount from the Docker VM relies on the VM's file sharing for locks and shared memory; a named volume avoids that but hides the data from `~/.nerv` tools (snapshots, `nerv backups`, the off-host copies, incident recovery). | Against: a new storage boundary with no current benefit. |
| Install and update | The lifecycle (stop, backup, rehearsal, build, verify, rollback, fence) is written for launchd, systemd and schtasks. A container moves update to "pull a new image and recreate", which would need its own rehearsal, rollback and fence, and an image registry or a local build. | Against: duplicates a working, tested path. |
| Availability | The container runtime is one more daemon that must start at login before NERV can; on macOS that is Docker Desktop (or another VM runtime). The owner already runs Docker for other work, but NERV's 24/7 service would then depend on it. | Against. |
| Multi-base | Bases run macOS (main), Linux (Calvary) and Windows. A container would help only the Linux base, where the systemd unit already works and `bwrap` inside a container needs extra privileges. | Neutral; a Linux-only experiment is possible. |
| The live index | It runs next to NERV as a native service with the same trade-offs, and its repository owns it. NERV gains nothing from containerizing it alone. | Its own call, in its own repository. |

## Alternatives

1. **Retain native services everywhere** (recommended). No change; the reasons above.
2. **Linux base in a container, Mac native.** Possible: Node 24 and SQLite run fine in a Linux image, local models stay outside, EVA needs `bwrap` with user namespaces in the container. Worth it only if a Linux base shows a setup problem the systemd unit does not solve.
3. **Everything in containers.** Rejected for the main base: no Metal for models, no Accessibility, no `sandbox-exec`, a second update path.

## Reconsider when

- a base has to run where NERV cannot be installed natively (a shared or managed host);
- Docker or another runtime gives Linux containers GPU access on Apple silicon that Ollama uses;
- a Linux base shows repeated setup or dependency failures that the install path does not fix.

## Owner decision

**Answered** 2026-12-30 in chat, "groups 1 and 2 ok": alternative 1, the native services stay (F-177-T02).

Retain the native services (alternative 1), or try a container on the Linux base (alternative 2)? Recommendation: 1. No implementation steps are recorded until the owner answers; a yes to 2 becomes NERV steps here and, for the live index, a record in the coordinator's own backlog.
