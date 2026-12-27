/**
 * Columns of NERV's own databases, and of a copy of one anywhere, that hold a key, a sign-in or an address that is one:
 * listed with their table, never read. A test compares this with the names in the tables that the code makes; a new
 * column with an ordinary name that holds one is added here by hand. Free text is shown as it is.
 */
export const CLOSED_COLUMNS: ReadonlySet<string> = new Set([
  'push_vapid.private_key',
  'push_subscriptions.endpoint',
  'push_subscriptions.p256dh',
  'push_subscriptions.auth',
  'worker_sessions.session',
  'worker_sessions.worker_key',
  'worker_sessions.owner_key',
  'worker_jobs.session',
  'worker_jobs.worker_key',
  'worker_jobs.owner_key',
  'worker_approvals.lease',
  'peer_approvals_used.token',
  'kaji_outbox_approvals.approval',
  'session_limit_targets.session_id',
  'session_pauses.session_id',
  // The session's ID again: the note's file name, and the session that took the pause.
  'session_pauses.note_path',
  'session_pauses.taken_by',
  // And in the resumes that wait: what they are for, what they may do and what they came to.
  'resume_intents.target_id',
  'resume_intents.target_fingerprint',
  'resume_intents.permission_scope',
  'resume_intents.outcome_json',
  'root_migrations.nonce',
  'root_migration_resource.nonce',
  'resource.nonce',
  'bootstrap_resource.nonce',
  'clients.hash',
  'tickets.hash',
  'panels.hash',
  'panel_tickets.hash',
]);
