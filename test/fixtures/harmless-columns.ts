/**
 * F-174-T86: columns whose name sounds like a key or a sign-in and that hold something else: a name to look things up by, a
 * count, a check sum, a public signature, who wrote it.
 */
export const HARMLESS = [
    'alert_episodes.alert_key',
    'coding_runs.tests_passed',
    'coding_runs.tokens',
    'common_settings.issuer_key',
    'common_settings.signature',
    'coordinator_replication_pending.key_json',
    'eva_jobs.hash',
    'eva_jobs.lock_key',
    'grants.args_hash',
    'keeper_outcomes.author',
    'keeper_repairs.key',
    'live_index_cache.key',
    'orchestration_chunks.item_keys_json',
    'orchestration_plan_calls.plan_hash',
    'printed_parts.file_key',
    'prompt_samples.prompt_tokens',
    'prompt_samples.tool_schema_tokens',
    'push_vapid.public_key',
    'registry.signature',
    'root_migrations.backupHash',
    'settings_override.key',
    'stall_notices.key',
    'thread_messages.author_kind',
    'week_notices.week_key',
    'worker_jobs.hash',
    'workshop_finding_decisions.key',
    'workshop_gap_decisions.key',
];
