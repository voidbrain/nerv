// F-256-T12: what wakes the keepers: the schedule store each hour, and a main that moved. A fake clock and invented projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeeperWatch, type KeeperReaders } from '../src/keeper-watch.ts';
import { Schedules } from '../src/schedules.ts';
import { Store } from '../src/store.ts';
import { looksAt } from '../src/keeper-duties.ts';
import type { ProjectReadings } from '../src/keeper.ts';

const at = (iso: string) => new Date(iso);
const START = at('2030-03-10T12:00:00Z');

function setup() {
  const store = new Store(':memory:');
  const looks: string[] = [];
  const mains = new Map([
    ['alpha', 'a1'],
    ['beta', 'b1'],
  ]);
  const wrong = new Set<string>();
  const readers: KeeperReaders = {
    projects: async () => ({ projects: [...mains.keys()], complete: true }),
    main: async (project) => mains.get(project) ?? null,
    look: async (project, { night }) => {
      looks.push(night ? `${project} night` : project);
      if (wrong.has(project)) throw new Error('invented failure');
      return Object.fromEntries(looksAt(project).map((d) => [d.id, { found: [] }])) as ProjectReadings;
    },
  };
  const keeper = new KeeperWatch(store.db, readers, () => 'UTC');
  /** One round: the store's poll starts what is due, the keeper does it. */
  const round = async (iso: string) => {
    store.watchPoll(at(iso));
    await keeper.tick(at(iso));
    return looks.splice(0);
  };
  return { store, keeper, mains, wrong, round };
}
const watchRuns = (store: Store) => (store.db.prepare('SELECT count(*) AS n FROM watch_runs').get() as { n: number }).n;

test('F-256-T12: every project is looked at once an hour, by plain code: no model run is made', async () => {
  const { store, round } = setup();
  try {
    await round(START.toISOString());
    assert.deepEqual(await round('2030-03-10T12:30:00Z'), ['alpha', 'beta']);
    assert.deepEqual(await round('2030-03-10T12:35:00Z'), []);
    assert.deepEqual(await round('2030-03-10T13:30:00Z'), ['alpha', 'beta']);
    assert.equal(watchRuns(store), 0);
    const runs = new Schedules(store.db).runs();
    assert.deepEqual(
      runs.map((r) => r.state),
      ['done', 'done'],
    );
  } finally {
    store.close();
  }
});

test('F-256-T12: a merge wakes the keeper of its project only', async () => {
  const { store, mains, round } = setup();
  try {
    await round(START.toISOString());
    assert.deepEqual(await round('2030-03-10T12:05:00Z'), []);
    mains.set('beta', 'b2');
    assert.deepEqual(await round('2030-03-10T12:10:00Z'), ['beta']);
    assert.deepEqual(await round('2030-03-10T12:15:00Z'), []);
  } finally {
    store.close();
  }
});

test('F-256-T12: the owner’s pause stops the looks, and Resume starts them again', async () => {
  const { store, mains, round } = setup();
  try {
    await round(START.toISOString());
    const schedules = new Schedules(store.db);
    const [own] = schedules.list();
    schedules.pause(own!.id);
    mains.set('beta', 'b2');
    assert.deepEqual(await round('2030-03-10T12:30:00Z'), []);
    schedules.resume(own!.id, at('2030-03-10T12:40:00Z'));
    assert.deepEqual(await round('2030-03-10T13:30:00Z'), ['alpha', 'beta']);
    assert.equal(schedules.list().length, 1, 'it is made once');
  } finally {
    store.close();
  }
});

test('F-256-T12: a project whose look fails is unread, and the others are still looked at', async () => {
  const { store, keeper, wrong, round } = setup();
  try {
    await round(START.toISOString());
    wrong.add('alpha');
    assert.deepEqual(await round('2030-03-10T12:30:00Z'), ['alpha', 'beta']);
    const [alpha, beta] = keeper.view(at('2030-03-10T12:31:00Z'));
    assert.equal(alpha?.state, 'unread');
    assert.match(alpha!.unread[0]!.why, /invented failure/);
    assert.equal(beta?.state, 'green');
  } finally {
    store.close();
  }
});

test('F-256-T12: a look NERV was stopped in is done again at the next start', async () => {
  const { store, round } = setup();
  try {
    await round(START.toISOString());
    store.watchPoll(at('2030-03-10T12:30:00Z'));
    assert.equal(new Schedules(store.db).runs()[0]?.state, 'pending');
    assert.deepEqual(await round('2030-03-10T12:50:00Z'), ['alpha', 'beta']);
    assert.equal(new Schedules(store.db).runs()[0]?.state, 'done');
  } finally {
    store.close();
  }
});

test('F-256-T12: the heavy count is asked for once a night, and only of NERV', async () => {
  const { store, mains, round } = setup();
  try {
    mains.set('nerv', 'n1');
    await round('2030-03-10T23:10:00Z');
    assert.deepEqual(await round('2030-03-11T00:30:00Z'), ['alpha', 'beta', 'nerv']);
    assert.deepEqual(await round('2030-03-11T02:30:00Z'), ['alpha', 'beta', 'nerv night']);
    assert.deepEqual(await round('2030-03-11T03:30:00Z'), ['alpha', 'beta', 'nerv']);
    assert.deepEqual(await round('2030-03-12T02:30:00Z'), ['alpha', 'beta', 'nerv night']);
  } finally {
    store.close();
  }
});
