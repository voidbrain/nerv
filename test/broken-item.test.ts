// F-256-T55: one list of the loops that must go on after an item that fails, and name it. Each runs with a broken item
// in the middle: the items before and after it are still done, and the broken one is said.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { keeperReaders } from '../src/keeper-readers.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { MachineKeeper } from '../src/machine-keeper.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { readStallInput, type StallSources } from '../src/stall-watch.ts';
import { Store } from '../src/store.ts';
import { at, keeperWorld, NIGHT } from './fixtures/keeper-round.ts';

test('LandingRounds.prove: a commit that cannot be asked about does not stop the proof of the others', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, merged_as TEXT, proof TEXT); INSERT INTO landings VALUES(1,'alpha',11,'aaa',NULL),(2,'alpha',12,'bbb',NULL),(3,'alpha',13,'ccc',NULL)",
  );
  const rounds = new LandingRounds(db);
  const unasked = await rounds
    .prove('alpha', async (sha) => {
      if (sha === 'bbb') throw new Error('GitHub did not answer');
      return true;
    })
    .catch(() => undefined);
  const proof = (id: number) =>
    (db.prepare('SELECT proof FROM landings WHERE id=?').get(id) as { proof: string | null }).proof;
  assert.equal(proof(1), 'held');
  assert.equal(proof(2), null, 'the broken one stays unproved, to be asked again');
  assert.equal(proof(3), 'held', 'the one after it is still proved');
  assert.deepEqual(unasked, [12], 'the broken one is named by its pull request');
});

test('LandingRounds.prove: a proof that cannot be kept is no silence of GitHub, and is not hidden', async () => {
  const db = new DatabaseSync(':memory:');
  const rounds = new LandingRounds(db);
  db.exec(
    "CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, merged_as TEXT, proof TEXT); INSERT INTO landings VALUES(1,'alpha',11,'aaa',NULL); CREATE TRIGGER full BEFORE UPDATE ON landings BEGIN SELECT RAISE(ABORT, 'the disk is full'); END",
  );
  await assert.rejects(
    rounds.prove('alpha', async () => true),
    /the disk is full/,
  );
});

test('KeeperRound.look: a solution reading that fails does not stop the other one, and is named', async () => {
  const w = keeperWorld({
    graph: async () => ({ nodes: [], projects: ['alpha'] }),
    solution: {
      repositories: async () => {
        throw new Error('the list of repositories cannot be read');
      },
      settings: async () => ({ names: ['setting-one'] }),
    },
  });
  await w.round.tick(at(NIGHT)).catch(() => undefined);
  assert.ok(
    w.round.unread().some((u) => u.what === 'solution:repository'),
    'the broken one is named',
  );
  assert.ok(
    w.round.unread().every((u) => u.what !== 'solution:setting'),
    'the other one was read',
  );
  assert.ok(w.db.prepare("SELECT 1 FROM solution_looks WHERE kind='setting'").get(), 'and kept');
});

test('readStallInput: a reading that fails is unread, the others are read, and the broken one is named', async () => {
  const store = new Store(':memory:');
  try {
    const lines: string[] = [];
    const down = async () => {
      throw new Error('GitHub did not answer');
    };
    const input = await readStallInput(
      {
        db: store.db,
        graph: async () =>
          ({
            state: 'ready',
            graph: { repos: [{ id: 'alpha' }, { id: 'gamma' }], nodes: [] },
          }) as unknown as Awaited<ReturnType<StallSources['graph']>>,
        jobs: async () => [],
        health: down,
        queueAgents: () => [],
        settings: () => ({}),
        allowlist: () => ['alpha', 'gamma'],
        green: async (repo) => (repo === 'alpha' ? down() : [3]),
        lockDir: mkdtempSync(join(tmpdir(), 'nerv-no-locks-')),
        alive: () => false,
        log: (line: string) => lines.push(line),
      } as StallSources,
      new Date(),
      'UTC',
    );
    assert.deepEqual(
      [...(input.green ?? [])],
      [
        ['alpha', null],
        ['gamma', [3]],
      ],
      'the other repository is read',
    );
    assert.ok(
      lines.some((l) => l.includes('alpha') && l.includes('GitHub did not answer')),
      'the broken reading is named with its repository',
    );
    assert.ok(
      lines.some((l) => l.includes('health')),
      'and the health reading',
    );
  } finally {
    store.close();
  }
});

test('QueueSupervisor pass: a queue that fails does not stop the queues after it, and is named', async () => {
  const steps = ['alpha:F-001-T01', 'alpha:F-002-T01'];
  const nodes = steps.map(
    (id) =>
      ({
        id,
        repo: 'alpha',
        stepId: id.slice(6),
        kind: 'step',
        title: `Invented ${id}`,
        state: 'available',
        status: 'planned',
        remainingHours: 1,
        dependsOn: [],
        category: 'code',
        runner: null,
        placement: null,
      }) as unknown as WorkGraphNode,
  );
  const store = new Store(':memory:');
  try {
    let asked = 0;
    const supervisor = new QueueSupervisor({
      db: store.db,
      settings: () => store.forecastSettings().get(),
      nodes: async () => nodes,
      repos: () => ['alpha'],
      queueRunner: () => {
        // The first queue's reading of its terms fails; the second one's must still be read.
        if (++asked === 1) throw new Error('the terms of the first queue cannot be read');
        return DEFAULT_QUEUE_RUNNER;
      },
      localModel: () => undefined,
      allowances: () => [],
      language: () => 'en',
      timeZone: () => 'UTC',
      note: () => undefined,
      approval: () => null,
      act: async () => undefined as never,
      startStep: async () => assert.fail('no step starts'),
      coverBatch: async () => assert.fail('no batch is covered'),
    });
    const run = (queue: number): QueueRun => ({ runner: 'claude', model: 'default', start: 'now', queue }) as QueueRun;
    store.saveQueueSetting(
      { queues: 2, runs: [run(1), run(2)], seen: store.forecastSettings().get(), save: [] },
      'page',
    );
    store.queues().freeze(1, [steps[0]!]);
    store.queues().freeze(2, [steps[1]!]);
    await supervisor.tick();
    const health = supervisor.health();
    assert.deepEqual(
      health.map((h) => h.queue),
      [1, 2],
      'both queues are in the pass',
    );
    assert.ok(asked >= 2, 'the second queue was reached');
    assert.match(health[0]!.wait ?? '', /cannot be read/, 'the broken queue is named with what failed');
  } finally {
    store.close();
  }
});

for (const method of ['control', 'current'] as const)
  test(`QueueSupervisor pass: a queue whose ${method} cannot be read stands, is named, and stops no other queue`, async (t) => {
    const store = new Store(':memory:');
    try {
      store.queues().freeze(1, ['alpha:F-001-T01'], new Date('2030-01-08T09:00:00.000Z'));
      const read = QueueStore.prototype[method] as (...a: unknown[]) => unknown;
      t.mock.method(QueueStore.prototype, method, function (this: QueueStore, ...a: unknown[]) {
        if (a[0] === 1) throw new Error('the first queue cannot be read');
        return read.apply(this, a);
      });
      let now = new Date('2030-01-08T09:00:00.000Z');
      const supervisor = new QueueSupervisor({
        db: store.db,
        settings: () => ({ queues: 2 }),
        nodes: async () => [],
        repos: () => ['alpha'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => 'en',
        timeZone: () => 'UTC',
        note: () => undefined,
        approval: () => null,
        act: async () => undefined as never,
        startStep: async () => assert.fail('no step starts'),
        now: () => now,
      });
      await supervisor.tick();
      const [first, second] = supervisor.health();
      assert.equal(first!.batch, null, 'it failed before its batch was read');
      assert.match(first!.wait ?? '', /the first queue cannot be read/);
      assert.equal(first!.since, now.toISOString());
      assert.equal(second!.since, null, 'the one after it was read, and only has no work');
      now = new Date(now.getTime() + 31 * 60_000);
      await supervisor.tick();
      const later = supervisor.health()[0]!;
      assert.deepEqual([later.state, later.since], ['idle', first!.since], 'it stands since its first failed pass');
      const none = async () => ({ state: 'failed' as const, reason: 'not asked' });
      const readers = keeperReaders({
        index: { liveIndexHealth: none, liveIndexGaps: none, queueHealth: () => supervisor.health() },
        folders: () => [],
        known: () => ['nerv'],
        gh: async () => '[]',
        now: () => now,
      });
      await readers.projects();
      const reading = (await readers.look('nerv', { night: false }))['queues-stopped']!;
      const found = 'found' in reading ? reading.found : [];
      assert.deepEqual(
        found.map((f) => f.subject),
        ['Q-01'],
      );
      assert.doesNotMatch(found[0]!.what, /null/);
    } finally {
      store.close();
    }
  });

test('QueueSupervisor pass: a queue starts its step while the batch of another cannot be read', async (t) => {
  const steps = ['alpha:F-001-T01', 'alpha:F-002-T01'];
  const node = (id: string) =>
    ({
      id,
      repo: 'alpha',
      stepId: id.slice(6),
      kind: 'step',
      title: `Invented ${id}`,
      state: 'available',
      status: 'planned',
      remainingHours: 1,
      dependsOn: [],
      category: 'code',
      runner: null,
      placement: null,
    }) as unknown as WorkGraphNode;
  const store = new Store(':memory:');
  try {
    const queues = store.queues();
    const cards = new Map<string, StartBatchCard>();
    const starts: string[] = [];
    const supervisor = new QueueSupervisor({
      db: store.db,
      settings: () => ({ queues: 2 }),
      nodes: async () => steps.map(node),
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      timeZone: () => 'UTC',
      note: () => undefined,
      approval: (id) => (cards.has(id) ? { decision: null, expires: '2099-01-01T00:00:00.000Z' } : null),
      act: async (action) => {
        const card = action.args as unknown as StartBatchCard;
        const id = `card-${card.queue}`;
        cards.set(id, card);
        return { approvalId: id, outcome: 'approval', reason: 'invented' };
      },
      startStep: async (p) => {
        starts.push(p.step);
        return { state: 'running', jobId: 'job-1' };
      },
    });
    queues.freeze(1, [steps[0]!]);
    queues.freeze(2, [steps[1]!]);
    await supervisor.tick();
    const card = cards.get('card-2') as unknown as Record<string, unknown>;
    approveStartBatch({ grants: queues.grants, queues, count: 2 }, card, 'card-2');
    const read = QueueStore.prototype.current;
    t.mock.method(QueueStore.prototype, 'current', function (this: QueueStore, ...a: Parameters<typeof read>) {
      if (a[0] === 1) throw new Error('the first queue cannot be read');
      return read.apply(this, a);
    });
    await supervisor.tick();
    assert.deepEqual(starts, [steps[1]]);
    assert.match(supervisor.health()[0]!.wait ?? '', /the first queue cannot be read/);
  } finally {
    store.close();
  }
});

const quietDeps = (store: Store, notify: (m: string) => void, extra: Record<string, unknown> = {}) => ({
  db: store.db,
  settings: () => ({ queues: 2 }),
  nodes: async () => [],
  repos: () => ['alpha'],
  queueRunner: () => DEFAULT_QUEUE_RUNNER,
  localModel: () => undefined,
  language: () => 'en' as const,
  timeZone: () => 'UTC',
  note: () => undefined,
  approval: () => null,
  act: async () => undefined as never,
  startStep: async () => assert.fail('no step starts'),
  notify,
  ...extra,
});

test('QueueSupervisor sayStuck: a queue whose card cannot be made does not stop the card of the queue after it', async (t) => {
  const store = new Store(':memory:');
  try {
    const said: string[] = [];
    for (const queue of [1, 2])
      store.db
        .prepare('INSERT INTO queue_stuck(queue, reasons, causes, since, said) VALUES(?, ?, ?, ?, NULL)')
        .run(queue, '[{"kind":"none"}]', '["none"]', '2030-01-08T09:00:00.000Z');
    const read = QueueStore.prototype.stuckNow as (...a: unknown[]) => unknown;
    t.mock.method(QueueStore.prototype, 'stuckNow', function (this: QueueStore, ...a: unknown[]) {
      if (a[0] === 1) throw new Error('the first queue cannot be read');
      return read.apply(this, a);
    });
    const supervisor = new QueueSupervisor({
      ...quietDeps(store, (m) => void said.push(m)),
      now: () => new Date('2030-01-08T09:00:00.000Z'),
    });
    await supervisor.tick();
    assert.ok(
      said.some((m) => m.includes('Q-02')),
      'the second queue was said',
    );
  } finally {
    store.close();
  }
});

test('QueueStore.freeze: a batch that cannot be read is named as the cause, by its queue', (t) => {
  const store = new Store(':memory:');
  try {
    const queues = store.queues();
    queues.freeze(1, ['alpha:F-001-T01']);
    const read = QueueStore.prototype.current as (...a: unknown[]) => unknown;
    t.mock.method(QueueStore.prototype, 'current', function (this: QueueStore, ...a: unknown[]) {
      if (a[0] === 1) throw new Error('the first queue cannot be read');
      return read.apply(this, a);
    });
    assert.throws(
      () => queues.freeze(2, ['alpha:F-009-T01']),
      (e: unknown) => (e as { queue?: number }).queue === 1,
    );
  } finally {
    store.close();
  }
});

for (const language of ['en', 'it'] as const)
  test(`QueueSupervisor pass (${language}): the queues name the unreadable batch as their reason, and the owner hears after an hour and when it is over`, async (t) => {
    const store = new Store(':memory:');
    try {
      const queues = store.queues();
      const [A, B, NEXT] = ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-002-T01'];
      queues.freeze(1, [A!], new Date('2030-01-08T08:00:00.000Z'));
      queues.freeze(2, [B!], new Date('2030-01-08T08:00:00.000Z'));
      queues.progress(2, B!, { state: 'done', pr: 1 }, new Date('2030-01-08T08:30:00.000Z'));
      let now = new Date('2030-01-08T09:00:00.000Z');
      const said: string[] = [];
      const supervisor = new QueueSupervisor({
        ...quietDeps(store, (m) => void said.push(m), {
          language: () => language,
          sweepEvidence: () => new Map(),
          next: async (queue: number) => {
            const batch = queues.freeze(queue, [NEXT!], now);
            return { frozen: true, batch, note: 'frozen' };
          },
        }),
        now: () => now,
      });
      const read = QueueStore.prototype.current as (...a: unknown[]) => unknown;
      const broken = t.mock.method(QueueStore.prototype, 'current', function (this: QueueStore, ...a: unknown[]) {
        if (a[0] === 1) throw new Error('the first queue cannot be read');
        return read.apply(this, a);
      });
      await supervisor.tick();
      const named = supervisor.health()[1]!.wait ?? '';
      assert.match(named, /Q-01/, 'the wait names the queue that cannot be read');
      assert.doesNotMatch(named, /done/);
      const told = () => said.filter((m) => m.includes('Q-01') && m.includes('Q-02'));
      assert.equal(told().length, 0, 'nothing is said before the hour');
      now = new Date(now.getTime() + 61 * 60_000);
      await supervisor.tick();
      assert.equal(told().length, 1, 'one message after an hour');
      now = new Date(now.getTime() + 5 * 60_000);
      await supervisor.tick();
      assert.equal(told().length, 1, 'and only one while it lasts');
      broken.mock.restore();
      now = new Date(now.getTime() + 2 * 60 * 60_000);
      await supervisor.tick();
      assert.equal(told().length, 2, 'one more when it is over');
    } finally {
      store.close();
    }
  });

/** Queue 2 has finished its batch and the next one is planned by `QueueStore.next`, as in the service. */
function waitingOnFirst(t: TestContext, store: Store) {
  const queues = store.queues();
  const [A, B] = ['alpha:F-001-T01', 'alpha:F-001-T02'];
  queues.freeze(1, [A!], new Date('2030-01-08T08:00:00.000Z'));
  queues.freeze(2, [B!], new Date('2030-01-08T08:00:00.000Z'));
  queues.progress(2, B!, { state: 'done', pr: 1 }, new Date('2030-01-08T08:30:00.000Z'));
  const clock = { now: new Date('2030-01-08T09:00:00.000Z') };
  const said: string[] = [];
  const supervisor = new QueueSupervisor({
    ...quietDeps(store, (m) => void said.push(m), {
      sweepEvidence: () => new Map(),
      next: async (queue: number) => queues.next(queue, [], clock.now),
    }),
    now: () => clock.now,
  });
  const read = QueueStore.prototype.current as (...a: unknown[]) => unknown;
  const broken = t.mock.method(QueueStore.prototype, 'current', function (this: QueueStore, ...a: unknown[]) {
    if (a[0] === 1) throw new Error('the first queue cannot be read');
    return read.apply(this, a);
  });
  const pass = async (minutes: number) => {
    clock.now = new Date(clock.now.getTime() + minutes * 60_000);
    await supervisor.tick();
  };
  const told = () => said.filter((m) => m.includes('Q-01') && m.includes('Q-02'));
  return { queues, supervisor, broken, pass, told };
}

test('QueueStore.next: a batch that cannot be read is named as the cause, by its queue', (t) => {
  const store = new Store(':memory:');
  try {
    const { queues } = waitingOnFirst(t, store);
    queues.sweep(2, 'skipped', 'nothing to sweep');
    queues.report(2, 'Landed: 1\nFailed: none\nWaiting on the owner: none\nNext batch: none');
    assert.throws(
      () => queues.next(2, []),
      (e: unknown) => (e as { queue?: number }).queue === 1,
    );
  } finally {
    store.close();
  }
});

test('QueueSupervisor pass: a freeze planned by QueueStore.next names the unreadable batch, and the owner hears of it', async (t) => {
  const store = new Store(':memory:');
  try {
    const { supervisor, broken, pass, told } = waitingOnFirst(t, store);
    await pass(0);
    assert.match(supervisor.health()[1]!.wait ?? '', /Q-01/);
    await pass(61);
    assert.equal(told().length, 1, 'one message after an hour');
    broken.mock.restore();
    await pass(1);
    assert.equal(told().length, 2, 'one more as soon as it is over');
    assert.doesNotMatch(supervisor.health()[1]!.wait ?? '', /Q-01/);
  } finally {
    store.close();
  }
});

test('QueueSupervisor pass: a Resume while the batch still cannot be read is not told as the end of it', async (t) => {
  const store = new Store(':memory:');
  try {
    const { supervisor, pass, told } = waitingOnFirst(t, store);
    await pass(0);
    await pass(61);
    supervisor.setControl(2, 'resume');
    await pass(1);
    assert.equal(told().length, 1, 'only the message after an hour');
  } finally {
    store.close();
  }
});

test('QueueSupervisor pass: a held queue that is paused gets no message after an hour', async (t) => {
  const store = new Store(':memory:');
  try {
    const { supervisor, pass, told } = waitingOnFirst(t, store);
    await pass(0);
    supervisor.setControl(2, 'pause');
    await pass(61);
    assert.equal(told().length, 0);
  } finally {
    store.close();
  }
});

test('MachineKeeper round: a base whose word cannot be read does not stop the bases after it, and is named', async () => {
  const store = new Store(':memory:');
  try {
    const at = (minute: number) => new Date(Date.UTC(2030, 2, 10, 12, minute));
    let now = at(5);
    const said = (usage: object) => ({ usage, receivedAt: now.toISOString() }) as never;
    const good = {
      cpu: { load: [1, 1, 1], cores: [{}, {}] },
      disks: [{ mount: '/', availableBytes: 100 * 1024 ** 3 }],
    };
    const keeper = new MachineKeeper(
      store.db,
      {
        here: 'base-1',
        minFreeGB: 20,
        sample: async () => ({ load: 1, cores: 2, free: 100 * 1024 ** 3 }),
        programs: async () => [],
        others: async () => [
          { id: 'base-2', heard: said({}) },
          { id: 'base-3', heard: said(good) },
        ],
        folders: () => [],
        copies: () => null,
        drills: () => [],
        drill: async () => undefined,
        drillDays: () => 7,
      },
      () => 'UTC',
    );
    for (const minute of [5, 10, 15]) {
      now = at(minute);
      store.watchPoll(now);
      await keeper.tick(now);
    }
    const disk = Object.fromEntries(
      keeper.view(now).map((b) => [b.base, b.looks.find((l) => l.kind === 'machine-disk')!]),
    );
    assert.deepEqual(Object.keys(disk).sort(), ['base-1', 'base-2', 'base-3']);
    assert.match(disk['base-2']!.why ?? '', /^Not read: /, 'the broken one is named with why');
    assert.equal(disk['base-3']!.state, 'ok', 'the one after it is read');
  } finally {
    store.close();
  }
});
