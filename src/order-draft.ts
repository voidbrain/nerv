/**
 * F-164: the Workshop's order draft in NERV's SQLite. Operational state, never a source of truth (workshop-v2.md,
 * "Where state lives"): every reorder saves here at once, survives reloads and is shared between devices; "Commit
 * order" sends it as one reorder PR behind the Orange card, and the draft is dropped once that PR is open.
 */
import type { DatabaseSync } from 'node:sqlite';
import { WorkshopDraftStore } from './draft-store.ts';
import { parseReorderRequest } from './solution-order.ts';
import type { OrderDraft } from './workshop-order.ts';
import { parsePositionsRequest, type PositionsRequest } from './workshop-positions.ts';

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

/** Validated view over the shared WorkshopDraftStore (`kind: 'order'`). */
export class OrderDraftStore {
  private readonly drafts: WorkshopDraftStore;
  constructor(db: DatabaseSync) {
    this.drafts = new WorkshopDraftStore(db);
  }

  get(): OrderDraft | null {
    const stored = this.drafts.get<{ refs: string[]; base: string; moved: OrderDraft['moved'] }>('order');
    return stored ? { ...stored.payload, updated: stored.updated } : null;
  }

  save(input: unknown, now = new Date()): OrderDraft {
    const parsed = parseOrderDraft(input);
    const stored = this.drafts.save('order', parsed, now);
    return { ...stored.payload, updated: stored.updated };
  }

  drop(): void {
    this.drafts.drop('order');
  }
}

/** F-164-T26, F-184-T07: validated view over the shared WorkshopDraftStore (`kind: 'positions'`). */
export class PositionsDraftStore {
  private readonly drafts: WorkshopDraftStore;
  constructor(db: DatabaseSync) {
    this.drafts = new WorkshopDraftStore(db);
  }

  get(): { request: PositionsRequest; updated: string } | null {
    const stored = this.drafts.get<PositionsRequest>('positions');
    return stored ? { request: stored.payload, updated: stored.updated } : null;
  }

  save(input: unknown, now = new Date()): { request: PositionsRequest; updated: string } {
    const request = parsePositionsRequest(input);
    const stored = this.drafts.save('positions', request, now);
    return { request: stored.payload, updated: stored.updated };
  }

  drop(): void {
    this.drafts.drop('positions');
  }
}

/** F-164: the Workshop's view settings, shared between the Mac and the phone (server-side, not a source of truth). */
export interface WorkshopViews {
  showDone: boolean;
  expanded: boolean;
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
    // F-164-T39: a setting saved before (hideOthers) is not read back.
    const saved = row ? (JSON.parse(row.settings) as Partial<WorkshopViews>) : {};
    return { showDone: saved.showDone ?? false, expanded: saved.expanded ?? false };
  }

  /** Merges a change: only `showDone` and `expanded`, each a boolean. */
  save(input: unknown): WorkshopViews {
    const v = input as Record<string, unknown> | null;
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      !Object.keys(v).length ||
      Object.entries(v).some(([k, val]) => !['showDone', 'expanded'].includes(k) || typeof val !== 'boolean')
    )
      throw new Error('Workshop views take showDone and expanded, each true or false.');
    const next = { ...this.get(), ...(v as Partial<WorkshopViews>) };
    this.db
      .prepare(
        'INSERT INTO workshop_views(id, settings) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings',
      )
      .run(JSON.stringify(next));
    return next;
  }
}
