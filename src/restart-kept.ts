/**
 * F-256-T72: what must be there after a restart: each kind of open thing that NERV keeps in its database. A new kind that
 * must survive a restart gets its line here; test/restart-kept.test.ts opens one of each, restarts and compares, and the
 * updater compares after every update of NERV.
 */
import type { DatabaseSync } from 'node:sqlite';

interface Kept {
  what: string;
  table: string;
  /** What names one row. */
  key: string;
  open: string;
  /** The owner removes its row by hand: that it is gone says nothing by itself. */
  removable?: true;
}
export const KEPT: readonly Kept[] = [
  { what: 'reminders', table: 'reminders', key: 'id', open: 'delivered IS NULL AND cancelled IS NULL' },
  { what: 'waiting cards', table: 'approvals', key: 'id', open: 'decision IS NULL' },
  {
    what: 'queue batches',
    table: 'queue_batches',
    key: "queue || '/' || batch",
    open: "EXISTS (SELECT 1 FROM queue_steps s WHERE s.queue = queue_batches.queue AND s.batch = queue_batches.batch AND s.state = 'open')",
  },
  { what: 'queue permissions', table: 'queue_standing', key: 'id', open: "state = 'approved'" },
  { what: 'paused queues', table: 'queue_controls', key: 'queue', open: '1', removable: true },
  { what: 'schedules', table: 'schedules', key: 'id', open: "state IN ('on','paused')" },
  { what: 'plans', table: 'orchestration_runs', key: 'id', open: "status IN ('planned','running','blocked')" },
  { what: 'paused sessions', table: 'session_pauses', key: 'session_id', open: "status IN ('waiting','weekly')" },
  { what: 'terminals', table: 'terminal_open', key: 'id', open: 'ended = 0', removable: true },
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
    return gone ? [`Open before and gone now: ${gone} ${kind.what}.`] : [];
  });
}
