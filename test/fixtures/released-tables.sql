-- Written by tools/released-tables.mjs (F-005-T39); no rows. Never take a line out: an update may drop nothing.
CREATE TABLE actions(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL REFERENCES sorties(id), tool TEXT NOT NULL, args TEXT NOT NULL, ballot TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE alert_episodes(
  instance TEXT NOT NULL, alert_key TEXT NOT NULL, since INTEGER NOT NULL, producer TEXT NOT NULL,
  scope TEXT, level TEXT NOT NULL, message TEXT NOT NULL, serious INTEGER NOT NULL,
  announce_clear INTEGER NOT NULL DEFAULT 1, repeat_n INTEGER NOT NULL DEFAULT 0,
  seen_at TEXT NOT NULL, absent_polls INTEGER NOT NULL DEFAULT 0, cleared_at TEXT,
  PRIMARY KEY(instance, alert_key, since));
CREATE TABLE alert_reads(
  instance TEXT PRIMARY KEY, ok_at TEXT, failing_since TEXT, reason TEXT, skipped INTEGER NOT NULL DEFAULT 0);
CREATE TABLE api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL, counted_usd REAL, settled INTEGER, holder INTEGER, lane_id TEXT, at TEXT, queue_id INTEGER);
CREATE TABLE approval_deliveries(approval_id TEXT PRIMARY KEY REFERENCES approvals(id),delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id));
CREATE TABLE approvals(id TEXT PRIMARY KEY, action_id TEXT NOT NULL UNIQUE REFERENCES actions(id), card TEXT NOT NULL, expires TEXT NOT NULL, decision TEXT, decided TEXT, source TEXT);
CREATE TABLE batteries(
  id TEXT PRIMARY KEY,
  pack_number INTEGER NOT NULL,
  series TEXT,
  series_color TEXT,
  label TEXT NOT NULL,
  brand TEXT NOT NULL,
  battery_type TEXT NOT NULL,
  cell_count INTEGER NOT NULL,
  capacity_mah INTEGER NOT NULL,
  purchase_date TEXT NOT NULL,
  current_state TEXT NOT NULL DEFAULT 'stored',
  cycles INTEGER NOT NULL DEFAULT 0,
  retired_at TEXT,
  created_at TEXT NOT NULL
, resistance_prompted_record_id TEXT);
CREATE TABLE battery_notes(
  id TEXT PRIMARY KEY,
  battery_id TEXT NOT NULL REFERENCES batteries(id) ON DELETE CASCADE,
  note TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE TABLE battery_resistance_records(
  id TEXT PRIMARY KEY,
  battery_id TEXT NOT NULL REFERENCES batteries(id) ON DELETE CASCADE,
  values_mohm_json TEXT NOT NULL,
  recorded_at TEXT NOT NULL
, cycles_at_record INTEGER NOT NULL DEFAULT 0);
CREATE TABLE battery_storage_reminders(
  battery_id TEXT PRIMARY KEY REFERENCES batteries(id) ON DELETE CASCADE,
  reminder_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  scheduled_at TEXT NOT NULL
);
CREATE TABLE battery_usage_records(
  id TEXT PRIMARY KEY,
  battery_id TEXT NOT NULL REFERENCES batteries(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE TABLE chronicle_eva_entries(
   day TEXT NOT NULL,
   language TEXT NOT NULL,
   text TEXT NOT NULL,
   writer TEXT NOT NULL,
   grounded INTEGER NOT NULL,
   fallback INTEGER NOT NULL,
   written_at TEXT NOT NULL,
   PRIMARY KEY (day, language)
 );
CREATE TABLE coding_job_plans(
  job_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  step_id TEXT,
  prompt TEXT NOT NULL,
  created TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE coding_job_prs(
  job_id TEXT PRIMARY KEY,
  pr INTEGER NOT NULL,
  branch TEXT);
CREATE TABLE coding_job_steps(
  job_id TEXT NOT NULL REFERENCES coding_job_plans(job_id),
  idx INTEGER NOT NULL,
  instruction TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed','interrupted')),
  handoff TEXT,
  ended TEXT,
  PRIMARY KEY(job_id, idx));
CREATE TABLE coding_model_leases(
  job_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  started TEXT NOT NULL);
CREATE TABLE coding_run_actions(
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, change INTEGER NOT NULL, action TEXT NOT NULL, PRIMARY KEY(run_id, seq));
CREATE TABLE coding_run_logs(
  run_id TEXT PRIMARY KEY, output TEXT NOT NULL, offset INTEGER NOT NULL, earlier INTEGER NOT NULL, bytes INTEGER NOT NULL);
CREATE TABLE coding_runs(
  run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, repo_id TEXT NOT NULL, agent TEXT NOT NULL, model TEXT, billing TEXT,
  step_id TEXT, title TEXT, queue INTEGER, lane TEXT, actor TEXT, started TEXT NOT NULL, ended TEXT,
  state TEXT NOT NULL, result TEXT NOT NULL, interrupted INTEGER NOT NULL DEFAULT 0, older INTEGER NOT NULL DEFAULT 0,
  detail TEXT, tokens INTEGER, cost_usd REAL, tests_passed INTEGER, tests_failed INTEGER, files_changed INTEGER,
  lines_added INTEGER, lines_removed INTEGER,
  leftover TEXT, pushed INTEGER, head TEXT, pr INTEGER, pr_url TEXT, prompt TEXT);
CREATE TABLE common_settings(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL, seq INTEGER NOT NULL, issuer TEXT NOT NULL, issuer_key TEXT NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL, received TEXT NOT NULL);
CREATE TABLE daily_briefs(day TEXT PRIMARY KEY,delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id));
CREATE TABLE database_connections(label TEXT PRIMARY KEY, kind TEXT NOT NULL, host TEXT, port INTEGER, database TEXT, user TEXT, path TEXT, host_alias TEXT);
CREATE TABLE "deliveries"(id TEXT PRIMARY KEY, reminder_id TEXT UNIQUE REFERENCES reminders(id), kind TEXT NOT NULL DEFAULT 'reminder', message TEXT NOT NULL, created TEXT NOT NULL, read_at TEXT);
CREATE TABLE delivery_actors(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), actor TEXT NOT NULL);
CREATE TABLE delivery_channels(
  delivery_id TEXT NOT NULL REFERENCES deliveries(id),
  channel TEXT NOT NULL CHECK(channel IN ('telegram','push')),
  created TEXT NOT NULL,
  sent_at TEXT,
  failed_at TEXT,
  opened_at TEXT,
  reason TEXT, receipt TEXT, attempt_at TEXT,
  PRIMARY KEY(delivery_id, channel));
CREATE TABLE delivery_coding_jobs(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), notice TEXT NOT NULL);
CREATE TABLE delivery_levels(
  delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), level TEXT NOT NULL, held INTEGER NOT NULL, digest TEXT);
CREATE TABLE drain_notices(drain TEXT PRIMARY KEY,started_delivery TEXT NOT NULL,ended_delivery TEXT);
CREATE TABLE drone_crashes(
  id TEXT PRIMARY KEY,
  drone_id TEXT NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
  part_id TEXT REFERENCES drone_parts(id) ON DELETE SET NULL,
  category TEXT NOT NULL,
  position TEXT NOT NULL,
  component_model TEXT,
  damage TEXT NOT NULL,
  spare_used TEXT CHECK (spare_used IN ('new', 'used') OR spare_used IS NULL),
  crashed_at TEXT NOT NULL
);
CREATE TABLE drone_model_links(
  drone_id TEXT PRIMARY KEY REFERENCES drones(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES drone_models(id) ON DELETE RESTRICT,
  linked_at TEXT NOT NULL
);
CREATE TABLE drone_model_parts(
  model_id TEXT NOT NULL REFERENCES drone_models(id) ON DELETE CASCADE,
  part_id TEXT NOT NULL REFERENCES printed_parts(id) ON DELETE RESTRICT,
  name TEXT NOT NULL COLLATE NOCASE,
  aliases TEXT NOT NULL DEFAULT '[]',
  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY (model_id, part_id),
  UNIQUE (model_id, name)
);
CREATE TABLE drone_models(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE "drone_parts"(
  id TEXT PRIMARY KEY,
  drone_id TEXT NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  position TEXT NOT NULL,
  component_model TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'installed',
  installed_at TEXT NOT NULL
);
CREATE TABLE drones(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  frame TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE episodes(id TEXT PRIMARY KEY, since TEXT NOT NULL, until TEXT NOT NULL, summary TEXT NOT NULL, exchanges INTEGER NOT NULL, proposed INTEGER NOT NULL, created TEXT NOT NULL, tainted INTEGER NOT NULL DEFAULT 1, forgotten INTEGER NOT NULL DEFAULT 0, requests TEXT);
CREATE VIRTUAL TABLE episodes_fts USING fts5(summary, episode_id UNINDEXED);
CREATE TABLE eva_drain(id INTEGER PRIMARY KEY CHECK(id=1),reason TEXT NOT NULL,started TEXT NOT NULL,owner INTEGER NOT NULL,owner_started TEXT NOT NULL,phase TEXT NOT NULL DEFAULT 'waiting');
CREATE TABLE eva_jobs(id TEXT PRIMARY KEY,sortie_id TEXT NOT NULL,lock_key TEXT NOT NULL,
      hash TEXT NOT NULL,state TEXT NOT NULL,started TEXT NOT NULL,ended TEXT,detail TEXT,runner INTEGER NOT NULL DEFAULT 0,
      runner_started TEXT NOT NULL DEFAULT '');
CREATE TABLE events(sequence INTEGER PRIMARY KEY AUTOINCREMENT, sortie_id TEXT NOT NULL, action_id TEXT, kind TEXT NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL, v INTEGER NOT NULL DEFAULT 1);
CREATE TABLE fact_history(sequence INTEGER PRIMARY KEY AUTOINCREMENT, fact_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE facts(id TEXT PRIMARY KEY, text TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, sortie_id TEXT, tainted INTEGER NOT NULL DEFAULT 0, shareable INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE VIRTUAL TABLE facts_fts USING fts5(text, fact_id UNINDEXED);
CREATE TABLE forecast_baselines(id INTEGER PRIMARY KEY AUTOINCREMENT, saved TEXT NOT NULL, reason TEXT NOT NULL, items TEXT NOT NULL);
CREATE TABLE forecast_settings(id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL);
CREATE TABLE fpv_build_components (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES fpv_builds(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  normalized_model TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE fpv_build_wiring (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES fpv_builds(id) ON DELETE CASCADE,
  from_component TEXT NOT NULL,
  from_pad TEXT NOT NULL,
  to_component TEXT NOT NULL,
  to_pad TEXT NOT NULL,
  uart TEXT NOT NULL DEFAULT '',
  source_ref TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE fpv_builds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  source_ref TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  shareable INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE fpv_manufacturer_docs (
  id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  normalized_model TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  pinout_json TEXT NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE grant_push_lines(job_id TEXT PRIMARY KEY, message TEXT NOT NULL, actor TEXT, notice TEXT NOT NULL);
CREATE TABLE grants(id TEXT PRIMARY KEY, action_id TEXT NOT NULL UNIQUE REFERENCES actions(id), tool TEXT NOT NULL, args_hash TEXT NOT NULL, expires TEXT NOT NULL, used TEXT, revoked TEXT);
CREATE TABLE hand_codex_ends(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, ended TEXT NOT NULL, cause TEXT, reset_at TEXT);
CREATE TABLE health_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sampled_at_ms INTEGER NOT NULL,
  rss_bytes INTEGER NOT NULL,
  heap_used_bytes INTEGER NOT NULL,
  cpu_user_us INTEGER NOT NULL,
  cpu_system_us INTEGER NOT NULL,
  event_loop_delay_ms REAL NOT NULL,
  poll_count INTEGER NOT NULL
);
CREATE TABLE inbox_surfaces(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), surface TEXT NOT NULL, answer TEXT, answered TEXT);
CREATE TABLE incident_circuit_history(
   sequence INTEGER PRIMARY KEY AUTOINCREMENT,
   scope TEXT NOT NULL,
   kind TEXT NOT NULL,
   actor TEXT NOT NULL,
   detail TEXT NOT NULL,
   created TEXT NOT NULL
 );
CREATE TABLE incident_circuits(
   scope TEXT PRIMARY KEY,
   state TEXT NOT NULL,
   tainted_blue_attempts INTEGER NOT NULL DEFAULT 0,
   threshold INTEGER NOT NULL DEFAULT 3,
   tripped_at TEXT,
   reason TEXT,
   alert_sent INTEGER NOT NULL DEFAULT 0,
   evidence TEXT NOT NULL DEFAULT '[]',
   rearmed_at TEXT,
   rearmed_by TEXT
 );
CREATE TABLE instrumentality_runs(slot TEXT PRIMARY KEY,id TEXT NOT NULL,started TEXT NOT NULL,attempts INTEGER NOT NULL,status TEXT NOT NULL,reason TEXT,finished TEXT);
CREATE TABLE kaji_outbox(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL, base TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, request TEXT NOT NULL, created TEXT NOT NULL, done TEXT, result TEXT);
CREATE TABLE kaji_outbox_approvals(id TEXT PRIMARY KEY, approval TEXT NOT NULL);
CREATE TABLE kaji_outbox_pilots(id TEXT PRIMARY KEY, pilot TEXT NOT NULL);
CREATE TABLE kaji_seen(base_id TEXT PRIMARY KEY, last_seen TEXT NOT NULL);
CREATE TABLE keeper_findings(project TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,what TEXT NOT NULL,clears TEXT NOT NULL,since TEXT NOT NULL, held INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(project,kind,subject));
CREATE TABLE keeper_proofs(project TEXT NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,read TEXT NOT NULL,PRIMARY KEY(project,kind));
CREATE TABLE keeper_readings(project TEXT NOT NULL,kind TEXT NOT NULL,unread TEXT,since TEXT NOT NULL,at TEXT NOT NULL, main TEXT, over INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(project,kind));
CREATE TABLE landing_notices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, prs TEXT NOT NULL, wait INTEGER NOT NULL, cause TEXT,
  level TEXT NOT NULL, message TEXT);
CREATE TABLE landing_repairs(repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL, asked TEXT NOT NULL, job INTEGER NOT NULL, owner TEXT, why TEXT NOT NULL, PRIMARY KEY(repo, pr));
CREATE TABLE landing_rounds(repo TEXT PRIMARY KEY, started TEXT NOT NULL, ended TEXT, error TEXT, prs TEXT NOT NULL DEFAULT '[]', said TEXT, unread TEXT);
CREATE TABLE landing_runs(repo TEXT PRIMARY KEY, pid INTEGER, born TEXT, prs TEXT NOT NULL, started TEXT NOT NULL, due TEXT NOT NULL, ended TEXT);
CREATE TABLE landing_told(id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT NOT NULL);
CREATE TABLE landings(
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('one','train')), state TEXT NOT NULL, exit_code INTEGER, reason TEXT,
  requested TEXT NOT NULL, updated TEXT NOT NULL, asked_by TEXT NOT NULL DEFAULT 'queue', gave_up INTEGER NOT NULL DEFAULT 0, merged_as TEXT, proof TEXT);
CREATE TABLE lanes(id TEXT PRIMARY KEY, refs TEXT NOT NULL, runner TEXT NOT NULL,
      model TEXT NOT NULL, cap_usd REAL NOT NULL, until TEXT NOT NULL, expires TEXT, state TEXT NOT NULL,
      stop_reason TEXT, failures INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, card INTEGER NOT NULL DEFAULT 0,
      decided TEXT, max_jobs INTEGER, noticed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE list_items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id),
  text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  UNIQUE(list_id, normalized_text)
);
CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE live_index_cache(route TEXT NOT NULL, key TEXT NOT NULL, answer TEXT NOT NULL, snapshot TEXT, commit_sha TEXT, read_at TEXT NOT NULL, PRIMARY KEY(route, key));
CREATE TABLE machine_samples(base TEXT NOT NULL,at TEXT NOT NULL,load REAL NOT NULL,cores INTEGER NOT NULL,free REAL,programs TEXT NOT NULL,PRIMARY KEY(base,at));
CREATE TABLE main_restarts(project TEXT NOT NULL,workflow TEXT NOT NULL,head TEXT NOT NULL,at TEXT NOT NULL,refused TEXT,PRIMARY KEY(project,workflow,head));
CREATE TABLE milestones(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '');
CREATE TABLE model_usage(id TEXT PRIMARY KEY, operation TEXT NOT NULL, started TEXT NOT NULL, record TEXT NOT NULL);
CREATE TABLE notice_digests(day TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE orchestration_chunks(run_id TEXT NOT NULL REFERENCES orchestration_runs(id), chunk_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','queued','coding','reviewing','refining','approved','failed','blocked','cancelled')), depends_on_json TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0, item_keys_json TEXT NOT NULL, reason TEXT CHECK(reason IS NULL OR reason IN ('review_budget_exhausted','owner_decision_required','uncertain_effect','interrupted_during_mutation','upstream_failed','step_failed','step_timeout','call_limit_reached','action_limit_reached','plan_call_limit_reached','cloud_limit_reached')), mutation_started_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id));
CREATE TABLE orchestration_handoffs(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, handoff_seq INTEGER NOT NULL, from_role TEXT NOT NULL, to_role TEXT NOT NULL, verdict TEXT, summary TEXT NOT NULL, artifact_refs_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id, handoff_seq), FOREIGN KEY(run_id, chunk_id) REFERENCES orchestration_chunks(run_id, chunk_id));
CREATE TABLE orchestration_owner_cards(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, stop INTEGER NOT NULL, delivery_id TEXT NOT NULL UNIQUE, settled TEXT, PRIMARY KEY(run_id, chunk_id, stop));
CREATE TABLE orchestration_piece_sorties(run_id TEXT NOT NULL, chunk_id TEXT NOT NULL, sortie_id TEXT NOT NULL, PRIMARY KEY(run_id, chunk_id));
CREATE TABLE orchestration_plan_calls(sortie_id TEXT NOT NULL, plan_hash TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(sortie_id, plan_hash));
CREATE TABLE orchestration_runs(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('planned','running','completed','failed','blocked','cancelled')), plan_json TEXT NOT NULL, limits_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE outside_agent_runs(id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', step TEXT, what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL, ended TEXT, how TEXT);
CREATE TABLE outside_agents(step TEXT PRIMARY KEY, runner TEXT NOT NULL, what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL);
CREATE TABLE pantry_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  shelf_life_days INTEGER,
  shelf_life_confirmed INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL
);
CREATE TABLE pantry_purchases (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES pantry_items(id),
  purchased_at TEXT NOT NULL,
  source TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE TABLE peer_approvals_used(token TEXT PRIMARY KEY, sender TEXT NOT NULL, approval_id TEXT NOT NULL, used TEXT NOT NULL);
CREATE TABLE pr_namings(
  subject TEXT PRIMARY KEY,
  naming TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('not named','named','given up')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL,
  updated TEXT NOT NULL);
CREATE TABLE pr_review_classes(
  subject TEXT PRIMARY KEY,
  class TEXT NOT NULL CHECK(class IN ('none','quick','design','security')),
  set_at TEXT NOT NULL);
CREATE TABLE pr_review_looks(
  id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT, tried TEXT NOT NULL, why TEXT, since TEXT, budget TEXT);
CREATE TABLE pr_review_runs(
  id INTEGER PRIMARY KEY, reader TEXT NOT NULL, review INTEGER NOT NULL, began TEXT NOT NULL, ended TEXT, tokens INTEGER NOT NULL);
CREATE TABLE pr_reviews(
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL, base TEXT NOT NULL,
  class TEXT NOT NULL CHECK(class IN ('quick','design','security')), builders TEXT NOT NULL,
  reader TEXT, model TEXT, why TEXT,
  state TEXT NOT NULL CHECK(state IN ('waiting','running','approved','changes','failed','gone')),
  tries INTEGER NOT NULL DEFAULT 0, asked TEXT NOT NULL, started TEXT, ended TEXT, note TEXT,
  tokens INTEGER NOT NULL DEFAULT 0, findings TEXT, posted TEXT, shown TEXT, told TEXT, partly INTEGER NOT NULL DEFAULT 0, large INTEGER NOT NULL DEFAULT 0,
  UNIQUE(repo, pr, head, base));
CREATE TABLE printed_parts(
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL,
  file_key TEXT NOT NULL UNIQUE,
  material TEXT NOT NULL DEFAULT 'TPU',
  slicer_profile TEXT NOT NULL,
  external_spool INTEGER NOT NULL DEFAULT 1 CHECK (external_spool IN (0, 1)),
  objects_per_print INTEGER NOT NULL DEFAULT 1 CHECK (objects_per_print >= 1),
  variant TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE prompt_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sampled_at_ms INTEGER NOT NULL,
  route TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  tool_schema_tokens INTEGER NOT NULL,
  tool_schema_share REAL NOT NULL
);
CREATE TABLE provenance_migrations(id TEXT PRIMARY KEY);
CREATE TABLE push_last_result(id TEXT PRIMARY KEY, at TEXT NOT NULL, ok INTEGER NOT NULL, status INTEGER NOT NULL, reason TEXT);
CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT NOT NULL, user_agent TEXT, device_id TEXT);
CREATE TABLE push_vapid(id TEXT PRIMARY KEY, public_key TEXT NOT NULL, private_key TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE queue_agents(queue INTEGER NOT NULL, batch INTEGER NOT NULL, runner TEXT NOT NULL, step TEXT NOT NULL, since TEXT NOT NULL, ended TEXT, PRIMARY KEY(queue, batch));
CREATE TABLE queue_batch_effort(queue INTEGER NOT NULL, batch INTEGER NOT NULL, hours REAL NOT NULL, context_out INTEGER NOT NULL, PRIMARY KEY(queue, batch));
CREATE TABLE queue_batch_notes(queue INTEGER NOT NULL, batch INTEGER NOT NULL, note TEXT NOT NULL, PRIMARY KEY(queue, batch));
CREATE TABLE queue_batches(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, PRIMARY KEY(queue, batch));
CREATE TABLE queue_busy_hold(id INTEGER PRIMARY KEY CHECK(id = 1), since INTEGER NOT NULL, seen INTEGER NOT NULL, said TEXT CHECK(said IN ('info','important')));
CREATE TABLE queue_closings(queue INTEGER NOT NULL, batch INTEGER NOT NULL, sweep TEXT NOT NULL, sweep_note TEXT, sweep_updated TEXT, report TEXT, report_written TEXT, PRIMARY KEY(queue, batch), FOREIGN KEY(queue, batch) REFERENCES queue_batches(queue, batch));
CREATE TABLE queue_controls(queue INTEGER PRIMARY KEY, control TEXT NOT NULL CHECK(control IN ('paused','stopped')), since TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE queue_drafts(queue INTEGER NOT NULL, step TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(queue, step));
CREATE TABLE queue_go_on(queue INTEGER NOT NULL, provider TEXT NOT NULL, until TEXT, approval TEXT NOT NULL, PRIMARY KEY(queue, provider));
CREATE TABLE queue_grants(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, approval TEXT, state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','interrupted','ended')), steps TEXT NOT NULL, round INTEGER NOT NULL, reason TEXT, created TEXT NOT NULL, decided TEXT, cover TEXT, switch_to TEXT, first_round INTEGER, PRIMARY KEY(queue, batch));
CREATE TABLE queue_jobs(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, job_id TEXT PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('running','ended','failed','interrupted')), round INTEGER NOT NULL, reason TEXT, started TEXT NOT NULL, ended TEXT, cause TEXT, reset_at TEXT, notified TEXT, stopped TEXT, grant_id TEXT, counts_for TEXT);
CREATE TABLE queue_late_sweeps(step TEXT PRIMARY KEY, pr INTEGER, verdict TEXT NOT NULL, reason TEXT NOT NULL, checked TEXT NOT NULL, said TEXT);
CREATE TABLE queue_nights(queue INTEGER PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, from_time TEXT NOT NULL, to_time TEXT NOT NULL);
CREATE TABLE queue_runs(queue INTEGER PRIMARY KEY, after INTEGER NOT NULL);
CREATE TABLE queue_seen_marks(step TEXT PRIMARY KEY, mark TEXT NOT NULL);
CREATE TABLE queue_skip_marks(step TEXT PRIMARY KEY, mark TEXT NOT NULL, skips INTEGER NOT NULL);
CREATE TABLE queue_standing(id TEXT PRIMARY KEY, queue INTEGER NOT NULL, runner TEXT NOT NULL, model TEXT NOT NULL, until TEXT, steps INTEGER, approval TEXT, state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','ended')), reason TEXT, created TEXT NOT NULL, decided TEXT, said TEXT, base TEXT, told TEXT);
CREATE TABLE queue_state_changes(id INTEGER PRIMARY KEY, queue INTEGER NOT NULL, at TEXT NOT NULL, state TEXT NOT NULL, reason_en TEXT, reason_it TEXT);
CREATE TABLE queue_step_asides(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, PRIMARY KEY(queue, batch, step));
CREATE TABLE queue_step_briefs(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, brief TEXT NOT NULL, PRIMARY KEY(queue, batch, step));
CREATE TABLE queue_steps(queue INTEGER NOT NULL, batch INTEGER NOT NULL, position INTEGER NOT NULL, step TEXT NOT NULL, state TEXT NOT NULL, pr INTEGER, note TEXT, updated TEXT, PRIMARY KEY(queue, batch, step));
CREATE TABLE queue_stuck(queue INTEGER PRIMARY KEY, reasons TEXT NOT NULL, causes TEXT NOT NULL, since TEXT NOT NULL, said TEXT);
CREATE TABLE queue_sweep_prs(step TEXT NOT NULL, pr INTEGER NOT NULL, queue INTEGER NOT NULL, batch INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('waiting','opening','opened','left','closed')), branch TEXT, approval TEXT, sweep_pr INTEGER, why TEXT, updated TEXT NOT NULL, PRIMARY KEY(step, pr));
CREATE TABLE queue_verified_landings(landing INTEGER PRIMARY KEY);
CREATE TABLE queue_windows(provider TEXT PRIMARY KEY, unread TEXT);
CREATE TABLE registry(id TEXT PRIMARY KEY, serial INTEGER NOT NULL, kind TEXT NOT NULL, base_id TEXT NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL, received TEXT NOT NULL);
CREATE TABLE registry_roots(id TEXT PRIMARY KEY REFERENCES registry(id),root TEXT NOT NULL);
CREATE TABLE registry_seen(root TEXT NOT NULL,base_id TEXT NOT NULL,last_seen TEXT NOT NULL,PRIMARY KEY(root,base_id));
CREATE TABLE reminder_done(reminder_id TEXT PRIMARY KEY REFERENCES reminders(id), at TEXT NOT NULL);
CREATE TABLE reminder_times(reminder_id TEXT PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'at', "end" TEXT);
CREATE TABLE reminders(id TEXT PRIMARY KEY, title TEXT NOT NULL, due TEXT NOT NULL, created TEXT NOT NULL, delivered TEXT, cancelled TEXT);
CREATE TABLE resume_intents (
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_worker TEXT,
  target_fingerprint TEXT NOT NULL,
  permission_scope TEXT NOT NULL,
  reset_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  max_attempts INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  backoff_ms INTEGER NOT NULL DEFAULT 60000,
  next_attempt_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  cancel_reason TEXT,
  cancelled_at INTEGER,
  last_error TEXT,
  outcome_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE resume_runs (
  intent_id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  processes TEXT NOT NULL,
  owner_pid INTEGER NOT NULL,
  owner_started INTEGER
);
CREATE TABLE root_migration_clock(id INTEGER PRIMARY KEY CHECK(id=1),value INTEGER NOT NULL);
CREATE TABLE root_migration_recovery(id INTEGER PRIMARY KEY,digest TEXT NOT NULL,fence INTEGER NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE root_migration_resource(id INTEGER PRIMARY KEY CHECK(id=1),digest TEXT NOT NULL,fence INTEGER NOT NULL,nonce TEXT NOT NULL,pid INTEGER NOT NULL);
CREATE TABLE root_migrations(digest TEXT PRIMARY KEY,plan TEXT NOT NULL,state TEXT NOT NULL,phase TEXT NOT NULL,fence INTEGER NOT NULL,nonce TEXT NOT NULL,pid INTEGER NOT NULL,backupHash TEXT);
CREATE TABLE saved_document_history(
   sequence INTEGER PRIMARY KEY AUTOINCREMENT,
   document_id TEXT NOT NULL,
   kind TEXT NOT NULL,
   title TEXT NOT NULL,
   category TEXT NOT NULL,
   body TEXT NOT NULL,
   source TEXT NOT NULL,
   created TEXT NOT NULL
 );
CREATE TABLE saved_documents(
   id TEXT PRIMARY KEY,
   title TEXT NOT NULL,
   category TEXT NOT NULL,
   body TEXT NOT NULL,
   status TEXT NOT NULL,
   source TEXT NOT NULL,
   sortie_id TEXT,
   tainted INTEGER NOT NULL DEFAULT 0,
   shareable INTEGER NOT NULL DEFAULT 0,
   created TEXT NOT NULL,
   updated TEXT NOT NULL
 );
CREATE VIRTUAL TABLE saved_documents_fts USING fts5(title, category, body, document_id UNINDEXED);
CREATE TABLE saved_photos(
   id TEXT PRIMARY KEY,
   owner_kind TEXT NOT NULL,
   owner_id TEXT NOT NULL,
   step_index INTEGER,
   mime_type TEXT NOT NULL,
   byte_size INTEGER NOT NULL,
   sha256 TEXT NOT NULL,
   rel_path TEXT NOT NULL,
   caption TEXT NOT NULL DEFAULT '',
   created TEXT NOT NULL
 );
CREATE TABLE schedule_runs(schedule_id TEXT NOT NULL REFERENCES schedules(id),slot TEXT NOT NULL,state TEXT NOT NULL,reason TEXT,late INTEGER NOT NULL,created TEXT NOT NULL,PRIMARY KEY(schedule_id,slot));
CREATE TABLE schedules(id TEXT PRIMARY KEY,name TEXT NOT NULL,job TEXT NOT NULL,when_ TEXT NOT NULL,time_zone TEXT NOT NULL,state TEXT NOT NULL,next_at TEXT,created TEXT NOT NULL);
CREATE TABLE session_limit_targets (
  intent_id TEXT PRIMARY KEY REFERENCES resume_intents(id),
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  prompt TEXT,
  notice_id TEXT
, job_id TEXT, sortie_id TEXT, by_queue INTEGER NOT NULL DEFAULT 0, head TEXT, files TEXT, spent_usd REAL, run_id TEXT, told TEXT, goes_on_from TEXT);
CREATE TABLE session_pauses (
  session_id TEXT PRIMARY KEY,
  repo_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  note_path TEXT,
  reset_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  taken_by TEXT,
  paused_at INTEGER NOT NULL DEFAULT 0,
  taken_at INTEGER,
  awake_ms INTEGER NOT NULL DEFAULT 0,
  last_look INTEGER,
  told INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE settings_override(key TEXT PRIMARY KEY, value TEXT NOT NULL, set_at TEXT NOT NULL);
CREATE TABLE sortie_controls(sortie_id TEXT PRIMARY KEY REFERENCES sorties(id), stage TEXT NOT NULL, max_actions INTEGER NOT NULL);
CREATE TABLE sorties(id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, trust TEXT NOT NULL, status TEXT NOT NULL, rejects INTEGER NOT NULL DEFAULT 0, spent REAL NOT NULL DEFAULT 0, created TEXT NOT NULL, closed TEXT);
CREATE TABLE spares(
  id TEXT PRIMARY KEY,
  component_model TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  new_count INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE ssh_hosts(alias TEXT PRIMARY KEY, label TEXT NOT NULL);
CREATE TABLE stall_notices(key TEXT PRIMARY KEY, kind TEXT NOT NULL, repo TEXT, what TEXT NOT NULL, night INTEGER NOT NULL, since TEXT NOT NULL, raised TEXT);
CREATE TABLE terminal_commands (
  line TEXT PRIMARY KEY,
  first_run TEXT NOT NULL
);
CREATE TABLE terminal_layouts (
  device TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  saved TEXT NOT NULL
);
CREATE TABLE terminal_open (
  id TEXT PRIMARY KEY,
  sortie_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  device TEXT NOT NULL,
  started TEXT NOT NULL,
  mains TEXT NOT NULL,
  label TEXT NOT NULL,
  ended INTEGER NOT NULL DEFAULT 0
, unguarded INTEGER NOT NULL DEFAULT 0);
CREATE TABLE terminal_screen_layouts (
  device TEXT NOT NULL,
  screens TEXT NOT NULL,
  windows TEXT NOT NULL,
  saved TEXT NOT NULL,
  PRIMARY KEY (device, screens)
);
CREATE TABLE thread_messages(
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  kind TEXT NOT NULL CHECK(kind IN ('message','question','answer','event','decision')),
  author_kind TEXT NOT NULL,
  actor TEXT,
  body TEXT NOT NULL,
  created TEXT NOT NULL,
  answers TEXT,
  wait_until TEXT);
CREATE TABLE threads(
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL UNIQUE,
  labels TEXT NOT NULL DEFAULT '{}',
  created TEXT NOT NULL);
CREATE TABLE updater_runs(id INTEGER PRIMARY KEY,unit TEXT NOT NULL,"from" TEXT NOT NULL,"to" TEXT NOT NULL,state TEXT NOT NULL,at TEXT NOT NULL,arrived TEXT,ended TEXT,why TEXT);
CREATE TABLE watch_cursors(trigger_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,sequence INTEGER NOT NULL);
CREATE TABLE watch_notices(id TEXT PRIMARY KEY,sortie_id TEXT NOT NULL REFERENCES sorties(id),message TEXT NOT NULL,delivery_id TEXT UNIQUE REFERENCES deliveries(id));
CREATE TABLE watch_runs(trigger_id TEXT NOT NULL,slot TEXT NOT NULL,sortie_id TEXT NOT NULL UNIQUE REFERENCES sorties(id),request TEXT NOT NULL,max_steps INTEGER NOT NULL,definition TEXT NOT NULL,state TEXT NOT NULL,created TEXT NOT NULL,started TEXT,finished TEXT,PRIMARY KEY(trigger_id,slot));
CREATE TABLE watch_steps(sortie_id TEXT PRIMARY KEY REFERENCES sorties(id),used INTEGER NOT NULL);
CREATE TABLE week_notices(week_key TEXT PRIMARY KEY, said TEXT NOT NULL);
CREATE TABLE whole_job_handoffs (
      job_id TEXT PRIMARY KEY,
      target_base TEXT NOT NULL,
      selection_reason TEXT NOT NULL,
      args_digest TEXT NOT NULL,
      scroll_floor_digest TEXT NOT NULL,
      state TEXT NOT NULL,
      receipt_json TEXT,
      resource_lock TEXT,
      attempts INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
CREATE TABLE worker_approvals(approval_id TEXT PRIMARY KEY,lease TEXT NOT NULL, persisted_decision TEXT);
CREATE TABLE worker_cancellations(id TEXT NOT NULL,owner TEXT NOT NULL,reason TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE worker_jobs(fence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,owner TEXT NOT NULL,sequence INTEGER,hash TEXT,session TEXT NOT NULL,epoch INTEGER NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL,result TEXT,worker_key TEXT NOT NULL DEFAULT '',owner_key TEXT NOT NULL DEFAULT '',legacy_original TEXT,UNIQUE(owner,sequence));
CREATE TABLE worker_legacy_outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE worker_outbox_attempts(id TEXT PRIMARY KEY,attempted TEXT NOT NULL);
CREATE TABLE worker_outbox_cancels(id TEXT PRIMARY KEY,reason TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE worker_outbox_reconciliations(id TEXT NOT NULL,action TEXT NOT NULL,reason TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE worker_releases(id TEXT NOT NULL,fence INTEGER NOT NULL,reason TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE worker_sessions(owner TEXT PRIMARY KEY,session TEXT NOT NULL,epoch INTEGER NOT NULL,active INTEGER NOT NULL,worker_key TEXT NOT NULL,owner_key TEXT NOT NULL);
CREATE TABLE workshop_drafts(
  kind TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated TEXT NOT NULL);
CREATE TABLE workshop_finding_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL, reason TEXT NOT NULL, pr TEXT, updated TEXT NOT NULL, repo TEXT NOT NULL DEFAULT '', review TEXT NOT NULL DEFAULT '', last TEXT NOT NULL DEFAULT '', measure TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '');
CREATE TABLE workshop_gap_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL, reason TEXT NOT NULL, pr TEXT, updated TEXT NOT NULL);
CREATE TABLE workshop_review_marks(repo TEXT NOT NULL, file TEXT NOT NULL, last TEXT NOT NULL, mark TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL, measure TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '', PRIMARY KEY(repo, file, last));
CREATE TABLE workshop_step_notes(ref TEXT PRIMARY KEY, text TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE workshop_views(id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL);
CREATE INDEX actions_sortie ON actions(sortie_id);
CREATE INDEX approvals_pending ON approvals(expires) WHERE decision IS NULL;
CREATE UNIQUE INDEX batteries_number_series_idx
  ON batteries(pack_number, COALESCE(lower(series), ''), COALESCE(lower(series_color), ''));
CREATE INDEX battery_notes_battery_idx ON battery_notes(battery_id, recorded_at);
CREATE INDEX battery_resistance_battery_idx ON battery_resistance_records(battery_id, recorded_at);
CREATE INDEX battery_usage_battery_idx ON battery_usage_records(battery_id, recorded_at);
CREATE INDEX chronicle_eva_entries_day ON chronicle_eva_entries(day DESC, language);
CREATE INDEX coding_runs_job ON coding_runs(job_id);
CREATE INDEX coding_runs_started ON coding_runs(started, run_id);
CREATE INDEX deliveries_kind_created ON deliveries(kind,created);
CREATE UNIQUE INDEX delivery_channels_receipt ON delivery_channels(receipt) WHERE receipt IS NOT NULL;
CREATE INDEX delivery_levels_waiting ON delivery_levels(delivery_id) WHERE held=1 AND digest IS NULL AND level='info';
CREATE INDEX drone_crashes_time_idx ON drone_crashes(crashed_at DESC);
CREATE INDEX drone_parts_drone_idx ON drone_parts(drone_id);
CREATE UNIQUE INDEX drone_parts_slot_idx ON drone_parts(drone_id, category, position) WHERE status <> 'removed';
CREATE INDEX eva_jobs_lock ON eva_jobs(lock_key,state);
CREATE INDEX events_kind_sequence ON events(kind,sequence);
CREATE INDEX events_sortie ON events(sortie_id, sequence);
CREATE INDEX idx_health_samples_time ON health_samples (sampled_at_ms DESC);
CREATE INDEX idx_list_items_list_pos ON list_items(list_id, position);
CREATE INDEX idx_pantry_purchases_item ON pantry_purchases(item_id, purchased_at DESC);
CREATE INDEX idx_prompt_samples_time ON prompt_samples (sampled_at_ms DESC);
CREATE INDEX idx_resume_intents_status_next
  ON resume_intents(status, next_attempt_at);
CREATE INDEX milestones_subject ON milestones(subject,kind,id);
CREATE INDEX orchestration_runs_open ON orchestration_runs(status) WHERE status IN ('planned','running','blocked');
CREATE INDEX orchestration_runs_sortie ON orchestration_runs(sortie_id);
CREATE UNIQUE INDEX queue_jobs_running ON queue_jobs(queue) WHERE state = 'running';
CREATE UNIQUE INDEX queue_standing_live ON queue_standing(queue) WHERE state IN ('proposed', 'approved');
CREATE INDEX queue_state_changes_at ON queue_state_changes(queue, at);
CREATE INDEX reminders_due ON reminders(due);
CREATE INDEX reminders_pending_due ON reminders(due) WHERE delivered IS NULL AND cancelled IS NULL;
CREATE INDEX saved_documents_category_status ON saved_documents(category, status);
CREATE INDEX saved_photos_owner ON saved_photos(owner_kind, owner_id, step_index);
CREATE INDEX watch_pending ON watch_runs(state,created);
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
CREATE TRIGGER fact_history_no_delete BEFORE DELETE ON fact_history BEGIN SELECT RAISE(ABORT,'fact history is append-only'); END;
CREATE TRIGGER fact_history_no_update BEFORE UPDATE ON fact_history BEGIN SELECT RAISE(ABORT,'fact history is append-only'); END;
CREATE TRIGGER milestones_no_delete BEFORE DELETE ON milestones BEGIN SELECT RAISE(ABORT,'milestones are append-only'); END;
CREATE TRIGGER milestones_no_update BEFORE UPDATE ON milestones BEGIN SELECT RAISE(ABORT,'milestones are append-only'); END;
CREATE TRIGGER orchestration_handoffs_no_delete BEFORE DELETE ON orchestration_handoffs BEGIN SELECT RAISE(ABORT,'handoffs are append-only'); END;
CREATE TRIGGER orchestration_handoffs_no_update BEFORE UPDATE ON orchestration_handoffs BEGIN SELECT RAISE(ABORT,'handoffs are append-only'); END;
CREATE TRIGGER orchestration_plan_calls_no_decrease BEFORE UPDATE ON orchestration_plan_calls WHEN NEW.calls <= OLD.calls OR NEW.sortie_id <> OLD.sortie_id OR NEW.plan_hash <> OLD.plan_hash BEGIN SELECT RAISE(ABORT,'the count only grows'); END;
CREATE TRIGGER orchestration_plan_calls_no_delete BEFORE DELETE ON orchestration_plan_calls BEGIN SELECT RAISE(ABORT,'the count only grows'); END;
CREATE TRIGGER registry_no_delete BEFORE DELETE ON registry BEGIN SELECT RAISE(ABORT,'registry records are append-only'); END;
CREATE TRIGGER registry_no_update BEFORE UPDATE ON registry BEGIN SELECT RAISE(ABORT,'registry records are append-only'); END;
CREATE TRIGGER registry_roots_no_delete BEFORE DELETE ON registry_roots BEGIN SELECT RAISE(ABORT,'registry root bindings are immutable'); END;
CREATE TRIGGER registry_roots_no_update BEFORE UPDATE ON registry_roots BEGIN SELECT RAISE(ABORT,'registry root bindings are immutable'); END;
CREATE TRIGGER saved_document_history_no_delete BEFORE DELETE ON saved_document_history BEGIN SELECT RAISE(ABORT,'saved document history is append-only'); END;
CREATE TRIGGER saved_document_history_no_update BEFORE UPDATE ON saved_document_history BEGIN SELECT RAISE(ABORT,'saved document history is append-only'); END;
PRAGMA user_version=5;
