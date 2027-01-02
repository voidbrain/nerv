// B-441-T01: a queue on with a batch and no job for 10 minutes is idle, with the supervisor's wait reason, its cause,
// since when and NERV's action; served by GET /api/queues/health and named in the idle stall. Invented data.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import {
  causeActor,
  queueHealth,
  queueHealthHead,
  queueHealthTone,
  queueHealthWait,
  trackIdle,
  type QueueCause,
  type QueueHealth,
  type QueueIdleStatus,
} from '../src/queue-idle.ts';
import { scanStalls, stallLine } from '../src/stall-notices.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const T0 = new Date('2030-01-08T07:52:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const status = (causes: QueueCause[], wait: string, over: Partial<QueueIdleStatus> = {}): QueueIdleStatus => ({
  queue: 1,
  control: null,
  batch: 29,
  job: null,
  wait,
  causes,
  ...over,
});

describe('B-505-T02 queue health: a wait with no known end', () => {
  it('names a drain as endless, and no other wait', () => {
    const run = (over: Partial<QueueIdleStatus>, causes: QueueCause[] = []) =>
      queueHealth([status(causes, 'w', over)], new Map([[1, T0.toISOString()]]), at(30), 'en')[0]!.noEnd;
    assert.equal(run({ drains: true }), 'drain');
    assert.equal(run({}, ['pr-limit']), null);
  });
});

describe('F-185-T52 who acts on each cause', () => {
  it('names the owner, NERV, an agent or nobody for every cause', () => {
    const owner: QueueCause[] = [
      'owner',
      'card',
      'needs-save',
      'approval-limit',
      'update-uncertain',
      'git-settings',
      'run-over',
      'declined',
      'look',
      'run-stopped',
      'signed-out',
    ];
    for (const c of owner) assert.equal(causeActor(c), 'owner', c);
    for (const c of ['in-pr', 'claimed', 'outside-agent'] as const) assert.equal(causeActor(c), 'agent', c);
    for (const c of ['pr-limit', 'github-busy', 'repo-held', 'prerequisite', 'run-failed'] as const)
      assert.equal(causeActor(c), 'nerv', c);
    for (const c of ['paused', 'above', 'no-work'] as const) assert.equal(causeActor(c), 'nobody', c);
  });

  it('a look at the running NERV is the owner’s turn, and says so on the head', () => {
    const [h] = queueHealth([status(['look'], 'w')], new Map([[1, T0.toISOString()]]), at(30), 'en');
    assert.equal(queueHealthTone(h!), 'owner');
    assert.match(h!.action!, /look at the running NERV/);
  });

  it('with several causes at once, what the owner can end stands first, in the causes and in the words', () => {
    const [h] = queueHealth(
      [status(['pr-limit', 'in-pr', 'look'], 'w')],
      new Map([[1, T0.toISOString()]]),
      at(30),
      'en',
    );
    assert.deepEqual(h!.causes, ['look', 'in-pr', 'pr-limit']);
    assert.match(h!.action!, /^waits for your look at the running NERV; /);
  });
});

describe('B-441-T01 queue health', () => {
  // Each 2026-12-17 cause, as the supervisor words it.
  const CASES: [QueueCause, string, RegExp][] = [
    ['pr-limit', 'Bricks has 21 open PRs (limit 20)', /open PRs fall under the limit/],
    ['repo-held', 'repository nerv busy', /a job or the lander of the repository ends/],
    ['same-record', 'waits for nerv:B-1-T01, a step of the same record', /record's running job ends/],
    ['same-area', 'waits for nerv:B-1-T01, a step of the same area (river)', /area's running job ends/],
    ['file-overlap', 'waits for nerv:B-1-T01, which changes src/a.ts too', /changes the same file ends/],
    ['prerequisite', 'nerv:B-1-T02 waits on nerv:B-1-T01 (Q-01)', /prerequisite is done or merged/],
    ['release', 'waits for a release with bricks:F-9-T01', /release is published/],
    ['card', 'waits for your start card', /your card in the inbox/],
    [
      'approval-limit',
      'its jobs are used up: a Save in the River gives it new ones',
      /once you save the queue in the River/,
    ],
    ['update-uncertain', 'waits for you to reconcile (nerv eva reconcile)', /reconcile/],
    ['verification', 'nerv:B-1-T02 waits on nerv:B-1-T01 (verification)', /prerequisite is verified/],
    ['pr-check', 'paused by NERV: waits on nerv:B-1-T01 #42', /PR passes its checks/],
    ['owner', 'paused by NERV: waits on nerv:B-1-T09', /your decision or step/],
  ];
  // F-256-T18 (requirement changed): a full disk is a wait like a busy GitHub: no fault of the queue, and the keeper of
  // the machine tells it. test/updater-queues.test.ts says it of every cause.
  for (const [cause, wait, action] of CASES)
    it(`names the ${cause} cause after 10 minutes, with since and action`, () => {
      const s = [status([cause], wait)];
      let since = trackIdle(new Map(), s, 1, T0);
      since = trackIdle(since, s, 1, at(9));
      assert.equal(queueHealth(s, since, at(9), 'en')[0]!.state, 'waiting');
      const [h] = queueHealth(s, since, at(10), 'en');
      assert.equal(h!.state, 'idle');
      assert.deepEqual(h!.causes, [cause]);
      assert.equal(h!.wait, wait);
      assert.equal(h!.since, T0.toISOString());
      assert.match(h!.action!, action);
    });

  // B-441-T08 (requirement changed, acceptance "Health reports 'working' only when the queue has a running job"): a
  // queue above the count or without a batch is no longer 'working'; it waits, with no since and no idle stall.
  // B-471-T01 (requirement changed): a paused queue is 'paused', no longer 'waiting' (tested above).
  it('only a queue with a job is working; above the count or without a batch waits; working again resets since', () => {
    for (const [over, count] of [
      [{ queue: 2 }, 1],
      [{ batch: null }, 1],
    ] as const) {
      const s = [status([], 'paused', over as Partial<QueueIdleStatus>)];
      const since = trackIdle(new Map([[s[0]!.queue, T0.toISOString()]]), s, count, at(30));
      const [h] = queueHealth(s, since, at(30), 'en');
      assert.equal(h!.state, 'waiting');
      assert.equal(h!.since, null);
      assert.equal(h!.wait, 'paused');
      assert.equal(h!.action, null);
    }
    const job = [
      status(['card'], 'waits for your start card', { job: { step: 'nerv:B-1-T01', jobId: 'j', runner: 'claude' } }),
    ];
    const busy = trackIdle(new Map([[1, T0.toISOString()]]), job, 1, at(30));
    assert.equal(queueHealth(job, busy, at(30), 'en')[0]!.state, 'working');
    // The first pass of a queue that should work: no since recorded yet, no job: not working.
    assert.equal(
      queueHealth([status(['card'], 'waits for your start card')], new Map(), at(30), 'en')[0]!.state,
      'waiting',
    );
    const s = [status([], '')];
    const since = trackIdle(new Map(), s, 1, at(30));
    assert.equal(since.get(1), at(30).toISOString());
    assert.deepEqual(queueHealth(s, since, at(40), 'it')[0]!.causes, ['other']);
  });

  // B-471-T01: a queue you paused or stopped says so; NERV's hold and the PR limit still wait.
  it('a queue with control paused is paused, stopped is stopped; a NERV hold or the PR limit stays waiting', () => {
    for (const [control, state] of [
      ['paused', 'paused'],
      ['stopped', 'stopped'],
    ] as const) {
      const s = [status([], control, { control })];
      const since = trackIdle(new Map([[1, T0.toISOString()]]), s, 1, at(30));
      const [h] = queueHealth(s, since, at(30), 'en');
      assert.equal(h!.state, state);
      assert.equal(h!.since, null);
      assert.equal(h!.wait, control);
    }
    const limit = [status(['pr-limit'], 'Bricks has 21 open PRs (limit 20)')];
    assert.equal(queueHealth(limit, new Map(), at(30), 'it')[0]!.state, 'waiting');
  });

  it('F-239-T02: a wait for the answer about the Git settings needs the owner, and is no stall however long', () => {
    const s = [status(['git-settings'], 'waits for your answer')];
    const since = trackIdle(new Map([[1, T0.toISOString()]]), s, 1, at(300));
    for (const language of ['en', 'it'] as const) {
      const [h] = queueHealth(s, since, at(300), language);
      assert.equal(h!.state, 'waiting');
      assert.equal(queueHealthTone(h!), 'owner');
      assert.match(h!.action!, language === 'en' ? /by itself after your answer/ : /da sola dopo la tua risposta/);
    }
  });

  it('the idle stall names each idle queue with its cause instead of the bare list of ready steps', () => {
    const [h] = queueHealth(
      [status(['pr-limit'], 'Bricks has 21 open PRs (limit 20)')],
      new Map([[1, T0.toISOString()]]),
      at(130),
      'en',
    );
    const scan = scanStalls({
      now: at(130),
      timeZone: 'Europe/Rome',
      nodes: [],
      jobs: [],
      queueAgents: [],
      green: new Map(),
      landers: new Set(),
      landCards: new Set(),
      settings: {},
      health: [],
      queues: [h!],
    });
    const idle = scan.stalls.find((s) => s.key === 'idle:queue:1');
    assert.ok(idle);
    assert.deepEqual(idle.causes, ['pr-limit'], 'the notice is said once per cause (B-441-T02)');
    const line = stallLine({ ...idle, since: idle.since! }, 'en', { now: at(130), timeZone: 'Europe/Rome' });
    assert.match(line, /^Q-01 starts nothing since .*: Bricks has 21 open PRs \(limit 20\)\. NERV starts the next/);
    assert.equal(
      scan.stalls.some((s) => s.key === 'idle'),
      false,
    );
  });
});

describe('B-441-T01 GET /api/queues/health', () => {
  it('serves each queue health; refuses a query', async () => {
    const store = new Store(':memory:');
    const queues = queueHealth(
      [status(['repo-held'], 'repository nerv busy')],
      new Map([[1, T0.toISOString()]]),
      at(15),
      'en',
    );
    Object.assign(store, { queueHealth: () => queues });
    const token = 'h'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (path: string) => {
      const r = await fetch(origin + path, { headers: { authorization: 'Bearer ' + token } });
      return { status: r.status, json: (await r.json()) as unknown };
    };
    try {
      assert.deepEqual(await get('/api/queues/health'), { status: 200, json: { queues } });
      assert.equal((await get('/api/queues/health?x=1')).status, 400);
    } finally {
      server.close();
    }
  });
});

describe('B-441-T06 queue health words for the River', () => {
  const words = {
    rvHealthWorking: 'working',
    rvHealthWaiting: 'waiting',
    rvHealthWaitingSince: 'waiting since {time}',
    rvHealthIdle: 'stuck since {time}',
    rvHealthPaused: 'paused',
    rvHealthStopped: 'stopped',
    rvHealthOwner: 'needs you',
    rvHealthOwnerSince: 'needs you since {time}',
    rvHealthOwnerDay: 'needs you since {day}',
    rvHealthWaitingDay: 'waiting since {day}',
    rvHealthIdleDay: 'stuck since {day}',
  };
  const when = (iso: string) => iso.slice(11, 16);
  const health = (over: Partial<QueueHealth>): QueueHealth => ({
    queue: 1,
    state: 'working',
    batch: 1,
    wait: null,
    causes: [],
    noEnd: null,
    since: null,
    action: null,
    ...over,
  });
  it('says working, waiting with or without since, and stuck since', () => {
    assert.equal(queueHealthHead(health({}), words, when), 'working');
    assert.equal(queueHealthHead(health({ state: 'waiting', wait: 'paused' }), words, when), 'waiting');
    const since = '2026-12-19T12:40:00.000Z';
    assert.equal(queueHealthHead(health({ state: 'waiting', since }), words, when), 'waiting since 12:40');
    assert.equal(queueHealthHead(health({ state: 'idle', since }), words, when), 'stuck since 12:40');
  });
  it('B-441-T06: needs you for what waits on the owner, never stuck; a limit stays stuck; each has its tone', () => {
    const since = '2026-12-19T10:08:00.000Z';
    for (const cause of ['owner', 'card', 'needs-save', 'approval-limit', 'update-uncertain'] as const) {
      const h = health({ state: 'idle', since, causes: [cause] });
      assert.equal(queueHealthHead(h, words, when), 'needs you since 10:08', cause);
      assert.equal(queueHealthTone(h), 'owner', cause);
    }
    assert.equal(queueHealthHead(health({ state: 'waiting', causes: ['owner'] }), words, when), 'needs you');
    const limit = health({ state: 'idle', since, causes: ['pr-limit'] });
    assert.equal(queueHealthHead(limit, words, when), 'stuck since 10:08');
    assert.equal(queueHealthTone(limit), 'stuck');
    assert.equal(queueHealthTone(health({ state: 'waiting', causes: ['pr-limit'] })), 'waiting');
    assert.equal(queueHealthTone(health({})), 'ok');
    assert.equal(queueHealthTone(health({ state: 'paused', causes: ['owner'] })), 'waiting');
  });
  it('B-441-T06: a wait since another day says the day alone, short enough for the head', () => {
    const since = '2026-12-18T10:08:00.000Z';
    const day = () => '18 Dec';
    const head = (over: Partial<QueueHealth>) => queueHealthHead(health({ since, ...over }), words, when, day);
    assert.equal(head({ state: 'waiting' }), 'waiting since 18 Dec');
    assert.equal(head({ state: 'idle' }), 'stuck since 18 Dec');
    assert.equal(head({ state: 'idle', causes: ['owner'] }), 'needs you since 18 Dec');
    assert.equal(
      queueHealthHead(health({ state: 'idle', since }), words, when, () => null),
      'stuck since 10:08',
    );
  });
  it('B-471-T01: says paused and stopped on the head', () => {
    assert.equal(queueHealthHead(health({ state: 'paused' }), words, when), 'paused');
    assert.equal(queueHealthHead(health({ state: 'stopped' }), words, when), 'stopped');
  });
  it('joins the wait and the action; none while it works or without a wait', () => {
    const wait = 'Alpha has 23 open PRs (limit 10)';
    const action = 'starts the next step once the open PRs fall under the limit';
    assert.equal(queueHealthWait(health({ state: 'idle', wait, action })), `${wait} · ${action}`);
    assert.equal(queueHealthWait(health({ state: 'waiting', wait })), wait);
    assert.equal(queueHealthWait(health({ state: 'waiting' })), null);
    assert.equal(queueHealthWait(health({ wait })), null);
  });
});
