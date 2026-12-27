import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
// @ts-expect-error a plain ES module fixture without types
import { pinClock } from './fixtures/clock.mjs';
import { removeDir, scope } from './fixtures/teardown.ts';
// B-579: this file and the processes its bases start run at 21:11 UTC, after the hour the daily digest is due (08:00).
const clock = pinClock(Date.parse('2026-12-07T21:11:00Z'));
const fork = childProcess.fork;
childProcess.fork = ((entry: string | URL, args: readonly string[], options: childProcess.ForkOptions) =>
  fork(entry, args, {
    ...options,
    execArgv: [...(options.execArgv ?? []), '--import', `data:text/javascript,${encodeURIComponent(clock)}`],
  })) as typeof fork;
syncBuiltinESMExports();
const brain = new URL('./fixtures/idle-brain.ts', import.meta.url);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => Promise<boolean>) {
  const end = Date.now() + 30000;
  while (!(await check())) {
    if (Date.now() > end) throw Error('Outbox condition timed out');
    await wait(20);
  }
}
test('F-014: upgrade preserves completed receipts and quarantines every old pending request until explicit reconciliation', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-worker-upgrade-')),
    path = join(home, 'db');
  let store = new Store(path);
  try {
    const sortie = store.ledger.openSortie('owner', 'Neutral old queue', 'trusted'),
      first = store.queueRemote(sortie, 'NERV-02', 'reminders.list', {}),
      second = store.queueRemote(sortie, 'NERV-02', 'reminders.list', {}),
      sequence = store.outbox()[0]!.sequence;
    store.db.exec(
      'CREATE TABLE kaji_runs(id TEXT PRIMARY KEY,from_base TEXT NOT NULL,result TEXT NOT NULL,created TEXT NOT NULL)',
    );
    const completed = '00000000-0000-4000-8000-000000000333';
    store.db
      .prepare('INSERT INTO kaji_runs VALUES(?,?,?,?)')
      .run(completed, 'NERV-01', JSON.stringify({ outcome: 'grant', result: [] }), new Date().toISOString());
    store.close();
    store = new Store(path);
    assert.deepEqual(store.outbox(), []);
    assert.equal(store.heldWorkerOutbox().length, 2);
    assert.equal(
      store.workerJobs.claim('NERV-01', { id: completed, request: '', tool: 'reminders.list', args: {} }).state,
      'completed',
    );
    assert.throws(() => store.reconcileWorkerOutbox(first.id, 'retry', 'Verified not executed', false), /confirmation/);
    assert.deepEqual(store.outbox(), []);
    store.reconcileWorkerOutbox(first.id, 'retry', 'Destination trace verified not executed', true);
    assert.equal(store.outbox()[0]!.id, first.id);
    assert.equal(store.outbox()[0]!.sequence, sequence);
    assert.ok(store.outbox()[0]!.deadline > Date.now());
    assert.equal(store.outbox()[0]!.attempted, false);
    store.reconcileWorkerOutbox(second.id, 'abandon', 'Prior effects remain unknown; no replay requested');
    assert.equal(store.heldWorkerOutbox().length, 0);
    const row = store.db.prepare('SELECT result FROM kaji_outbox WHERE id=?').get(second.id) as { result: string };
    assert.equal(JSON.parse(row.result).outcome, 'uncertain');
    assert.equal(
      (store.db.prepare('SELECT count(*) AS n FROM worker_outbox_reconciliations').get() as { n: number }).n,
      2,
    );
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
for (const attempted of [false, true])
  test(
    `F-014: expired ${attempted ? 'attempted' : 'unsent'} work is never dispatched again and its uncertainty stays honest`,
    { timeout: 60000 },
    async () => {
      const own = scope('worker-outbox'),
        home = own.add(mkdtempSync(join(tmpdir(), 'nerv-worker-expired-')), removeDir),
        path = join(home, 'nerv.sqlite');
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ models: { local: { model: 'unused-fixture', baseUrl: 'http://127.0.0.1:9/v1' } } }),
      );
      const store = new Store(path);
      let id: string;
      try {
        const sortie = store.ledger.openSortie('owner', 'Neutral expired queue', 'trusted');
        id = store.queueRemote(sortie, 'NERV-02', 'reminders.list', {}).id;
        if (attempted) store.attemptWorkerOutbox(id);
        store.db.prepare('UPDATE kaji_outbox SET created=? WHERE id=?').run('2000-01-01T00:00:00.000Z', id);
      } finally {
        store.close();
      }
      const runtime = own.add(new Runtime(path, brain, home), (r) => r.close());
      let sent = 0;
      try {
        await runtime.ready();
        runtime.startOutbox(async () => {
          sent++;
          return { reached: false };
        }, 30);
        await until(async () => !((await runtime.nervous.call('kaji.outbox')) as unknown[]).length);
        assert.equal(sent, 0);
        const read = new Store(path);
        try {
          const result = JSON.parse(
            (read.db.prepare('SELECT result FROM kaji_outbox WHERE id=?').get(id!) as { result: string }).result,
          );
          assert.equal(result.outcome, attempted ? 'uncertain' : 'reject');
          if (attempted) assert.doesNotMatch(JSON.stringify(result), /nothing was sent|nothing ran/);
        } finally {
          read.close();
        }
      } finally {
        await own.close();
      }
    },
  );
test('F-014: remote waiting progress is reported once and remains pending until the actual owner decision', () => {
  const store = new Store(':memory:');
  try {
    const sortie = store.ledger.openSortie('owner', 'Neutral remote approval', 'trusted'),
      q = store.queueRemote(sortie, 'NERV-02', 'memory.remember', { text: 'Neutral fact' }),
      result = { outcome: 'approval', approvalId: 'neutral-card' },
      said = { base: 'Harbor', text: 'Waiting for destination approval.' };
    assert.equal(store.outboxProgress(q.id, result, said), true);
    assert.equal(store.outboxProgress(q.id, result, said), false);
    assert.equal(store.outbox().length, 1);
    assert.equal(store.events(sortie).filter((e) => e.kind === 'kaji.result').length, 1);
    assert.equal(
      store.outboxDone(
        q.id,
        { outcome: 'grant', result: { text: 'Neutral fact' } },
        { base: 'Harbor', text: 'Completed after approval.' },
      ),
      true,
    );
    assert.equal(store.outbox().length, 0);
    assert.equal(store.events(sortie).filter((e) => e.kind === 'kaji.result').length, 2);
  } finally {
    store.close();
  }
});
test('F-014: standing down a source sortie cancels its unsent outbox intents before dispatch', () => {
  const store = new Store(':memory:');
  try {
    const sortie = store.ledger.openSortie('owner', 'Neutral queued request', 'trusted'),
      q = store.queueRemote(sortie, 'NERV-02', 'reminders.list', {});
    assert.equal(store.spear(sortie, 'Owner stood down').remotePending, 1);
    assert.deepEqual(store.outbox(), []);
    assert.equal(store.cancelledWorkerOutbox()[0]!.id, q.id);
    assert.throws(() => store.attemptWorkerOutbox(q.id), /cancelled/);
    assert.equal(store.cancelledWorkerOutbox()[0]!.attempted, false);
  } finally {
    store.close();
  }
});
test('F-130-T37: stopping an ended sortie still withdraws its card and cancels its requests elsewhere, once', () => {
  const store = new Store(':memory:');
  try {
    const stops = (id: string) => store.events(id).filter((e) => e.kind === 'spear').length;
    const card = store.ledger.openSortie('misato', 'Neutral card', 'trusted');
    store.runAction(card, { tool: 'memory.remember', args: { text: 'Neutral fact' }, stage: 'prototype' });
    store.ledger.close(card, 'failed');
    assert.equal(store.approvals().length, 1);
    const first = store.spear(card, 'Owner stop');
    assert.deepEqual([first.ended, first.stoodDown, store.approvals().length, stops(card)], ['failed', 1, 0, 1]);
    const again = store.spear(card, 'Owner stop');
    assert.deepEqual([again.ended, again.stoodDown, stops(card)], ['failed', 0, 1]);

    const far = store.ledger.openSortie('owner', 'Neutral far', 'trusted');
    store.queueRemote(far, 'NERV-02', 'reminders.list', {});
    store.ledger.close(far, 'done');
    const cancelled = store.spear(far, 'Owner stop');
    assert.deepEqual([cancelled.ended, cancelled.remotePending, stops(far)], ['done', 1, 0]);
    assert.equal(store.cancelledWorkerOutbox().length, 1);
  } finally {
    store.close();
  }
});
test('F-014: legacy approval migration rejects still-pending cards, preserves observed completion and retains genuinely uncertain locks', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-worker-legacy-card-')),
    path = join(home, 'db');
  let store = new Store(path);
  try {
    store.db.exec(
      'CREATE TABLE kaji_runs(id TEXT PRIMARY KEY,from_base TEXT NOT NULL,result TEXT NOT NULL,created TEXT NOT NULL)',
    );
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const sortie = store.ledger.openSortie('owner', 'Neutral old card ' + i, 'trusted'),
        result = store.runAction(sortie, {
          tool: 'memory.remember',
          args: { text: 'Neutral old fact ' + i },
          stage: 'production',
        }),
        id = `00000000-0000-4000-8000-${String(300 + i).padStart(12, '0')}`;
      ids.push(id);
      if (i === 1) store.decide(result.approvalId!, 'approve', 'cli');
      if (i >= 2) {
        const grant = store.ledger.decide(result.approvalId!, 'approve', 'cli');
        if (i === 2) store.ledger.authorize(grant.grantId!, 'memory.remember', { text: 'Neutral old fact ' + i });
      }
      store.db
        .prepare('INSERT INTO kaji_runs VALUES(?,?,?,?)')
        .run(id, 'NERV-01', JSON.stringify(result), new Date().toISOString());
    }
    store.close();
    store = new Store(path);
    assert.equal(store.approvals().length, 0);
    assert.equal((store.workerJobs.receipt(ids[0]!)!.result as { outcome: string }).outcome, 'reject');
    assert.equal((store.workerJobs.receipt(ids[1]!)!.result as { outcome: string }).outcome, 'grant');
    assert.equal(store.memory.list().length, 1);
    assert.equal(store.workerJobs.receipt(ids[2]!)!.state, 'running');
    assert.equal(store.workerJobs.pending().length, 1);
    assert.equal((store.workerJobs.receipt(ids[3]!)!.result as { outcome: string }).outcome, 'reject');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  'F-026: proactive remote progress/results persist atomically, respect quiet hours and never use direct resumed callbacks',
  { timeout: 60000 },
  async () => {
    const own = scope('worker-outbox'),
      home = own.add(mkdtempSync(join(tmpdir(), 'nerv-watch-outbox-')), removeDir),
      path = join(home, 'nerv.sqlite');
    const minutes = new Date().getUTCHours() * 60 + new Date().getUTCMinutes(),
      clock = (n: number) =>
        String(Math.floor(((n + 1440) % 1440) / 60)).padStart(2, '0') + ':' + String((n + 1440) % 60).padStart(2, '0');
    const pilot = {
      id: 'fixture-pilot',
      name: 'Fixture',
      domain: 'Fixture',
      keywords: ['fixture'],
      model: 'unused-fixture',
      stage: 'production' as const,
    };
    const config = {
      timeZone: 'UTC',
      models: { local: { model: 'unused-fixture', baseUrl: 'http://127.0.0.1:9/v1' } },
      // B-579: info notices are sent at once, so none waits for the daily digest, which is a message of its own.
      notices: { telegramLevel: 'info' },
      pilots: [pilot],
      watch: {
        triggers: [
          {
            id: 'fixture-check',
            request: 'Read remote fixture',
            schedule: { everyMinutes: 1440 },
            maxActions: 1,
            maxSteps: 2,
            pilot: pilot.id,
          },
        ],
        quietHours: { from: clock(minutes - 30), until: clock(minutes + 30) } as
          { from: string; until: string } | undefined,
      },
    };
    const save = () => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    save();
    const store = new Store(path, undefined, { home });
    let sortieId: string;
    try {
      const run = store.watch.admit(config.watch, config.pilots, 'UTC')[0]!;
      sortieId = run.sortieId;
      store.watch.claim();
      store.queueRemote(sortieId, 'NERV-02', 'reminders.list', {});
      store.watch.finish(sortieId, 'done');
    } finally {
      store.close();
    }
    const runtime = own.add(new Runtime(path, brain, home), (r) => r.close());
    const follow: unknown[] = [];
    let completed = false;
    try {
      await runtime.ready();
      runtime.onResumed((x) => follow.push(x));
      runtime.startOutbox(async (_base, _item, dispatching) => {
        await dispatching();
        return {
          reached: true,
          result: completed
            ? { outcome: 'grant', result: [] }
            : { outcome: 'approval', approvalId: '00000000-0000-4000-8000-000000000222' },
        };
      }, 20);
      await until(async () => (await runtime.events(sortieId)).filter((e) => e.kind === 'kaji.result').length === 1);
      completed = true;
      await until(async () => (await runtime.events(sortieId)).filter((e) => e.kind === 'kaji.result').length === 2);
      assert.equal(follow.length, 0);
      await runtime.nervous.call('watch.poll');
      assert.equal((await runtime.inboxPage()).items.length, 0);
      config.watch.quietHours = undefined;
      save();
      assert.equal(await runtime.nervous.call('watch.poll'), 2);
      assert.equal(await runtime.nervous.call('watch.poll'), 0);
      // B-579: on a slow machine a scheduler tick, which sends a due digest, can come before the inbox is read: always wait for one.
      const polled = Date.now();
      await until(async () => ((await runtime.nervous.call('runtime.ping')) as { tick: number }).tick > polled);
      const messages = (await runtime.inboxPage()).items;
      assert.equal(messages.length, 2);
      assert.ok(messages.every((m) => m.kind === 'brief'));
      assert.match(messages[0]!.message, /approval/);
      assert.match(messages[1]!.message, /ran/);
      assert.equal(await runtime.nervous.call('inbox.lastBrief'), null);
    } finally {
      await own.close();
    }
  },
);

test('F-026: transport dispatch revalidates removed/demoted/replaced watch authority, including already completed planners', () => {
  for (const change of ['remove', 'demote', 'model', 'retire'] as const)
    for (const completed of [false, true]) {
      const home = mkdtempSync(join(tmpdir(), 'nerv-watch-dispatch-')),
        path = join(home, 'db');
      const pilot = {
        id: 'fixture-pilot',
        name: 'Fixture',
        domain: 'Fixture',
        keywords: ['fixture'],
        model: 'fixture-model',
        stage: 'production' as 'prototype' | 'test' | 'production',
        retired: false,
      };
      const config = {
        pilots: [pilot],
        watch: {
          triggers: [
            {
              id: 'fixture-check',
              request: 'Read remote fixture',
              schedule: { everyMinutes: 1440 },
              maxActions: 1,
              maxSteps: 2,
              pilot: pilot.id,
            },
          ],
        },
      };
      const save = () => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
      save();
      const store = new Store(path, undefined, { home });
      try {
        const run = store.watch.admit(config.watch, config.pilots, 'UTC')[0]!;
        store.watch.claim();
        const queued = store.queueRemote(run.sortieId, 'NERV-02', 'reminders.list', {});
        if (completed) store.watch.finish(run.sortieId, 'done');
        if (change === 'remove') config.watch.triggers = [];
        else if (change === 'demote') pilot.stage = 'prototype';
        else if (change === 'model') pilot.model = 'replacement-model';
        else pilot.retired = true;
        save();
        // No poll is allowed to hide a dispatch-time validation gap.
        assert.throws(() => store.attemptWorkerOutbox(queued.id));
        assert.equal(store.outbox().length, 0);
        assert.equal(store.cancelledWorkerOutbox().find((q) => q.id === queued.id)?.attempted, false);
        assert.equal(store.db.prepare('SELECT 1 FROM worker_outbox_attempts WHERE id=?').get(queued.id), undefined);
      } finally {
        store.close();
        rmSync(home, { recursive: true, force: true });
      }
    }
});

test('F-026: watch polling creates remote cancellation intents; restart interruption preserves attempted uncertainty', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-watch-interrupt-outbox-')),
    path = join(home, 'db');
  const config = {
    watch: {
      triggers: [
        {
          id: 'fixture-check',
          request: 'Read remote fixture',
          schedule: { everyMinutes: 1440 },
          maxActions: 1,
          maxSteps: 2,
        },
      ],
    },
  };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  let store = new Store(path, undefined, { home });
  try {
    const run = store.watch.admit(config.watch, [], 'UTC')[0]!;
    store.watch.claim();
    const queued = store.queueRemote(run.sortieId, 'NERV-02', 'reminders.list', {});
    store.attemptWorkerOutbox(queued.id);
    // Age the neutral unfinished-attempt fixture before reopening; the dispatch above belongs to its original process.
    store.db
      .prepare('UPDATE watch_runs SET started=? WHERE sortie_id=?')
      .run(new Date(Date.now() - 1000).toISOString(), run.sortieId);
    store.close();
    store = new Store(path, undefined, { home });
    assert.throws(() => store.attemptWorkerOutbox(queued.id));
    assert.equal(store.watch.get(run.sortieId)?.state, 'interrupted');
    assert.equal(
      store.cancelledWorkerOutbox().find((q) => q.id === queued.id)?.attempted,
      true,
      'attempted work stays uncertain until its remote receipt is reconciled',
    );
    const next = store.watch.admit(
      { triggers: [{ ...config.watch.triggers[0]!, id: 'second-fixture' }] },
      [],
      'UTC',
    )[0]!;
    store.watch.claim();
    const second = store.queueRemote(next.sortieId, 'NERV-02', 'reminders.list', { query: 'Zebra-7731-invented' });
    config.watch.triggers = [];
    writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    store.watchPoll();
    assert.ok(store.cancelledWorkerOutbox().some((q) => q.id === second.id));
    // B-598-T02: never sent again, so its arguments, which can hold a secret, are gone.
    assert.equal(store.db.prepare('SELECT args FROM kaji_outbox WHERE id=?').get(second.id)!.args, '{}');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// B-598-T02: a request for another base needs its real arguments while it waits, and only then. Invented data.
test('B-598: a remote request keeps its arguments only while it can still be sent', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-outbox-secrets-')),
    path = join(home, 'db'),
    secret = 'ghp_inventedINVENTED0123456789ABCD',
    bare = 'Zebra-7731-invented';
  let store = new Store(path);
  try {
    const rows = () => JSON.stringify(store.db.prepare('SELECT * FROM kaji_outbox').all());
    const all = () =>
      (store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .filter(({ name }) => /outbox|events|watch_notices/.test(name))
        .map(({ name }) => JSON.stringify(store.db.prepare(`SELECT * FROM "${name}"`).all()))
        .join('\n');
    const sortie = store.ledger.openSortie('misato', 'Neutral remote job', 'trusted');
    store.ledger.note(sortie, 'misato.request', { text: 'Open the box over there', conversation: 'cli' });
    store.ledger.ask(sortie, 'Which password?', 'cli');
    store.ledger.answer('cli', store.ledger.question('cli')!.sequence, bare);
    const args = { prompt: `Use ${secret} and ${bare}` };
    const queue = () => store.queueRemote(sortie, 'NERV-02', 'coding.start_job', args).id;
    const none = () => {
      for (const value of [secret, bare]) assert.ok(!all().includes(value), value);
    };

    // Settled, with the values in what came back; an uncertain one still takes its late definite result.
    const settled = queue();
    assert.deepEqual(store.outbox()[0]!.args, args, 'what waits is sent as it was asked');
    const said = { base: 'Harbor', text: `Could not use ${secret} or ${bare}.` };
    store.outboxProgress(settled, { outcome: 'approval', approvalId: 'neutral-card' }, said);
    assert.deepEqual(store.outbox()[0]!.args, args, 'also after a first word from there');
    assert.equal(store.outboxDone(settled, { outcome: 'uncertain', error: said.text }, said), true);
    none();
    assert.equal(store.outboxDone(settled, { outcome: 'grant', result: { note: said.text } }, said), true);
    assert.match(rows(), /"outcome\\":\\"grant/);
    none();

    // Cancelled by itself and with its request: never sent again, so nothing of it is kept.
    store.cancelWorkerOutbox(queue(), 'Not needed any more');
    none();
    queue();
    store.spear(sortie, 'Not needed any more');
    none();
    assert.equal(store.outbox().length, 0);

    // A restart loses what NERV knew to be secret, not what waits; settled then, no argument stays.
    const other = store.ledger.openSortie('owner', 'Neutral second job', 'trusted');
    const late = store.queueRemote(other, 'NERV-02', 'coding.start_job', args).id;
    store.close();
    store = new Store(path);
    assert.deepEqual(store.outbox()[0]!.args, args);
    store.outboxDone(late, { outcome: 'grant', result: {} }, { base: 'Harbor', text: 'Done.' });
    none();

    // One held from before the receipts can still be sent again: it keeps them until the owner decides.
    const held = store.queueRemote(other, 'NERV-02', 'coding.start_job', args).id;
    const hold = (state: string) =>
      store.db
        .prepare("INSERT OR REPLACE INTO worker_legacy_outbox VALUES(?,?,'Neutral',?)")
        .run(held, state, new Date().toISOString());
    hold('pending');
    store.reconcileWorkerOutbox(held, 'retry', 'Destination trace verified not executed', true);
    assert.deepEqual(store.outbox()[0]!.args, args);
    hold('pending');
    store.reconcileWorkerOutbox(held, 'abandon', 'Prior effects remain unknown; no replay requested');
    none();

    // Nor in the free space of the file, whatever their length.
    for (const long of [0, 0, 9000, 9000]) {
      const id = store.queueRemote(other, 'NERV-02', 'coding.start_job', { prompt: 'x'.repeat(long) + bare }).id;
      store.outboxDone(id, { outcome: 'grant', result: {} }, { base: 'Harbor', text: 'Done.' });
    }
    store.close();
    const file = readFileSync(path);
    store = new Store(path);
    for (const value of [secret, bare]) assert.ok(!file.includes(value), value);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
