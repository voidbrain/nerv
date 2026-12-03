# NERV Agency roadmap (archived 2026-12-03)

History only. Owner 2026-12-03 (coordinator:F-035-T05): the milestones' scope and acceptance moved into the areas of [docs/areas.json](../areas.json), ordered across projects by the coordinator's solution area order; open work is placed by area tags on its steps. Milestones 0, 1a and 1a.1 were delivered.

| Milestone | Scope | Records | Acceptance |
|---|---|---|---|
| 0 — Harness and contracts | v4.0.0 core + Angular adoption; project Node conventions; protocol and privacy boundaries; ledger tooling (recaps, archives, coverage) | F-001, F-134, F-031, F-032, F-055, F-058, F-059, F-061, F-068, F-069, F-071, F-072, F-073, F-074, F-076, F-077, F-079, F-095, F-096, F-097, F-104, F-105, F-119, F-125, F-127 | Harness checks, current review evidence, explicit upstream Node gap F-001; pinned Gauntlet evidence adapter with no automatic qualification |
| 1 — Reliable local core | CLI, SQLite reminders, local inbox, cancellation, doctor, restart recovery; reminder time ranges; backup and restore | F-002, F-043, F-062, F-115, F-136, F-139 | Restart and duplicate regression tests; authenticated API; F-002 tracks remaining hardening; recovery bounds and a restore drill in F-062 once accepted |
| 1a — Headless and bilingual workspace | Single process on 4317, dev 4318, private configuration, Italian/English UI, launchd/systemd user services, base identity, Windows bases, browser sessions | F-009, F-010, F-034, F-035, F-037, F-039 | Local process/restart and configuration tests; actual OS service acceptance F-009; localization F-010: [scoped browser acceptance](acceptance/angular-2026-11-06.md) |
| 1a.1 — Isolated runtime foundation | A scheduler/SQLite child, B execution boundary, C API/static supervisor, validated local IPC and versioned JSON-RPC | F-013, F-014 | Brain CPU stall/crash does not stop reminders; A death triggers supervisor recovery; version/frame/backpressure limits |
| 1b — Native macOS companion | SwiftUI MenuBarExtra and native bridge; no Electron; Keychain client pairing, scoped credentials, independent lifecycle, health, notifications and OS controls | F-011, F-081 | Pairing replay/revocation/runtime-identity tests; build/sign/package on macOS; Quit companion leaves service running |
| 2a — Useful, gated assistant | Per-action MAGI gate from tool effect classes (Pattern Green/Orange/Blue), Central Dogma sortie ledger, Misato's apartment approvals with TTL, Dummy Plug degraded mode, model routes, Telegram, Lilith memory, Hyuga triggers, Naoko provenance and taint, debrief digest, Misato reading the records, slash commands | F-003, F-017, F-022, F-023, F-024, F-026, F-027, F-028, F-030, F-033, F-038, F-040, F-042, F-044, F-046, F-056, F-082, F-083, F-142, F-144, F-172 | Every action passes the gate at the executor; Blue always reaches the owner; expiry never approves; local-only never leaves machine; model outage does not stop reminders; phone delivery reconciles retries |
| 2b — Governed extensions | Veto-only extra seats and consultants, watermelon trust stages, pilot roster, MCP tool registration, golden eval suite, measured model usage and cost, bounded incident circuits, OWASP threat map, credential rotation, bill of materials | F-018, F-021, F-025, F-029, F-041, F-045, F-063, F-064, F-065, F-066, F-067, F-075, F-086, F-087, F-120, F-137, F-138, F-140, F-159 | Extra seats can only reject; Production promotion needs the owner; unregistered effect class is Blue; usage is measured or shown unknown, never zero; a circuit revokes only its scope and needs explicit rearm |
| 3 — Multi-node foundation | Federated bases over the Kaji line (delivered first), then discovery, inspection, enrolment, SSH bootstrap, optional Tailscale adapter, outbound WebSocket/JSON-RPC workers, forwarding a job to another base | F-005, F-036, F-050, F-070, F-080, F-088, F-102, F-103, F-107, F-117, F-135 | Mac + mini PC + Pi; identity/auth, heartbeat/wake reconciliation, leases, fencing and locks |
| 4 — Angular PWA, GenUI and live dashboard | Stable Angular workspace, allowlisted Web Components with validated data, onboarding and doctor; dashboard bound to real stages, timings and contributors | F-004, F-019, F-124, F-133, F-047, F-051, F-052, F-053, F-057, F-108, F-109, F-110, F-118, F-129, F-130, F-131, F-141, F-143, F-145, F-147, F-148, F-149, F-150, F-152, F-160, F-161, F-164, F-165, F-166, F-167, F-168, F-169, F-170, F-171, F-162, F-163 | Browser/accessibility checks, schema rejection, install/push tests on real phones; no fabricated activity or spend |
| 5 — Distributed agents/models | Independent role/model/node routing, explicit directional communication graph, schema-defined tools, coding workers, bounded delegation, parallel queue, per-job sandboxes, resuming paused jobs | F-006, F-012, F-048, F-049, F-060, F-078, F-084, F-085, F-089, F-090, F-091, F-092, F-093, F-094, F-106, F-111, F-112, F-113, F-116, F-126, F-128, F-154, F-155, F-156, F-157, F-158 | Gemma on Mac serves mini PC worker; optional Claude route; Pi capabilities; privacy/budget/cancellation; sandbox escape and resource tests; separately measured coder/auditor workflows and Mac/mini PC role placement (F-006-T03/T04); comparable Mac load conditions and one normal mini PC baseline (F-006-T05/T04) |
| 5b — Coordinator relocation (later) | Durable replicated state, leader lease/epoch, fencing and restore | F-016 | Partition/sleep tests prove no concurrent coordinators or duplicated effects; no automatic context-only takeover |
| 6 — Voice and evaluated improvement | Push-to-talk, STT/TTS, voice client; evaluated skills and rollback | F-007, F-146, F-153 | Italian/English command evaluation, no silent physical activation, rejected privilege changes |
| Independent tracks | FPV batteries, fleet diary, build knowledge, blackbox analysis and sharing, FPV and Cooking as domain packs, optional grounded personas, the base chronicle; each has its own acceptance and blocks no milestone | F-008, F-098, F-099, F-100, F-101, F-114, F-020, F-054, F-121, F-122, F-123, F-132, F-151 | Per record |

Status per milestone, derived from the records (Delivered: all closed; Awaiting verification: closed or implemented; In progress: some delivered, some open; Planned: none delivered):



<!-- status as last generated on 2026-12-03 -->
| Milestone | Status | Closed | Implemented / verified | Open | Still open |
|---|---|---:|---:|---:|---|
| 0 — Harness and contracts | Delivered | 25 | 0 | 0 | — |
| 1 — Reliable local core | In progress | 3 | 0 | 3 | F-062, F-136, F-139 |
| 1a — Headless and bilingual workspace | Delivered | 6 | 0 | 0 | — |
| 1a.1 — Isolated runtime foundation | Delivered | 2 | 0 | 0 | — |
| 1b — Native macOS companion | Awaiting verification | 1 | 1 | 0 | — |
| 2a — Useful, gated assistant | In progress | 16 | 0 | 5 | F-082, F-083, F-142, F-144, F-172 |
| 2b — Governed extensions | In progress | 12 | 0 | 7 | F-086, F-087, F-120, F-137, F-138, F-140, F-159 |
| 3 — Multi-node foundation | In progress | 5 | 0 | 6 | F-005, F-088, F-102, F-103, F-117, F-135 |
| 4 — Angular PWA, GenUI and live dashboard | In progress | 8 | 1 | 27 | F-004, F-124, F-109, F-110, F-118, F-129, F-130, F-131, F-141, F-143, F-145, F-147, F-148, F-149, F-150, F-152, F-160, F-161, F-164, F-165, F-166, F-167, F-168, F-169, F-170, F-171, F-163 |
| 5 — Distributed agents/models | In progress | 8 | 0 | 18 | F-006, F-012, F-049, F-089, F-090, F-092, F-093, F-094, F-106, F-113, F-116, F-126, F-128, F-154, F-155, F-156, F-157, F-158 |
| 5b — Coordinator relocation (later) | Planned | 0 | 0 | 1 | F-016 |
| 6 — Voice and evaluated improvement | Planned | 0 | 0 | 3 | F-007, F-146, F-153 |
| Independent tracks | In progress | 6 | 0 | 7 | F-008, F-099, F-101, F-121, F-122, F-132, F-151 |


## NERV naming and governance (2026-11-04)

Names follow the [NERV architecture](architecture/vocabulary.md): lore labels in UI and docs, plain names in code. It replaces the 2026-11-02 delta (request-level risk routing and suggest-only counselors). Later milestones gain: dashboard redesign around outcomes and real events (milestone 4, F-019, F-004), optional personas (F-020, P3), MAGI seats hosted on branch bases (milestones 3/5, F-005, F-006), watermelon trust for evaluated skills (milestone 6, F-007, F-025).

**Explicit non-goals for early milestones**
- A multi-model ballot by default: MAGI runs one model seat (Casper) and only for Orange/Blue; Melchior and Balthasar are deterministic.
- Extra seats that can approve: additional seats are veto-only.
- Firecracker / complex fencing before real heterogeneous-node need (Firecracker cannot run on the macOS coordinator).
- Free-form persona roleplay that is not grounded in job state and policy.

FPV battery/crash integration is F-008 and can proceed after typed tool/model boundaries. WhatsApp remains an optional channel after Telegram. Dedicated always-listening hardware and replicated coordinators require separate feasibility acceptance; neither is assumed necessary for the first release.

Current implementation step (reviewed 2026-11-07): 2a is mostly delivered — the gate and ledger (F-017, F-024), Lilith memory (F-022), the debrief digest (F-028), Dummy Plug (F-030), model-route setup (F-038) and duplicate-safe resume after approval (F-033, F-040) and the F-003 models/Telegram/briefs acceptance are closed. F-003 includes durable scheduled failure/retry reporting, channel/language regressions and the recorded 4 November owner phone delivery evidence; it does not imply new phone receipt or unlimited digest history. Open in 2a: live native approval delivery/interaction acceptance (F-023), proactive triggers (F-026), provenance and taint (F-027), and the request-quality records F-042, F-044, F-046 and F-056. 2b has started (local and per-topic consultants, F-041; read-only MCP tools under F-021). Milestone 3 began with the federated bases (F-036) ahead of worker enrolment (F-005). 1b native preview and F-015 pairing remain open for distribution and real-Mac acceptance: menu-bar pairing/read access, bounded inbox catch-up, opt-in notifications, guarded service controls and launch-at-login selection are implemented; distribution signing and real Mac permission/menu/login acceptance remain open. Service render/process tests are not an actual macOS/systemd installation trial. Italian natural-language and voice acceptance remain in F-003/F-007. The 2026-11-06 [architecture reassessment](audits/2026-11-06-architecture-reassessment.md) added backup and restore (F-062), measured usage and cost (F-063) and bounded incident circuits (F-064). F-063 backend accounting is now verified and closed; F-019 display integration and change refresh are now verified and closed. F-062 and F-064 await their recorded owner decisions. The backlog's priorities and declared prerequisites (each record's Depends on line) decide what can proceed next. F-068 adopted harness v3.5.0 dependency links; local checks, independent review and all CI jobs passed.

## Owner jobs case study (2026-11-14)

Fourteen example jobs set the scope features are judged against: lists, saved recipes, coding jobs, checking a project, mail, 3D printing, removable-media copy on a storage base, browser and desktop control, app workflows. Each maps to an owning record placed above; see the [case study](design/owner-jobs-case-study-2026-11-14.md) for the shared building blocks and the limits every job keeps.

## Waiting and resuming external jobs (F-012)

Example: “When this web-chat or Claude Code job resets its token limit in three hours, resume it once and notify me.” Durable scheduling belongs to milestone 2; enrolled browser/editor execution to milestones 3/5. A timer alone cannot guarantee availability. Recheck the exact session/job and ready state, apply expiry and bounded retries, and reconcile uncertain effects before repeating. An asleep worker, closed tab, logged-out session or changed job produces a waiting/expired/needs-attention result. Resume permission never approves unrelated dialogs or bypasses the provider limit. Prefer a supported command/API; browser or desktop automation requires an explicit adapter and host permissions. Not available in the current release.

Architecture evaluation and adopted/deferred boundaries: [runtime decision](decisions/runtime-boundaries.md). Web Components do not authorize raw generated HTML. JSON-RPC does not replace application permissions or durable jobs. Native addons are conditional on a measured gap; Swift OS integration is the default native path.

## Keeping this page current

The Records column places every feature that is not closed in exactly one milestone; closed records stay as delivery evidence. The status table is generated from the backlog by `npm run roadmap:status` and never edited by hand. `npm run check:roadmap` (CI) fails when a cited ID is not a record, an open feature is unplaced or placed twice, or the status table no longer matches the records. A PR that opens, closes or changes the status of a feature regenerates it; a new feature is placed in a milestone in the same PR. Scope, acceptance and the current-step paragraph are prose: review them when a milestone's status changes.

The [9 November execution-boundary assessment](reviews/2026-11-09-execution-boundaries.md) retains milestone order: F-023-T03 was next at assessment and is now accepted after full CI, with live native acceptance still pending; F-049 plans deterministic isolated execution, F-006 protected grading and exact-artifact promotion, F-065 tested security mapping. No new project or automatic production permission follows from evaluation evidence.
