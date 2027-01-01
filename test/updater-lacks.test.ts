// F-256-T35: after an update that leaves every queue without its sign-in, its set-up or GitHub, the owner is told once.
// From what the supervisor says of the queues to the notice, on invented data and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inItalian } from '../src/notice-italian.ts';
import { Store } from '../src/store.ts';
import { Updater } from '../src/updater-role.ts';
import { lacking, lookAfter } from '../src/updater-units.ts';
import { pages, T, type InventedQueue } from './fixtures/nerv-pages.ts';

function world() {
  const store = new Store(':memory:');
  const notices: string[] = [];
  const backs: string[] = [];
  let version = 1;
  /** The next reads of the queues' health by the lack that do not answer. */
  let silent = 0;
  let minute = -5;
  let queues: InventedQueue[] = ['works', 'works'];
  const commit = () => String(version).repeat(40);
  const get = (path: string) => pages(queues[0]!, 26, ...queues.slice(1))(path);
  const updater = new Updater(store.db, {
    units: async () => [
      {
        id: 'nerv',
        name: 'NERV',
        target: 'NERV-11',
        running: async () => commit(),
        newest: async () => ({ commit: commit(), since: null }),
        hold: async () => null,
        back: async (to) => void backs.push(to),
      },
    ],
    now: async () => ({ steps: { alpha: 1 }, moving: 1, idle: 0 }),
    look: (before) => lookAfter(get, before),
    lacking: async () => {
      if (silent-- > 0) throw new Error('invented silence');
      return lacking(get);
    },
    policy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-11'] }),
    timeZone: () => 'UTC',
    notify: (message, level) => void notices.push(`${level}: ${message}`),
  });
  /** Half an hour of rounds with the queues like this. */
  const pass = async (...now: InventedQueue[]) => {
    queues = now;
    for (const end = minute + 30; minute < end; minute += 5) {
      store.watchPoll(new Date(T + minute * 60_000));
      await updater.tick(new Date(T + minute * 60_000));
    }
  };
  const update = async (...now: InventedQueue[]) => {
    version++;
    await pass(...now);
    assert.equal(updater.view(new Date(T + minute * 60_000))[0]!.last?.state, 'done', 'the version stays');
  };
  const silence = (reads: number) => void (silent = reads);
  return { notices, backs, pass, update, silence, close: () => store.close() };
}

for (const [cause, names, does] of [
  ['signed-out', /signed out/, /Sign in/],
  ['not-set-up', /not set up/, /config\.json/],
  ['github-unread', /cannot read GitHub/, /gh auth status/],
] as const) {
  test(`F-256-T35: every queue on "${cause}" after an update is one message, once while it lasts`, async () => {
    const w = world();
    try {
      await w.pass('works', 'works');
      await w.update([cause], [cause, 'card'], 'paused', ['no-work'], ['above']);
      assert.equal(w.notices.length, 1);
      assert.match(w.notices[0]!, /^important: /);
      assert.match(w.notices[0]!, names);
      assert.match(w.notices[0]!, does);
      const said = w.notices[0]!.slice('important: '.length);
      for (const sentence of said.split(/(?<=\.) /)) assert.notEqual(inItalian(sentence), sentence);
      // Another update while it lasts, and a restart that has another wait first, say nothing new.
      await w.pass(['load'], ['load']);
      await w.update([cause], [cause]);
      assert.equal(w.notices.length, 1);
      assert.deepEqual(w.backs, []);
    } finally {
      w.close();
    }
  });

  test(`F-256-T35: with one queue apart from "${cause}" nothing is said`, async () => {
    const w = world();
    try {
      await w.pass('works', 'works');
      await w.update([cause], ['card']);
      await w.update([cause], 'works');
      assert.deepEqual(w.notices, []);
    } finally {
      w.close();
    }
  });

  test(`F-256-T35: "${cause}" gone and back after a later update is said again`, async () => {
    const w = world();
    try {
      await w.pass('works', 'works');
      await w.update([cause], [cause]);
      await w.pass('works', [cause]);
      assert.equal(w.notices.length, 1);
      await w.update([cause], [cause]);
      assert.equal(w.notices.length, 2);
    } finally {
      w.close();
    }
  });
}

test('F-256-T35: another cause than the one said is said too; no queue at all says nothing', async () => {
  const w = world();
  try {
    await w.pass('works', 'works');
    await w.update('paused', ['above']);
    assert.deepEqual(w.notices, []);
    await w.update(['signed-out'], ['signed-out']);
    await w.update(['github-unread'], ['github-unread']);
    assert.equal(w.notices.length, 2);
  } finally {
    w.close();
  }
});

test('F-256-T35: queues that cannot be read once do not stop a good update, and the lack is still told', async () => {
  const w = world();
  try {
    await w.pass('works', 'works');
    w.silence(1);
    await w.update(['signed-out'], ['signed-out']);
    assert.equal(w.notices.length, 1);
    w.silence(1000);
    await w.update('works', 'works');
  } finally {
    w.close();
  }
});
