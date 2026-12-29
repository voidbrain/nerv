import { existsSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { withoutGuards } from './append-only.ts';
import { DOCUMENTS_IN, GONE } from './outside-text.ts';
import { LOW_DISK_BYTES, snapshotDates, takeSnapshot } from './snapshots.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-137-T03: how long each table with personal content keeps its rows. The limits are the owner's option A
 * (F-137-T02, docs/design/personal-content-inventory.md). Tables that already prune themselves (health and prompt
 * samples, sign-in tickets, the replication log, coding job history) are not listed here.
 */
export const RETENTION = {
  /** Tool results, arguments, card text and request titles of a closed sortie. */
  ledgerDays: 90,
  episodeDays: 365,
  /** The history of a forgotten fact or removed document. */
  forgottenHistoryDays: 30,
  diaryDays: 365,
  reminderDays: 180,
  inboxDays: 90,
  watchDays: 90,
  /** Work sent to another base, orchestration runs, coding job detail, agents outside NERV, ticked list items. */
  workDays: 30,
  pantryDays: 365,
  milestoneDays: 365,
  crashDays: 730,
  retiredBatteryDays: 365,
} as const;

type Db = DatabaseSync;

/**
 * At most this many rows go in one night; the next nights take the rest. A standby base hears of each row, and the main
 * keeps 1,000 batches of 200 notes for one that was away (an update makes two notes): a prune never costs it a new seed.
 */
export const NIGHT_ROWS = 20_000;
/** One transaction takes about this long at most, then the service has its turn. */
const HOLD_MS = 50;
const CHUNK = 200;

/**
 * The rows that go with a deleted one, per table: they name it (`column`), by a foreign key or by its id alone.
 * `keep`: the row stays and forgets the one it named. A test compares this with the schema's foreign keys.
 */
export const DELETED_WITH: Readonly<Record<string, readonly { table: string; column: string; keep?: true }[]>> = {
  episodes: [
    { table: 'episodes_fts', column: 'episode_id' },
    // Forgetting or restoring a summary wrote its words there too.
    { table: 'fact_history', column: 'fact_id' },
  ],
  reminders: [
    { table: 'deliveries', column: 'reminder_id', keep: true },
    { table: 'reminder_done', column: 'reminder_id' },
    { table: 'reminder_times', column: 'reminder_id' },
  ],
  watch_runs: [{ table: 'watch_notices', column: 'sortie_id' }],
  deliveries: [
    { table: 'delivery_channels', column: 'delivery_id' },
    { table: 'delivery_levels', column: 'delivery_id' },
    { table: 'delivery_actors', column: 'delivery_id' },
    { table: 'delivery_coding_jobs', column: 'delivery_id' },
    { table: 'approval_deliveries', column: 'delivery_id' },
    { table: 'watch_notices', column: 'delivery_id' },
    { table: 'daily_briefs', column: 'delivery_id' },
    { table: 'inbox_surfaces', column: 'delivery_id' },
  ],
  kaji_outbox: [
    { table: 'kaji_outbox_pilots', column: 'id' },
    { table: 'kaji_outbox_approvals', column: 'id' },
  ],
  orchestration_runs: [
    { table: 'orchestration_handoffs', column: 'run_id' },
    { table: 'orchestration_chunks', column: 'run_id' },
    { table: 'orchestration_piece_sorties', column: 'run_id' },
    { table: 'orchestration_owner_cards', column: 'run_id' },
  ],
};

/** A job that runs, or whose effect the owner has not settled: its row is the lock (src/eva-jobs.ts). */
const HELD_JOB = "state IN ('running','uncertain')";
/** The Chronicle's first action on each base (src/chronicle.ts). */
const FIRST_REMOTE =
  "SELECT id FROM (SELECT id,MIN(done) FROM kaji_outbox WHERE done IS NOT NULL AND json_valid(result) AND json_extract(result,'$.outcome')='grant' AND json_type(result,'$.error') IS NULL GROUP BY base)";
const NEWEST_DOWN =
  "SELECT MAX(id) FROM milestones WHERE kind IN ('base.down','base.back','route.down','route.back') GROUP BY subject";

/** The next consolidation starts where the newest summary ends. */
const OLD_EPISODE = 'created < ? AND id <> (SELECT id FROM episodes ORDER BY until DESC LIMIT 1)';

/**
 * What is deleted: `due` takes the limit's date. Rows still needed are named here, never left to chance. `blank`: the
 * row stays without the text of that column.
 */
const RULES: readonly { table: string; key: string; days: number; due: string; blank?: string }[] = [
  // B-585-T07: what recalled a summary goes by the requests in its row (src/outside-records.ts), also after its year.
  {
    table: 'episodes',
    key: 'id',
    days: RETENTION.episodeDays,
    due: `${OLD_EPISODE} AND exchanges > 0 AND summary <> '${GONE}'`,
    blank: 'summary',
  },
  { table: 'episodes', key: 'id', days: RETENTION.episodeDays, due: `${OLD_EPISODE} AND exchanges = 0` },
  {
    table: 'fact_history',
    key: 'rowid',
    days: RETENTION.forgottenHistoryDays,
    due: "fact_id IN (SELECT id FROM facts WHERE status='forgotten' AND updated < ?)",
  },
  {
    table: 'saved_document_history',
    key: 'rowid',
    days: RETENTION.forgottenHistoryDays,
    due: "document_id IN (SELECT id FROM saved_documents WHERE status<>'active' AND updated < ?)",
  },
  { table: 'chronicle_eva_entries', key: 'rowid', days: RETENTION.diaryDays, due: 'written_at < ?' },
  { table: 'reminders', key: 'id', days: RETENTION.reminderDays, due: 'COALESCE(delivered, cancelled) < ?' },
  { table: 'watch_runs', key: 'sortie_id', days: RETENTION.watchDays, due: 'finished < ?' },
  {
    table: 'deliveries',
    key: 'id',
    days: RETENTION.inboxDays,
    // F-193-T06: a question a plan still waits on stays, also once it was read.
    due: 'read_at < ? AND id NOT IN (SELECT delivery_id FROM orchestration_owner_cards WHERE settled IS NULL)',
  },
  {
    table: 'kaji_outbox',
    key: 'id',
    days: RETENTION.workDays,
    // A result nobody is sure of waits for the owner, as a job's does.
    due: `done < ? AND id NOT IN (${FIRST_REMOTE}) AND NOT (json_valid(result) AND COALESCE(json_extract(result,'$.outcome'),'')='uncertain')`,
  },
  {
    table: 'orchestration_runs',
    key: 'id',
    days: RETENTION.workDays,
    due: "status IN ('completed','failed','cancelled') AND updated_at < ? AND sortie_id NOT IN (SELECT id FROM sorties WHERE closed IS NULL)",
  },
  { table: 'eva_jobs', key: 'id', days: RETENTION.workDays, due: `ended < ? AND NOT ${HELD_JOB}` },
  { table: 'outside_agent_runs', key: 'id', days: RETENTION.workDays, due: 'COALESCE(ended, beat) < ?' },
  { table: 'queue_state_changes', key: 'id', days: RETENTION.workDays, due: 'at < ?' },
  { table: 'outside_agents', key: 'step', days: RETENTION.workDays, due: 'beat < ?' },
  { table: 'list_items', key: 'id', days: RETENTION.workDays, due: 'updated < ? AND done=1' },
  { table: 'pantry_purchases', key: 'id', days: RETENTION.pantryDays, due: 'purchased_at < ?' },
  {
    table: 'milestones',
    key: 'id',
    days: RETENTION.milestoneDays,
    due: `at < ? AND kind<>'base.online' AND id NOT IN (${NEWEST_DOWN})`,
  },
  { table: 'drone_crashes', key: 'id', days: RETENTION.crashDays, due: 'crashed_at < ?' },
  ...(['battery_usage_records', 'battery_resistance_records'] as const).map((table) => ({
    table,
    key: 'id',
    days: RETENTION.retiredBatteryDays,
    due: 'battery_id IN (SELECT id FROM batteries WHERE retired_at < ?)',
  })),
];

/** Words of NERV's own that say what a record is, never what somebody wrote; anything not named here goes. */
const OWN_WORDS = new Set(
  'kind type outcome effect pattern vote seat role stage trust expires sortieId actionId approvalId approvalIds jobId of press'.split(
    ' ',
  ),
);

/** The same value without its texts: its shape stays, so whoever reads an old record still can. */
function withoutText(value: unknown, keep: ReadonlySet<string> = new Set(), key = ''): unknown {
  if (typeof value === 'string') return keep.has(key) ? value : GONE;
  if (Array.isArray(value)) return value.map((v) => withoutText(v, keep, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutText(v, keep, k)]));
}

/** An action's values: which document an edit was for (savedDocument in src/outside-records.ts) and a pilot's name for the Chronicle stay. */
function argsWithoutText(tool: string, args: unknown): unknown {
  const keep = tool === 'docs.edit' ? ['id'] : tool === 'pilots.create' ? ['id', 'name', 'domain'] : [];
  // `expired`: never the same values as a new action's, whatever those are (Ledger.sentAgain).
  return { ...(withoutText(args, new Set(keep)) as object), expired: true };
}

/** An event's record: where a text came from, how far it was trusted and which documents it was in stay. */
function eventWithoutText(kind: string, payload: Record<string, unknown>): unknown {
  const { args, result, ...rest } = payload;
  const own =
    kind === 'sortie.opened' || kind === 'context.intake' ? ['source'] : /^action\./.test(kind) ? ['tool'] : [];
  const tool = String(payload.tool);
  return {
    ...(withoutText(rest, new Set([...OWN_WORDS, ...own])) as object),
    ...(args === undefined ? {} : { args: withoutText(args) }),
    ...(result === undefined
      ? {}
      : { result: withoutText(result, new Set(kind === 'action.done' && tool in DOCUMENTS_IN ? ['id'] : [])) }),
  };
}

const tablesOf = (db: Db) =>
  new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name),
  );

/** Closed requests past the limit that nothing still waits for; an empty title says that one's texts are gone. */
function dueRequests(tables: ReadonlySet<string>): string {
  return `closed < ? AND title<>'' AND id NOT IN (SELECT sortie_id FROM orchestration_runs WHERE status IN ('planned','running','blocked'))
    AND id NOT IN (SELECT sortie_id FROM kaji_outbox WHERE done IS NULL)
    AND id NOT IN (SELECT x.sortie_id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.decision IS NULL)
    ${tables.has('eva_jobs') ? `AND id NOT IN (SELECT sortie_id FROM eva_jobs WHERE ${HELD_JOB})` : ''}`;
}

/** A record as it was written; one that cannot be read holds nothing that is known. */
function read(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Blanks one request's texts and returns how many rows that changed. */
function blankRequest(db: Db, id: string): number {
  let rows = 1;
  const rewrite = (
    table: string,
    key: string,
    column: string,
    more: string,
    where: string,
    text: (row: never) => unknown,
  ) => {
    const update = db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${key}=?`);
    for (const row of db.prepare(`SELECT ${key} AS k,${column} AS v${more} FROM ${table} WHERE ${where}`).all(id) as {
      k: string | number;
      v: string;
    }[]) {
      const next = JSON.stringify(text(row as never));
      if (next !== row.v) rows += Number(update.run(next, row.k).changes);
    }
  };
  rewrite('events', 'sequence', 'payload', ',kind', 'sortie_id=?', (r: { v: string; kind: string }) =>
    eventWithoutText(r.kind, read(r.v)),
  );
  rewrite(
    'approvals',
    'id',
    'card',
    '',
    'action_id IN (SELECT id FROM actions WHERE sortie_id=?)',
    (r: { v: string }) => {
      const { args, ...card } = read(r.v);
      return {
        ...(withoutText(card, new Set([...OWN_WORDS, 'tool'])) as object),
        ...(args === undefined ? {} : { args: withoutText(args) }),
      };
    },
  );
  rewrite('actions', 'id', 'args', ',tool', 'sortie_id=?', (r: { v: string; tool: string }) =>
    argsWithoutText(r.tool, read(r.v)),
  );
  db.prepare("UPDATE sorties SET title='' WHERE id=?").run(id);
  return rows;
}

/** How many rows each rule would take now; nothing is changed. A request counts once, whatever it holds. */
export function pruneDue(db: Db, now: Date = new Date()): Record<string, number> {
  const tables = tablesOf(db);
  const count = (table: string, due: string, days: number) =>
    (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${due}`).get(cut(now, days)) as { n: number }).n;
  const due: Record<string, number> = { sorties: count('sorties', dueRequests(tables), RETENTION.ledgerDays) };
  for (const r of RULES) if (tables.has(r.table)) due[r.table] = (due[r.table] ?? 0) + count(r.table, r.due, r.days);
  return due;
}

const cut = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

/**
 * Prunes every table to its limit, NIGHT_ROWS at most, and returns the rows deleted, or for `sorties` the requests and
 * for `episodes` also the summaries blanked, per table (nothing on a repeat run). In short transactions with a pause
 * after each, so that the service goes on meanwhile; one that fails changes nothing, and the next night goes on from
 * there.
 */
export async function pruneRetention(
  db: Db,
  now: Date = new Date(),
  stopped: () => boolean = () => false,
): Promise<Record<string, number>> {
  const tables = tablesOf(db);
  const done: Record<string, number> = {};
  const failed: string[] = [];
  let left = NIGHT_ROWS;
  /** Takes the due rows of one table, a few at a time, until none is left or the night's share is used. */
  const take = async (
    table: string,
    select: string,
    days: number,
    guards: string[],
    work: (ids: string[]) => number,
  ) => {
    // One table that fails, such as one a later version's rows still name, does not stop the others.
    while (left > 0 && !stopped() && !failed.includes(table)) {
      const size = Math.min(CHUNK, left);
      const ids = db
        .prepare(`${select} LIMIT ${size}`)
        .all(cut(now, days))
        .map((r) => String(r.k));
      if (!ids.length) return;
      let gone = 0;
      try {
        transaction(db, () => withoutGuards(db, guards, () => void (gone = work(ids))));
      } catch (e) {
        failed.push(table);
        console.error(
          `Prune of ${table} failed (${String((e as { errcode?: unknown }).errcode ?? 'unexpected error')}).`,
        );
      }
      done[table] = (done[table] ?? 0) + gone;
      await sleep(5);
    }
  };

  await take(
    'sorties',
    `SELECT id AS k FROM sorties WHERE ${dueRequests(tables)}`,
    RETENTION.ledgerDays,
    ['events'],
    (ids) => {
      const until = performance.now() + HOLD_MS;
      let requests = 0;
      for (const id of ids) {
        left -= blankRequest(db, id);
        requests++;
        if (left <= 0 || performance.now() > until) break;
      }
      return requests;
    },
  );
  for (const r of RULES) {
    if (!tables.has(r.table)) continue;
    const named = (DELETED_WITH[r.table] ?? []).filter((d) => tables.has(d.table));
    const plans = r.table === 'orchestration_runs';
    await take(
      r.table,
      `SELECT ${r.key} AS k FROM ${r.table} WHERE ${r.due}`,
      r.days,
      [r.table, ...named.map((d) => d.table), ...(plans ? ['orchestration_plan_calls'] : [])],
      (ids) => {
        const list = JSON.stringify(ids);
        const these = 'IN (SELECT value FROM json_each(?))';
        const run = (sql: string) => {
          const rows = Number(db.prepare(sql).run(list).changes);
          left -= rows;
          return rows;
        };
        // A request's count of calls goes with its last run.
        if (plans)
          run(
            `DELETE FROM orchestration_plan_calls WHERE sortie_id IN (SELECT sortie_id FROM orchestration_runs GROUP BY sortie_id HAVING min(id ${these}))`,
          );
        for (const d of named)
          run(
            d.keep
              ? `UPDATE ${d.table} SET ${d.column}=NULL WHERE ${d.column} ${these}`
              : `DELETE FROM ${d.table} WHERE ${d.column} ${these}`,
          );
        const what = r.blank ? `UPDATE ${r.table} SET ${r.blank}='${GONE}'` : `DELETE FROM ${r.table}`;
        return run(`${what} WHERE CAST(${r.key} AS TEXT) ${these}`);
      },
    );
  }
  // The first action on each base stays for the Chronicle, without what it said.
  if (!stopped())
    transaction(db, () =>
      db
        .prepare(
          `UPDATE kaji_outbox SET args='{}',request='',result='{"outcome":"grant"}' WHERE done < ? AND request<>'' AND id IN (${FIRST_REMOTE})`,
        )
        .run(cut(now, RETENTION.workDays)),
    );
  if (failed.length) throw new Error(`Not pruned: ${failed.join(', ')}.`);
  return done;
}

/** The copy taken before the first prune ever, beside the nightly ones and never replaced: the owner removes it. */
export const FIRST_PRUNE_DIR = 'snapshot-before-first-prune';
const FIRST_PRUNE_FILE = 'first-prune.json';

/**
 * The night's prune, after the night's snapshot, on its own connection. It says how many rows are due before it takes
 * any. Before the first one ever it keeps a verified copy of its own; without that copy nothing is deleted.
 */
export async function nightlyPrune(
  path: string,
  home: string,
  date: string,
  o: {
    now?: Date;
    log?: (line: string) => void;
    stopped?: () => boolean;
    /** A line in the owner's inbox. */
    notice?: (line: string) => Promise<void>;
  } = {},
): Promise<void> {
  const now = o.now ?? new Date();
  const log = o.log ?? ((line: string) => console.error(line));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const due = Object.entries(pruneDue(db, now)).filter(([, n]) => n > 0);
    if (!due.length) return;
    const marker = join(home, FIRST_PRUNE_FILE);
    const first = !existsSync(marker);
    if (first) {
      const dir = join(home, FIRST_PRUNE_DIR);
      // One that is there already is the copy from before the first prune: it is never written over.
      if (!snapshotDates(dir).length) {
        const disk = statfsSync(home);
        if (disk.bavail * disk.bsize < statSync(path).size + LOW_DISK_BYTES)
          throw Object.assign(new Error('No room for the copy before the first prune.'), { code: 'ENOSPC' });
        await takeSnapshot(path, dir, date);
      }
      await o.notice?.(
        `NERV starts to delete what is past the limits you chose. A copy of its database from before that is in ${dir}. NERV never removes it: only you do, when you no longer need it.`,
      );
      writeFileSync(marker, JSON.stringify({ date, due: Object.fromEntries(due) }) + '\n', { mode: 0o600 });
    }
    const counts = due.map(([table, n]) => `${table} ${n}`).join(', ');
    log(
      first
        ? `First prune, ${date}: a copy from before it is in ${FIRST_PRUNE_DIR}. Past their limit: ${counts}.`
        : `Prune ${date}: past their limit: ${counts}.`,
    );
    await pruneRetention(db, now, o.stopped);
  } finally {
    db.close();
  }
}
