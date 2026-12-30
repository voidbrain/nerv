# Personal content per table, and proposed retention (F-137-T01)

Inventory of 2026-12-09 at `origin/main` `aa8cc8d9`, read from the `CREATE TABLE` statements in `src/` (106 tables and
3 full-text indexes in `nerv.sqlite`) and the files NERV keeps in its home folder. Personal content means the owner's
words, life data, devices or content from outside (mail, pages) kept about them. Every proposed limit is an option for
the owner's decision in F-137-T02; nothing is pruned until F-137-T03.

## Kept today

Only four kinds of rows are pruned now: health samples (24 hours, `src/health-samples.ts`), prompt-size samples
(7 days, `src/prompt-samples.ts`), expired native sign-in tickets and clients (`src/native-auth.ts`), and the
replication log once standbys acknowledged it (`src/coordinator-shipping.ts`). Every other row stays until the owner
deletes it by hand, or forever where no delete exists.

**Backup lag.** A deleted row stays in the 7 kept daily snapshots (`SNAPSHOT_KEEP`, `src/snapshots.ts`) and in each
off-host folder's 7 encrypted copies (`COPY_KEEP`, `src/offhost.ts`), so it is gone from every copy only about
7 days after the deletion, longer when an off-host disk was not connected (its copies age out only when new ones are
written). F-137-T04's `nerv forget` prints that date.

## Mail since F-086

Yes: mail text already lands in the database. A tool's whole result is kept in the ledger: `Ledger.finished`
(`src/ledger.ts`) writes `action.done` events with `result: outcome.result` in `events.payload`, so `gmail.search`
snippets and `gmail.read` message text stay there with no limit. The sortie is marked tainted (`src/store-sorties.ts`,
F-086-T05), which governs trust, not retention. Misato's reply quoting the mail is in the same events, and Instrumentality
can fold it into an `episodes` summary. No `facts` row is written from mail without the owner's approval.

## Tables with personal content

| Table (file) | What it holds | Kept today | Proposed limit (options for F-137-T02) |
|---|---|---|---|
| `events` (`ledger.ts`) | Chat exchanges, tool arguments and whole tool results (mail, pages, reminders) | Forever | A: drop `payload` text of closed sorties after 90 days, keep kind and time; B: 30 days; C: 1 year |
| `sorties` (`ledger.ts`) | The request title in the owner's words | Forever | Same as `events` (title blanked with the payload) |
| `actions`, `approvals` (`ledger.ts`) | Tool arguments and approval card text | Forever | Same as `events` |
| `episodes`, `episodes_fts` (`memory.ts`) | Daily summaries of conversations and their exchanges | Forever | A: 1 year; B: forever with `nerv forget`; C: 90 days |
| `facts`, `fact_history`, `facts_fts` (`memory.ts`) | Facts the owner approved; history of edits and removals | Forever (history too) | Facts: until the owner forgets one. History of a forgotten fact: A 30 days; B 7 days |
| `chronicle_eva_entries` (`chronicle.ts`) | Daily diary text written from the day | Forever | A: 1 year; B: forever (the owner's diary) |
| `reminders`, `reminder_times`, `reminder_done` (`store.ts`) | Reminder titles and times | Forever | A: 180 days after done or cancelled; B: 1 year |
| `deliveries`, `deliveries_v5`, `delivery_channels` (`store.ts`, `delivery-state.ts`) | The inbox: message text and its delivery per channel | Forever | A: 90 days after read; B: 30 days after read |
| `watch_runs`, `watch_notices` (`watch.ts`) | A watch's request and its notices | Forever | A: 90 days after finished |
| `kaji_outbox` (`store.ts`), `worker_jobs` (`worker-jobs.ts`) | Work sent to another base: arguments, request, result | Forever | A: 30 days after done |
| `orchestration_runs`, `orchestration_chunks`, `orchestration_handoffs`, `orchestration_piece_sorties`, `orchestration_plan_calls` (`orchestration-store.ts`, F-193) | A plan's piece goals and the summaries coder and reviewer hand each other; each piece's sortie and the plan's count of model calls | Forever (handoffs append-only, the count only grows) | A: 30 days after the run ends |
| `session_limit_targets` (`session-limit-resume.ts`), `eva_jobs` (`eva-jobs.ts`) | A coding job's prompt and repository path; job detail | Forever | A: 30 days after finished |
| `coding_runs`, `coding_run_logs`, `coding_run_actions` (`coding-job-history.ts`, F-216) | What a coding job came to; its actions and output, secrets hidden | Rows 2 years and 10,000 at most; actions and output 90 days, 200 runs and 32 MB at most | Keep: already pruned |
| `coordinator_replication_log` (`coordinator-replication.ts`) | Copies of changed rows for the standby | Until acknowledged | Keep: already pruned |
| `coordinator_state` (`coordinator-snapshot.ts`) | Telegram card and message state (ids, button rows) | Current only | Keep: one row, overwritten |
| `lists`, `list_items` (`lists.ts`) | Shopping and other lists | Until removed | A: ticked items after 30 days; B: until removed |
| `saved_documents`, `saved_document_history`, `saved_documents_fts` (`documents.ts`) | Recipes and saved documents | Until removed (history forever) | Documents: until removed. History of a removed one: A 30 days |
| `saved_photos` (`photos.ts`) and the `photos/` folder | Photos the owner saved with a step or document | Until removed | Until removed; the file goes with the row |
| `pantry_items`, `pantry_purchases` (`pantry.ts`) | Food bought and when | Forever | A: purchases after 1 year |
| `milestones` (`milestones.ts`) | Dated events with subject and detail | Forever | A: 1 year |
| `push_subscriptions` (`store.ts`) | Device push endpoints and user agent | Until expired or replaced | Keep: removed when the push service says gone |
| `tickets`, `clients` (`native-auth.ts`, own file) | Device labels | Until expired or revoked | Keep: already pruned |
| `drones`, `drone_crashes`, `spares`, `drone_models`, `drone_model_parts`, `drone_model_links`, `printed_parts` (`fleet.ts`) | The owner's fleet, crashes and notes | Forever | A: crashes after 2 years; the rest while the item exists (moves to 🚁 FPVBuddy, nerv:F-101-T08) |
| `batteries`, `battery_usage_records`, `battery_resistance_records`, `battery_notes` (`batteries.ts`) | The owner's batteries and notes | Forever | While the battery exists; records of a retired one: A 1 year |
| `fpv_builds`, `fpv_build_components`, `fpv_build_wiring` (`fpv-builds.ts`) | Build notes | Until removed | Until removed |
| `workshop_step_notes`, `workshop_review_marks`, `workshop_gap_decisions`, `queue_steps` | The owner's work notes on steps | Until removed | Until removed (work data, not life data) |

## Tables with no personal content

Ids, digests, fences, counters and settings only: `actions`' sibling `grants` (argument hash), `sortie_controls`,
`provenance_migrations`, `battery_storage_reminders`, `daily_briefs`, `approval_deliveries`, `push_vapid` (a secret:
F-138), `push_last_result`, `coding_model_leases`, `coding_job_prs`, `coordinator_epoch_acks`, `standby_lease_state`,
`coordinator_lease_seq`, `coordinator_replication_pending`, `coordinator_replication_peer`, `workshop_drafts`,
`workshop_views`, `forecast_baselines`, `forecast_settings`, `fpv_manufacturer_docs` (public manufacturer data),
`health_samples`, `prompt_samples`, `model_usage` (tokens and cost, no text), `incident_circuits`,
`incident_circuit_history`, `instrumentality_runs`, `registry`, `registry_roots`, `registry_seen`, `kaji_seen`,
`kaji_outbox_pilots`, `identity`, `bootstrap_receipts`, `bootstrap_resource`, `bootstrap_releases`, `operations`,
`resource`, `clock`, `releases`, `root_migrations`, `root_migration_resource`, `root_migration_clock`,
`root_migration_recovery`, `queue_batches`, `resume_intents`, `resume_runs`, `watch_steps`, `watch_cursors`, `whole_job_handoffs`,
`worker_sessions`, `worker_approvals`, `worker_cancellations`, `worker_releases`, `worker_legacy_outbox`,
`worker_outbox_cancels`, `worker_outbox_attempts`, `worker_outbox_reconciliations`.

## Files in the NERV home

| File or folder | Personal content | Kept today | Proposed limit |
|---|---|---|---|
| `snapshots/`, off-host copies | Every table above | 7 days each | Keep: the backup lag above |
| `service.log`, `service-error.log` | Request lines and errors (no secrets: B-164) | Forever, never rotated | A: rotate at 10 MB, keep 2 |
| `recordings/` | Desktop input recordings (F-092) | Until removed | A: 30 days |
| `photos/` | See `saved_photos` | Until removed | With the row |
| `prints/`, `prints-out/`, `prints-cache/` | Print files of the owner's parts | Until removed | A: `prints-out` and `prints-cache` after 30 days |
| `telegram-state.json`, `sessions.json`, `devices.json`, `browsers.json` | Chat and device ids | Current only | Keep |
| `base-dashboards.json` | The other bases' dashboard addresses | Until the base is revoked | Keep |

## For the owner (F-137-T02)

Choose per row: the letter, or your own period. The agent's recommendation: option A everywhere, since it keeps a year
of memory and diary, drops the bulk (tool results, mail) after 90 days, and leaves owned items (fleet, batteries,
recipes, lists) until you remove them.
