// F-256-T18: an update is not undone because the queues wait for something it did not touch. The whole chain, from what
// the supervisor says of a queue to what the updater does, for every cause there is. Invented data and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QueueCause } from '../src/queue-idle.ts';
import type { Before } from '../src/updater-role.ts';
import { lookAfter } from '../src/updater-units.ts';
import { afterUpdate, pages } from './fixtures/nerv-pages.ts';

const BEFORE: Before = { steps: { alpha: 1 }, moving: 1, idle: 0 };
test('F-256-T18: only a queue that stands for no reason of its own says that an update broke something', async () => {
  // Each cause is named here: a new one does not compile until somebody has said which it is.
  const kinds: Record<QueueCause, 'broken' | 'normal' | 'own'> = {
    'update-uncertain': 'broken',
    'index': 'broken',
    'other': 'broken',
    'github-busy': 'normal',
    'github-unread': 'normal',
    'git-settings': 'normal',
    'window': 'normal',
    'load': 'normal',
    'disk': 'normal',
    'pr-limit': 'own',
    'repo-held': 'own',
    'at-work': 'own',
    'repair-day': 'own',
    'repair-off': 'own',
    'repair-held': 'own',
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
    'job-ending': 'own',
    'pr-failed': 'own',
    'pr-unopened': 'own',
    'other-base': 'own',
    'needs-save': 'own',
    'approval-limit': 'own',
    'limit': 'normal',
    'credit': 'normal',
    'usage-unread': 'normal',
    'run-stopped': 'own',
    'run-failed': 'broken',
    'start-failed': 'broken',
    'nerv-busy': 'broken',
    'no-work': 'own',
    'outside-agent': 'normal',
    'paused': 'normal',
    'above': 'normal',
    'run-over': 'own',
    'declined': 'own',
    'card-size': 'own',
    'not-set-up': 'own',
  };
  for (const cause of Object.keys(kinds) as QueueCause[]) {
    const get = pages([cause], 26);
    const said = await lookAfter(get, BEFORE);
    assert.deepEqual(said, kinds[cause] === 'broken' ? ['No queue starts anything any more.'] : [], cause);
    const { queues } = (await get('/api/queues/health')) as { queues: { state: string }[] };
    assert.equal(queues[0]!.state, kinds[cause] === 'normal' ? 'waiting' : 'idle', cause);
  }
});

for (const [cause, end] of [
  ['load', 'done'],
  ['disk', 'done'],
  ['github-unread', 'done'],
  ['other', 'undone'],
] as const)
  test(`F-256-T18: a queue that waits for "${cause}" after an update: the update is ${end}`, async () => {
    assert.deepEqual(await afterUpdate([cause]), end === 'done' ? [] : ['back a']);
  });

test('F-256-T34: a queue that stood still before the update says nothing of it; one that stands since does', async () => {
  const get = pages(['run-failed'], 26);
  assert.deepEqual(await lookAfter(get, { ...BEFORE, idle: 1 }), []);
  assert.deepEqual(await lookAfter(get, { ...BEFORE, idle: 0 }), ['No queue starts anything any more.']);
});
