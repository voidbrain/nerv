/**
 * F-256-T72: what must be there after a restart: each kind of open thing that NERV keeps in its database. A new kind that
 * must survive a restart gets its line here; test/restart-kept.test.ts opens one of each, restarts and compares, and the
 * updater compares after every update of NERV.
 */
import type { DatabaseSync } from 'node:sqlite';

interface Kept {
  what: string;
  /** One of them. */
  one: string;
  table: string;
  /** What names one row. */
  key: string;
  open: string;
  /** The owner often removes its row by hand: that it is gone says nothing by itself. */
  removable?: true;
}
// A pause has no other trace: one the owner ended in the minutes of an update is named too, which is better than silence.
export const KEPT: readonly Kept[] = [
  {
    what: 'reminders',
    one: 'reminder',
    table: 'reminders',
    key: 'id',
    open: 'delivered IS NULL AND cancelled IS NULL',
  },
  { what: 'waiting cards', one: 'waiting card', table: 'approvals', key: 'id', open: 'decision IS NULL' },
  {
    what: 'queue batches',
    one: 'queue batch',
    table: 'queue_batches',
    key: "queue || '/' || batch",
    open: "EXISTS (SELECT 1 FROM queue_steps s WHERE s.queue = queue_batches.queue AND s.batch = queue_batches.batch AND s.state = 'open')",
  },
  {
    what: 'queue permissions',
    one: 'queue permission',
    table: 'queue_standing',
    key: 'id',
    open: "state = 'approved'",
  },
  { what: 'paused queues', one: 'paused queue', table: 'queue_controls', key: 'queue', open: '1' },
  { what: 'schedules', one: 'schedule', table: 'schedules', key: 'id', open: "state IN ('on','paused')" },
  {
    what: 'plans',
    one: 'plan',
    table: 'orchestration_runs',
    key: 'id',
    open: "status IN ('planned','running','blocked')",
  },
  {
    what: 'paused sessions',
    one: 'paused session',
    table: 'session_pauses',
    key: 'session_id',
    open: "status IN ('waiting','weekly')",
  },
  { what: 'terminals', one: 'terminal', table: 'terminal_open', key: 'id', open: 'ended = 0', removable: true },
];

function keys(db: DatabaseSync, { table, key }: Kept, where: string): string[] {
  // Some tables are made at their first use.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return [];
  const rows = db.prepare(`SELECT ${key} AS k FROM ${table} WHERE ${where} ORDER BY k`).all() as { k: unknown }[];
  return rows.map((r) => String(r.k));
}

/** What is open now, by kind. */
export const readKept = (db: DatabaseSync): Record<string, string[]> =>
  Object.fromEntries(KEPT.map((kind) => [kind.what, keys(db, kind, kind.open)]));

/** What was open before and has no row any more, in words; what was done meanwhile keeps its row. */
export function lostKept(before: Record<string, string[]>, db: DatabaseSync): string[] {
  return KEPT.filter((kind) => !kind.removable).flatMap((kind) => {
    const there = new Set(keys(db, kind, '1'));
    const gone = (before[kind.what] ?? []).filter((k) => !there.has(k)).length;
    return gone ? [`Open before and gone now: ${gone} ${gone === 1 ? kind.one : kind.what}.`] : [];
  });
}
