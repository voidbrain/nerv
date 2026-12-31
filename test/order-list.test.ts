// F-256-T84: the order is one list, owned by NERV. The two lists it was kept in go in, one list comes out, and no
// place is lost. Invented lists only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oneOrderList } from '../src/order-list.ts';

const POSITIONS = {
  now: ['beta:F-002-T01', 'alpha:F-001-T02', 'alpha:B-007'],
  areas: {
    'beta:core': ['beta:F-002-T03', 'beta:F-002-T01'],
    'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'],
    'alpha:docs': [],
  },
  queues: [['alpha:F-001-T03', 'beta:F-002-T03'], ['beta:F-009']],
  parked: ['alpha:F-004'],
};
const OLDER = {
  items: [
    { ref: 'beta:F-009', note: 'after the summer' },
    { ref: 'alpha:F-001-T03', note: 'needs a second look' },
    { ref: 'alpha:B-007' },
    { ref: 'alpha:F-004' },
    { ref: 'alpha:F-001' },
  ],
};

test('two old lists in, one list out, each place kept', () => {
  const list = oneOrderList(POSITIONS, OLDER);
  // The list in use keeps every place: pins, areas (an empty one too), queues and parked, each in its order.
  assert.deepEqual(list.now, POSITIONS.now);
  assert.deepEqual(list.areas, POSITIONS.areas);
  assert.deepEqual(Object.keys(list.areas), Object.keys(POSITIONS.areas));
  assert.deepEqual(list.queues, POSITIONS.queues);
  assert.deepEqual(list.parked, POSITIONS.parked);
  // What only the older list places follows in its order. A pin or a queue is no place to return to, so those stay.
  assert.deepEqual(list.rest, ['beta:F-009', 'alpha:B-007', 'alpha:F-001']);
  // A note is kept also where the list in use gives the place.
  assert.deepEqual(list.notes, { 'beta:F-009': 'after the summer', 'alpha:F-001-T03': 'needs a second look' });
});

test('nothing says two things: a step has its place in an area, in Parked or in the rest, never in two', () => {
  const list = oneOrderList(POSITIONS, OLDER);
  const places = [...Object.values(list.areas).flat(), ...list.parked, ...list.rest];
  assert.equal(new Set(places).size, places.length);
  const all = new Set([...places, ...list.now, ...list.queues.flat()]);
  for (const ref of [...POSITIONS.now, ...POSITIONS.queues.flat(), ...OLDER.items.map((i) => i.ref)])
    assert.ok(all.has(ref), `${ref} is lost`);
});

test('a list from before the queues has none, and an empty older list adds nothing', () => {
  const list = oneOrderList({ now: [], areas: { 'alpha:core': ['alpha:F-001'] } }, { items: [] });
  assert.deepEqual(list, {
    now: [],
    areas: { 'alpha:core': ['alpha:F-001'] },
    queues: [],
    parked: [],
    rest: [],
    notes: {},
  });
});

test('what cannot be read whole is refused, never dropped', () => {
  const refused = (positions: unknown, older: unknown, why: RegExp) =>
    assert.throws(() => oneOrderList(positions, older), why);
  refused({ ...POSITIONS, later: [] }, OLDER, /Positions take/);
  refused({ now: ['not a step'], areas: {} }, OLDER, /now must be a list/);
  refused(POSITIONS, null, /items/);
  refused(POSITIONS, { items: [], more: 1 }, /items/);
  refused(POSITIONS, { items: [{ ref: 'alpha:F-001', place: 3 }] }, /ref and note/);
  refused(POSITIONS, { items: [{ ref: 'alpha:F-001', note: 3 }] }, /ref and note/);
  refused(POSITIONS, { items: [{ ref: 'not a step' }] }, /older order must be a list/);
  refused(POSITIONS, { items: [{ ref: 'alpha:F-001' }, { ref: 'alpha:F-001' }] }, /twice/);
});

test('nerv order: the import keeps the list in NERV, and the next command prints it whole', () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-order-list-'));
  try {
    const nerv = (...args: string[]) =>
      spawnSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'order', ...args], {
        env: { PATH: process.env.PATH, HOME: root, NERV_HOME: join(root, 'data') },
        encoding: 'utf8',
      });
    const positions = join(root, 'positions.json');
    const older = join(root, 'order.json');
    writeFileSync(positions, JSON.stringify(POSITIONS));
    writeFileSync(older, JSON.stringify(OLDER));

    const none = nerv();
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /no order list yet/);
    assert.match(nerv('import', '--positions', positions).stderr, /Usage: order/);

    const brought = nerv('import', '--positions', positions, '--older', older);
    assert.equal(brought.status, 0, brought.stderr);
    const shown = nerv();
    assert.equal(shown.status, 0, shown.stderr);
    assert.deepEqual(JSON.parse(shown.stdout), oneOrderList(POSITIONS, OLDER));

    // A refused import leaves the list as it was.
    writeFileSync(older, JSON.stringify({ items: [{ ref: 'not a step' }] }));
    assert.notEqual(nerv('import', '--positions', positions, '--older', older).status, 0);
    assert.equal(nerv().stdout, shown.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
