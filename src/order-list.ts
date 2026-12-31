/**
 * F-256-T84: the order of the steps as one list, kept in NERV's SQLite. It was two files in the coordinator: the
 * positions in use (pins, areas, queues, parked) and the older order of records. `nerv order import` brings both in,
 * `nerv order` prints the list for whoever reads it. Until the coordinator reads it from here, its positions file stays
 * the one the Workshop saves to, and an import brings the list up to date.
 */
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { positionsOf, refList, type Positions } from './workshop-positions.ts';

export interface OrderList extends Required<Positions> {
  /** What only the older order places, in its order: after every area. */
  rest: string[];
  /** The older order's notes, by reference. */
  notes: Record<string, string>;
}

function olderOrderOf(value: unknown): Pick<OrderList, 'rest' | 'notes'> {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.items) || Object.keys(v).length !== 1)
    throw new Error('The older order takes items, a list.');
  const notes: Record<string, string> = {};
  const refs = v.items.map((entry: unknown) => {
    const item = entry as Record<string, unknown> | null;
    if (
      !item ||
      typeof item !== 'object' ||
      Object.keys(item).some((k) => k !== 'ref' && k !== 'note') ||
      (item.note !== undefined && typeof item.note !== 'string')
    )
      throw new Error('An item of the older order takes ref and note.');
    if (item.note) notes[String(item.ref)] = item.note as string;
    return item.ref;
  });
  return { rest: refList(refs, 'the older order'), notes };
}

/**
 * The two old lists as one. Where both place a step, the positions win: they are the list in use. A pin or a queue is
 * left again, so a step placed nowhere else also keeps its place from the older order.
 */
export function oneOrderList(positions: unknown, older: unknown): OrderList {
  const { now, areas, queues = [], parked = [] } = positionsOf(positions);
  const { rest, notes } = olderOrderOf(older);
  const placed = new Set([...Object.values(areas).flat(), ...parked]);
  return { now, areas, queues, parked, rest: rest.filter((ref) => !placed.has(ref)), notes };
}

/** `nerv order` and `nerv order import`: what to print. */
export function orderCommand(args: readonly string[], db: DatabaseSync): string {
  db.exec('CREATE TABLE IF NOT EXISTS order_list(id INTEGER PRIMARY KEY CHECK(id = 1), list TEXT NOT NULL)');
  if (!args.length) {
    const row = db.prepare('SELECT list FROM order_list WHERE id = 1').get() as { list: string } | undefined;
    if (!row) throw new Error('NERV has no order list yet: bring it in with nerv order import.');
    return JSON.stringify(JSON.parse(row.list), null, 2);
  }
  const [action, positionsFlag, positionsFile, olderFlag, olderFile, ...more] = args;
  if (action !== 'import' || positionsFlag !== '--positions' || olderFlag !== '--older' || !olderFile || more.length)
    throw new Error('Usage: order [import --positions FILE --older FILE]');
  const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
  const list = oneOrderList(read(positionsFile!), read(olderFile));
  db.prepare('INSERT INTO order_list(id, list) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET list = excluded.list').run(
    JSON.stringify(list),
  );
  const inAreas = Object.values(list.areas).flat().length;
  return `The order is in NERV: ${list.now.length} pinned, ${inAreas} in areas, ${list.queues.length} queues, ${list.parked.length} parked, ${list.rest.length} from the older order only.`;
}
