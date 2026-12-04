/**
 * F-164: the Workshop's order draft in NERV's SQLite. Operational state, never a source of truth (workshop-v2.md,
 * "Where state lives"): every reorder saves here at once, survives reloads and is shared between devices; "Commit
 * order" sends it as one reorder PR behind the Orange card, and the draft is dropped once that PR is open.
 */
import type { DatabaseSync } from 'node:sqlite';
import { parseReorderRequest } from './solution-order.ts';
import type { OrderDraft } from './workshop-order.ts';
import { parsePositionsRequest, type PositionsRequest } from './workshop-positions.ts';

export const ORDER_DRAFT_SCHEMA = `CREATE TABLE IF NOT EXISTS workshop_order_draft(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  refs TEXT NOT NULL,
  base TEXT NOT NULL,
  moved TEXT NOT NULL,
  updated TEXT NOT NULL)`;

/** A draft body checked: the reorder's refs and base, and the moves made to keep it valid (refs of the list). */
export function parseOrderDraft(value: unknown): { refs: string[]; base: string; moved: OrderDraft['moved'] } {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !['refs', 'base', 'moved'].includes(k))
  )
    throw new Error('An order draft takes refs, base and optional moved.');
  const { refs, base } = parseReorderRequest({ refs: v.refs, base: v.base });
  const inList = new Set(refs);
  const moved: OrderDraft['moved'] = [];
  if (v.moved !== undefined) {
    if (!Array.isArray(v.moved) || v.moved.length > refs.length) throw new Error('moved must be a list of moves.');
    for (const m of v.moved as unknown[]) {
      const move = m as Record<string, unknown> | null;
      if (!move || typeof move.ref !== 'string' || typeof move.because !== 'string')
        throw new Error('moved must be a list of moves.');
      if (!inList.has(move.ref) || !inList.has(move.because))
        throw new Error('moved must name references of the list.');
      moved.push({ ref: move.ref, because: move.because });
    }
  }
  return { refs, base, moved };
}

export class OrderDraftStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(ORDER_DRAFT_SCHEMA);
  }

  get(): OrderDraft | null {
    const row = this.db.prepare('SELECT refs, base, moved, updated FROM workshop_order_draft WHERE id = 1').get() as
      { refs: string; base: string; moved: string; updated: string } | undefined;
    return row
      ? { refs: JSON.parse(row.refs), base: row.base, moved: JSON.parse(row.moved), updated: row.updated }
      : null;
  }

  save(input: unknown, now = new Date()): OrderDraft {
    const { refs, base, moved } = parseOrderDraft(input);
    this.db
      .prepare(
        'INSERT INTO workshop_order_draft(id, refs, base, moved, updated) VALUES(1, ?, ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET refs = excluded.refs, base = excluded.base, moved = excluded.moved, updated = excluded.updated',
      )
      .run(JSON.stringify(refs), base, JSON.stringify(moved), now.toISOString());
    return this.get()!;
  }

  drop(): void {
    this.db.prepare('DELETE FROM workshop_order_draft WHERE id = 1').run();
  }
}

/** F-164-T26: the positions draft (Now pins, area positions, area order), like the order draft: one row, dropped after commit. */
export class PositionsDraftStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS workshop_positions_draft(id INTEGER PRIMARY KEY CHECK(id = 1), request TEXT NOT NULL, updated TEXT NOT NULL)',
    );
  }

  get(): { request: PositionsRequest; updated: string } | null {
    const row = this.db.prepare('SELECT request, updated FROM workshop_positions_draft WHERE id = 1').get() as
      { request: string; updated: string } | undefined;
    return row ? { request: JSON.parse(row.request) as PositionsRequest, updated: row.updated } : null;
  }

  save(input: unknown, now = new Date()): { request: PositionsRequest; updated: string } {
    const request = parsePositionsRequest(input);
    this.db
      .prepare(
        'INSERT INTO workshop_positions_draft(id, request, updated) VALUES(1, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET request = excluded.request, updated = excluded.updated',
      )
      .run(JSON.stringify(request), now.toISOString());
    return this.get()!;
  }

  drop(): void {
    this.db.prepare('DELETE FROM workshop_positions_draft WHERE id = 1').run();
  }
}

/** F-164: the Workshop's view settings, shared between the Mac and the phone (server-side, not a source of truth). */
export interface WorkshopViews {
  showDone: boolean;
  expanded: boolean;
  /** F-164-T36: with an area picked, hide the other areas' cards instead of dimming them. */
  hideOthers: boolean;
}

export class WorkshopViewStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS workshop_views(id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL)');
  }

  get(): WorkshopViews {
    const row = this.db.prepare('SELECT settings FROM workshop_views WHERE id = 1').get() as
      { settings: string } | undefined;
    return {
      showDone: false,
      expanded: false,
      hideOthers: false,
      ...(row ? (JSON.parse(row.settings) as Partial<WorkshopViews>) : {}),
    };
  }

  /** Merges a change: only `showDone`, `expanded` and `hideOthers`, each a boolean. */
  save(input: unknown): WorkshopViews {
    const v = input as Record<string, unknown> | null;
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      !Object.keys(v).length ||
      Object.entries(v).some(
        ([k, val]) => !['showDone', 'expanded', 'hideOthers'].includes(k) || typeof val !== 'boolean',
      )
    )
      throw new Error('Workshop views take showDone, expanded and hideOthers, each true or false.');
    const next = { ...this.get(), ...(v as Partial<WorkshopViews>) };
    this.db
      .prepare(
        'INSERT INTO workshop_views(id, settings) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings',
      )
      .run(JSON.stringify(next));
    return next;
  }
}
