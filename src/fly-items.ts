/**
 * F-256-T52: an order in words becomes an item in NERV's SQLite, with no backlog record and no pull request. It is
 * operational state: the queues, jobs and limits that run it are the existing ones (F-256-T64 runs it, F-256-T65
 * shows it); this file only keeps the order.
 */
import type { DatabaseSync } from 'node:sqlite';

export const FLY_SOURCES = ['chat', 'terminal', 'agent'] as const;

export type FlySource = (typeof FLY_SOURCES)[number];

export const FLY_ITEMS_SCHEMA = `CREATE TABLE IF NOT EXISTS fly_items(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  source TEXT NOT NULL,
  projects TEXT NOT NULL,
  token_limit INTEGER NOT NULL,
  state TEXT NOT NULL,
  created TEXT NOT NULL)`;

export interface FlyOrder {
  text: string;
  askedBy: string;
  source: FlySource;
  projects: readonly string[];
  tokenLimit: number;
}

export interface FlyItem extends FlyOrder {
  id: number;
  state: 'queued';
  created: string;
}

interface FlyRow {
  id: number;
  text: string;
  asked_by: string;
  source: FlySource;
  projects: string;
  token_limit: number;
  state: 'queued';
  created: string;
}

function toItem(r: FlyRow): FlyItem {
  return {
    id: r.id,
    text: r.text,
    askedBy: r.asked_by,
    source: r.source,
    projects: JSON.parse(r.projects) as string[],
    tokenLimit: r.token_limit,
    state: r.state,
    created: r.created,
  };
}

function assertOrder(o: FlyOrder): void {
  if (typeof o.text !== 'string' || !o.text.trim()) throw new Error('An order needs its text.');
  if (typeof o.askedBy !== 'string' || !o.askedBy.trim()) throw new Error('An order names who asked.');
  if (!(FLY_SOURCES as readonly string[]).includes(o.source))
    throw new Error(`Unknown source "${o.source}". Expected one of: ${FLY_SOURCES.join(', ')}.`);
  if (!Number.isInteger(o.tokenLimit) || o.tokenLimit < 1)
    throw new Error('An order needs a limit of tokens (a whole number).');
  if (!Array.isArray(o.projects) || o.projects.some((p) => typeof p !== 'string' || !p.trim()))
    throw new Error('Each project of an order is a name.');
}

export class FlyItemStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(FLY_ITEMS_SCHEMA);
  }

  add(order: FlyOrder, now = new Date()): FlyItem {
    assertOrder(order);
    const created = now.toISOString();
    const r = this.db
      .prepare(
        'INSERT INTO fly_items(text, asked_by, source, projects, token_limit, state, created) VALUES(?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        order.text.trim(),
        order.askedBy.trim(),
        order.source,
        JSON.stringify(order.projects),
        order.tokenLimit,
        'queued',
        created,
      );
    return {
      id: Number(r.lastInsertRowid),
      text: order.text.trim(),
      askedBy: order.askedBy.trim(),
      source: order.source,
      projects: [...order.projects],
      tokenLimit: order.tokenLimit,
      state: 'queued',
      created,
    };
  }

  list(): FlyItem[] {
    return (this.db.prepare('SELECT * FROM fly_items ORDER BY id').all() as unknown as FlyRow[]).map(toItem);
  }
}
