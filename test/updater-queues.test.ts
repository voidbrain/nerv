// F-256-T18: an update is not undone because the queues wait for something it did not touch. The whole chain, from what
// the supervisor says of a queue to what the updater does, for every cause there is. Invented data and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queueHealth, trackIdle, type QueueCause, type QueueIdleStatus } from '../src/queue-idle.ts';
import { Store } from '../src/store.ts';
import { Updater, type Before, type Unit } from '../src/updater-role.ts';
import { lookAfter } from '../src/updater-units.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const T = Date.parse('2030-03-10T01:45:00Z');
const BEFORE: Before = { steps: { alpha: 1 }, moving: 1, idle: 0 };
const status = (cause: QueueCause): QueueIdleStatus => ({
  queue: 1,
  control: null,
  batch: 5,
  job: null,
  wait: 'invented',
  causes: [cause],
});

/** NERV's own pages while its one queue has waited for `cause` for some minutes. */
function pages(cause: QueueCause, minutes: number) {
  let since = new Map<number, string>();
  for (let m = 0; m <= minutes; m++) since = trackIdle(since, [status(cause)], 3, new Date(T + m * 60_000));
  const queues = queueHealth([status(cause)], since, new Date(T + minutes * 60_000), 'en');
  return async (path: string) => {
    if (path === '/') return '';
    if (path === '/api/live-index/health') return { state: 'ready', projects: [{ repo: 'alpha' }] };
    if (path === '/api/live-index/graph') return { state: 'ready', graph: { nodes: [{ id: 'alpha:F-001' }] } };
    return path === '/api/queues/health' ? { queues } : { state: 'ready' };
  };
}

test('F-256-T18: only a queue that stands for no reason of its own says that an update broke something', async () => {
  // Each cause is named here: a new one does not compile until somebody has said which it is.
  const kinds: Record<QueueCause, 'broken' | 'normal' | 'own'> = {
    'update-uncertain': 'broken',
    'index': 'broken',
    'other': 'broken',
    'github-busy': 'normal',
    'git-settings': 'normal',
    'window': 'normal',
    'load': 'normal',
    'disk': 'normal',
    'pr-limit': 'own',
    'repo-held': 'own',
    'at-work': 'own',
    'repair-day': 'own',
    'jobs-all': 'own',
    'same-record': 'own',
    'same-area': 'own',
    'file-overlap': 'own',
    'prerequisite': 'own',
    'verification': 'own',
    'pr-check': 'own',
    'in-pr': 'own',
    'claimed': 'own',
    'not-ready': 'own',
    'owner': 'own',
    'release': 'own',
    'card': 'own',
    'needs-save': 'own',
    'approval-limit': 'own',
  };
  for (const cause of Object.keys(kinds) as QueueCause[]) {
    const get = pages(cause, 26);
    const said = await lookAfter(get, BEFORE);
    assert.deepEqual(said, kinds[cause] === 'broken' ? ['No queue starts anything any more.'] : [], cause);
    const { queues } = (await get('/api/queues/health')) as { queues: { state: string }[] };
    assert.equal(queues[0]!.state, kinds[cause] === 'normal' ? 'waiting' : 'idle', cause);
  }
});

for (const [cause, end] of [
  ['load', 'done'],
  ['disk', 'done'],
  ['other', 'undone'],
] as const)
  test(`F-256-T18: a queue that waits for "${cause}" after an update: the update is ${end}`, async () => {
    const store = new Store(':memory:');
    try {
      let runs = A;
      let minute = -5;
      const asked: string[] = [];
      const unit: Unit = {
        id: 'nerv',
        name: 'NERV',
        target: 'NERV-11',
        running: async () => runs,
        newest: async (running) => ({ commit: B, since: running === B ? null : '2030-03-07T00:00:00Z' }),
        hold: async () => null,
        async back(to) {
          asked.push(`back ${to[0]}`);
          runs = to;
        },
      };
      const updater = new Updater(store.db, {
        units: async () => [unit],
        now: async () => BEFORE,
        look: (before) => lookAfter(pages(cause, minute), before),
        policy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-11'] }),
        timeZone: () => 'UTC',
        notify: () => undefined,
      });
      const round = async () => {
        store.watchPoll(new Date(T + minute * 60_000));
        await updater.tick(new Date(T + minute * 60_000));
      };
      await round();
      minute = 0;
      await round();
      runs = B; // its own schedule brought the new one
      for (minute = 5; minute <= 60; minute += 5) await round();
      assert.deepEqual(asked, end === 'done' ? [] : ['back a']);
      assert.equal(runs, end === 'done' ? B : A);
    } finally {
      store.close();
    }
  });
