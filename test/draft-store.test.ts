// F-184-T07: one draft table (workshop_drafts) for every owner change kind, plus legacy migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { WORKSHOP_DRAFT_KINDS, WorkshopDraftStore, assertDraftKind } from '../src/draft-store.ts';
import { OrderDraftStore, PositionsDraftStore } from '../src/order-draft.ts';

test('F-184-T07: WorkshopDraftStore saves, reads, lists and drops every owner change kind in one table', () => {
  const db = new DatabaseSync(':memory:');
  const store = new WorkshopDraftStore(db);
  const now = new Date('2026-12-07T19:00:00Z');

  for (const kind of WORKSHOP_DRAFT_KINDS) {
    store.save(kind, { kind, items: ['alpha:F-001-T01'] }, now);
    const read = store.get<{ kind: string; items: string[] }>(kind);
    assert.deepEqual(read, {
      kind,
      payload: { kind, items: ['alpha:F-001-T01'] },
      updated: '2026-12-07T19:00:00.000Z',
    });
  }

  assert.equal(store.list().length, WORKSHOP_DRAFT_KINDS.length);
  store.drop('timeline-moves');
  assert.equal(store.get('timeline-moves'), null);
  assert.equal(store.list().length, WORKSHOP_DRAFT_KINDS.length - 1);

  assert.throws(() => assertDraftKind('bogus-kind'), /Unknown draft kind/);
  db.close();
});

test('F-184-T07: OrderDraftStore and PositionsDraftStore both store into the single workshop_drafts table', () => {
  const db = new DatabaseSync(':memory:');
  const orders = new OrderDraftStore(db);
  const positions = new PositionsDraftStore(db);
  const shared = new WorkshopDraftStore(db);

  orders.save({ refs: ['alpha:F-001', 'beta:F-002'], base: 'a'.repeat(64) });
  positions.save({
    positions: { now: ['alpha:F-001-T01'], areas: {} },
    positionsBase: 'a'.repeat(64),
    areaOrder: ['alpha:core'],
    areasBase: 'b'.repeat(64),
  });

  assert.deepEqual(
    shared.list().map((d) => d.kind),
    ['order', 'positions'],
  );
  assert.deepEqual(orders.get()?.refs, ['alpha:F-001', 'beta:F-002']);
  assert.deepEqual(positions.get()?.request.positions?.now, ['alpha:F-001-T01']);

  orders.drop();
  assert.equal(shared.get('order'), null);
  assert.notEqual(shared.get('positions'), null);
  db.close();
});

test('F-184-T07: WorkshopDraftStore migrates existing rows from legacy order and positions draft tables', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    `CREATE TABLE workshop_order_draft(id INTEGER PRIMARY KEY CHECK(id = 1), refs TEXT NOT NULL, base TEXT NOT NULL, moved TEXT NOT NULL, updated TEXT NOT NULL)`,
  );
  db.exec(
    `CREATE TABLE workshop_positions_draft(id INTEGER PRIMARY KEY CHECK(id = 1), request TEXT NOT NULL, updated TEXT NOT NULL)`,
  );
  db.prepare('INSERT INTO workshop_order_draft(id, refs, base, moved, updated) VALUES(1, ?, ?, ?, ?)').run(
    JSON.stringify(['alpha:F-001']),
    '0123456789abcdef',
    '[]',
    '2026-12-07T18:00:00.000Z',
  );
  db.prepare('INSERT INTO workshop_positions_draft(id, request, updated) VALUES(1, ?, ?)').run(
    JSON.stringify({
      positions: { now: ['alpha:F-001-T01'], areas: {} },
      positionsBase: '0123456789abcdef',
      areaOrder: ['alpha:core'],
      areasBase: 'fedcba9876543210',
    }),
    '2026-12-07T18:05:00.000Z',
  );

  const shared = new WorkshopDraftStore(db);
  assert.deepEqual(shared.get<{ refs: string[] }>('order')?.payload.refs, ['alpha:F-001']);
  assert.deepEqual(shared.get<{ positions: { now: string[] } }>('positions')?.payload.positions.now, [
    'alpha:F-001-T01',
  ]);
  // A draft the owner then commits or drops stays gone after a restart: the legacy rows are moved once, not copied
  // back each time the store is built.
  shared.drop('order');
  shared.drop('positions');
  const restarted = new WorkshopDraftStore(db);
  assert.equal(restarted.get('order'), null, 'a dropped order draft does not come back');
  assert.equal(restarted.get('positions'), null, 'a dropped positions draft does not come back');
  db.close();
});
