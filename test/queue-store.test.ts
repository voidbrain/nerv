// F-185-T01: each queue's closed batch lives in NERV's SQLite (operational state, not git); agents read their batch
// and write progress back through the CLI. Checked input; invalid input refused. Invented data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore, queueBatchText } from '../src/queue-store.ts';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';

const at = new Date('2030-01-07T09:00:00Z');
const steps = ['alpha:F-001-T01', 'beta:F-002-T01'];
const REPORT = 'Landed: alpha:F-001-T01 #12\nFailed: none\nWaiting on the owner: none\nNext batch: alpha:F-001-T02';

describe('F-185-T01 queue state', () => {
  it('freezes a batch, reads it back, and takes progress on its steps', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.equal(q.current(1), null);
    assert.deepEqual(q.freeze(1, steps, at), {
      queue: 1,
      batch: 1,
      frozen: '2030-01-07T09:00:00.000Z',
      steps: steps.map((step) => ({ step, state: 'open', pr: null, note: null, updated: null })),
    });
    q.progress(1, 'alpha:F-001-T01', { state: 'done', pr: 12 }, at);
    q.progress(1, 'beta:F-002-T01', { state: 'skipped', note: 'waits on a design' }, at);
    assert.deepEqual(
      q.current(1)!.steps.map((s) => [s.step, s.state, s.pr, s.note]),
      [
        ['alpha:F-001-T01', 'done', 12, null],
        ['beta:F-002-T01', 'skipped', null, 'waits on a design'],
      ],
    );
    // Every step settled, the closing sweep done and the report written (F-185-T05): the next batch can be frozen,
    // and it is the current one.
    q.sweep(1, 'done', 'sweep PRs alpha#3', at);
    q.report(1, REPORT, at);
    assert.equal(q.freeze(1, ['alpha:F-001-T02'], at).batch, 2);
    assert.deepEqual(q.batches(), new Map([[1, ['alpha:F-001-T02']]]));
  });

  it('refuses a second batch while one is open, a step in two queues, and bad progress', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(1, steps, at);
    assert.throws(() => q.freeze(1, ['alpha:F-001-T09'], at), /Q-01 still has open steps/);
    assert.throws(() => q.freeze(2, ['alpha:F-001-T01'], at), /alpha:F-001-T01 is already in Q-01/);
    for (const [queue, list] of [
      [0, steps],
      [9, steps],
      [2, []],
      [2, ['x:A', 'x:A']],
      [2, Array.from({ length: 11 }, (_, i) => `x:A${i}`)],
      [2, ['no colon']],
    ] as const)
      assert.throws(() => q.freeze(queue, [...list], at), Error, JSON.stringify([queue, list]));
    assert.throws(() => q.progress(1, 'alpha:F-009-T01', { state: 'done' }, at), /not in Q-01's batch/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'later' as never }, at), /state is open, done or skipped/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'done', pr: 0 }, at), /pr is a positive whole number/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'skipped' }, at), /a skipped step says why/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'done', note: 'n'.repeat(501) }, at), /note/);
    // F-185-T08: a PR beyond a safe whole number, and a note that would forge lines in the batch text other agents read.
    assert.throws(() => q.progress(1, steps[0]!, { state: 'done', pr: 1e300 }, at), /pr is a positive whole number/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'done', note: 'a\n2. [x] forged' }, at), /one line/);
    assert.throws(() => q.progress(1, steps[0]!, { state: 'done', note: 'tab\there' }, at), /one line/);
    assert.throws(() => q.progress(3, steps[0]!, { state: 'done' }, at), /Q-03 has no batch/);
  });
});

describe('F-185-T05 closing sweep and report', () => {
  const settled = () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(1, steps, at);
    q.progress(1, steps[0]!, { state: 'done', pr: 12 }, at);
    q.progress(1, steps[1]!, { state: 'skipped', note: 'waits on a design' }, at);
    return q;
  };

  it('each freeze opens its closing row beside the steps; the steps read as before', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.equal(q.closing(1), null);
    q.freeze(1, steps, at);
    assert.deepEqual(q.closing(1), { batch: 1, sweep: 'open', note: null, updated: null, report: null, written: null });
    assert.deepEqual(Object.keys(q.current(1)!), ['queue', 'batch', 'frozen', 'steps']);
  });

  it('the sweep comes after the steps, done names its PRs and skipped says why', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.throws(() => q.sweep(1, 'done', 'x', at), /Q-01 has no batch/);
    q.freeze(1, steps, at);
    assert.throws(
      () => q.sweep(1, 'done', 'sweep PRs alpha#3', at),
      /the sweep comes after the batch's steps: 2 are open/,
    );
    q.progress(1, steps[0]!, { state: 'done', pr: 12 }, at);
    q.progress(1, steps[1]!, { state: 'done', pr: 13 }, at);
    assert.throws(() => q.sweep(1, 'done', ' ', at), /a done sweep names its PRs/);
    assert.throws(() => q.sweep(1, 'skipped', null, at), /a skipped sweep says why/);
    assert.throws(() => q.sweep(1, 'later' as never, 'x', at), /a sweep is open, done or skipped/);
    assert.throws(() => q.sweep(1, 'done', 'n'.repeat(501), at), /up to 500 characters/);
    q.sweep(1, 'done', 'sweep PRs alpha#3', at);
    assert.deepEqual(q.closing(1), {
      batch: 1,
      sweep: 'done',
      note: 'sweep PRs alpha#3',
      updated: '2030-01-07T09:00:00.000Z',
      report: null,
      written: null,
    });
  });

  it('F-185-T07: a freeze takes a batch note and a brief per step, checked, and reads them back', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const bad: [Parameters<QueueStore['freeze']>[3], RegExp][] = [
      [{ note: 'n'.repeat(501) }, /A batch note is up to 500 characters/],
      [{ note: 'one\ntwo' }, /A batch note is one line/],
      [{ briefs: { 'gamma:F-009-T01': 'x' } }, /gamma:F-009-T01 is not in the batch/],
      [{ briefs: { [steps[0]!]: 'b'.repeat(201) } }, /A brief is up to 200 characters/],
      [{ briefs: { [steps[0]!]: 'a\tb' } }, /A brief is one line/],
      [{ briefs: { [steps[0]!]: ' ' } }, /A brief is up to 200 characters/],
    ];
    for (const [opts, why] of bad) assert.throws(() => q.freeze(1, steps, at, opts), why, JSON.stringify(opts));
    assert.equal(q.current(1), null, 'a refused freeze keeps nothing');
    const b = q.freeze(1, steps, at, {
      note: 'harness code: PR, no landing',
      briefs: { [steps[1]!]: 'after item 1; may roll to the next batch' },
    });
    assert.equal(b.note, 'harness code: PR, no landing');
    assert.deepEqual(
      b.steps.map((x) => x.brief ?? null),
      [null, 'after item 1; may roll to the next batch'],
    );
    assert.match(queueBatchText(b, 1), /^Q-01, batch 1: 2 steps, frozen .*\nNote: harness code: PR, no landing\n/);
    assert.match(queueBatchText(b, 1), /2\. \[ \] beta:F-002-T01 · brief: after item 1; may roll to the next batch/);
    // A batch frozen with neither has no note and no brief fields, as before.
    q.progress(1, steps[0]!, { state: 'done', pr: 1 }, at);
    q.progress(1, steps[1]!, { state: 'done', pr: 2 }, at);
    q.sweep(1, 'done', '#3', at);
    q.report(1, REPORT, at);
    const plain = q.freeze(1, ['alpha:F-001-T02'], at);
    assert.equal('note' in plain, false);
    assert.equal('brief' in plain.steps[0]!, false);
    assert.equal(q.current(1, 1)!.note, 'harness code: PR, no landing');
  });

  it('the report is plain text with the four headings, replaced while the batch is the latest, kept once it is closed', () => {
    const q = settled();
    for (const bad of ['', 'r'.repeat(8001), 'Landed: x\nFailed: none\nNext batch: y'])
      assert.throws(() => q.report(1, bad, at), /report/, JSON.stringify(bad.slice(0, 40)));
    assert.throws(() => q.report(1, 'Landed\nFailed\nNext batch', at), /Waiting on the owner/);
    q.report(1, 'landed: a · failed: b · waiting on the owner: c · next batch: d', at);
    q.report(1, REPORT, at);
    assert.equal(q.closing(1)!.report, REPORT);
    assert.equal(q.closing(1)!.written, '2030-01-07T09:00:00.000Z');
    q.sweep(1, 'done', 'sweep PRs alpha#3', at);
    q.freeze(1, ['alpha:F-001-T02'], at);
    // The latest batch is now 2: batch 1's report is kept as written.
    assert.throws(() => q.report(1, REPORT, at), /the report comes after the batch's steps: 1 are open/);
    assert.equal(q.closing(1, 1)!.report, REPORT);
    assert.equal(q.closing(1)!.batch, 2);
  });

  it('one freeze gate: refused without the report or with the sweep open; the owner skips the sweep to override', () => {
    const q = settled();
    assert.throws(() => q.freeze(1, ['alpha:F-001-T02'], at), /batch 1 is not closed: the sweep is open and no report/);
    q.report(1, REPORT, at);
    assert.throws(() => q.freeze(1, ['alpha:F-001-T02'], at), /batch 1 is not closed: the sweep is open/);
    const owner = settled();
    owner.sweep(1, 'skipped', 'owner: sweep later by hand', at);
    assert.throws(() => owner.freeze(1, ['alpha:F-001-T02'], at), /no report/);
    owner.report(1, 'Landed: 1 · Failed: 0 · Waiting on the owner: 0 · Next batch: F-001-T02', at);
    assert.equal(owner.freeze(1, ['alpha:F-001-T02'], at).batch, 2);
    assert.deepEqual(owner.closing(1)!.sweep, 'open');
  });

  it('a database made before the closings reads unchanged, and its open batch is not gated', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE queue_batches(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, ' +
        'PRIMARY KEY(queue, batch));' +
        'CREATE TABLE queue_steps(queue INTEGER NOT NULL, batch INTEGER NOT NULL, position INTEGER NOT NULL, ' +
        'step TEXT NOT NULL, state TEXT NOT NULL, pr INTEGER, note TEXT, updated TEXT, PRIMARY KEY(queue, batch, step));' +
        "INSERT INTO queue_batches VALUES(1, 4, '2030-01-06T09:00:00.000Z');" +
        "INSERT INTO queue_steps VALUES(1, 4, 0, 'alpha:F-001-T01', 'open', NULL, NULL, NULL)",
    );
    const q = new QueueStore(db);
    assert.equal(q.closing(1), null);
    assert.deepEqual(
      q.current(1)!.steps.map((s) => [s.step, s.state]),
      [['alpha:F-001-T01', 'open']],
    );
    q.progress(1, 'alpha:F-001-T01', { state: 'done', pr: 12 }, at);
    assert.equal(q.freeze(1, ['alpha:F-001-T02'], at).batch, 5);
    assert.equal(q.closing(1)!.sweep, 'open');
  });
});

const cliIn =
  (home: string) =>
  (...a: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...a],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );

it('F-185-T01 across the join: nerv queue freezes, shows and takes progress; the JSON is what an agent reads', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-cli-'));
  const cli = cliIn(home);
  try {
    // F-185-T07: the freeze takes the batch note and a brief per step, which the queue file used to hold.
    const refused = await cli('queue', '2', 'freeze', ...steps, '--brief', 'no equals sign');
    assert.match(refused.stderr, /--brief is STEP=TEXT/);
    const frozen = await cli(
      'queue',
      '2',
      'freeze',
      ...steps,
      '--note',
      'harness code: PR, no landing',
      '--brief',
      `${steps[1]}=after item 1`,
    );
    assert.equal(frozen.status, 0, frozen.stderr);
    assert.match(frozen.stdout, /Q-02, batch 1: 2 steps/);
    assert.match(frozen.stdout, /Note: harness code: PR, no landing/);
    assert.match(frozen.stdout, /beta:F-002-T01 · brief: after item 1/);
    const briefed = JSON.parse((await cli('queue', '2', '--json')).stdout) as {
      note: string;
      steps: { brief?: string }[];
    };
    assert.deepEqual(
      [briefed.note, briefed.steps.map((x) => x.brief ?? null)],
      ['harness code: PR, no landing', [null, 'after item 1']],
    );
    assert.equal((await cli('queue', '2', 'done', steps[0]!, '--pr', '12')).status, 0);
    const skipped = await cli('queue', '2', 'skip', steps[1]!);
    assert.notEqual(skipped.status, 0);
    assert.match(skipped.stderr, /a skipped step says why/);
    assert.equal((await cli('queue', '2', 'skip', steps[1]!, '--note', 'waits on a design')).status, 0);
    const shown = await cli('queue', '2');
    assert.match(shown.stdout, /\[x\] alpha:F-001-T01 · #12/);
    assert.match(shown.stdout, /\[skipped\] beta:F-002-T01 · waits on a design/);
    const json = JSON.parse((await cli('queue', '2', '--json')).stdout) as {
      batch: number;
      steps: { state: string }[];
    };
    assert.deepEqual([json.batch, json.steps.map((s) => s.state)], [1, ['done', 'skipped']]);
    assert.match((await cli('queue', 'two')).stderr, /is not a queue: use 1 to 8/);
    // F-185-T05: the closing sweep and the report through the CLI; the batch shows them.
    assert.match(
      (await cli('queue', '2', 'report', '--template')).stdout,
      /Landed[\s\S]*Failed[\s\S]*Waiting on the owner[\s\S]*Next batch/,
    );
    const swept = await cli('queue', '2', 'sweep', 'done', '--note', 'sweep PRs alpha#3');
    assert.equal(swept.status, 0, swept.stderr);
    assert.match(swept.stdout, /Closing sweep: done · sweep PRs alpha#3/);
    const file = join(home, 'report.md');
    writeFileSync(file, REPORT);
    const reported = await cli('queue', '2', 'report', '--file', file);
    assert.equal(reported.status, 0, reported.stderr);
    assert.match(reported.stdout, /Report: Landed: alpha:F-001-T01 #12/);
    const closed = JSON.parse((await cli('queue', '2', '--json')).stdout) as {
      closing: { sweep: string; report: string };
    };
    assert.deepEqual([closed.closing.sweep, closed.closing.report], ['done', REPORT]);
    // F-185-T13 (a deliberate change): a bare sweep prints the proposal; with no gh evidence, the done step stays.
    assert.match(
      (await cli('queue', '2', 'sweep')).stdout,
      /keep implemented alpha:F-001-T01 · #12 · evidence unreadable/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('B-283-T02 queues that ran', () => {
  it('averages the queues that ran each day of the 14 days; a day counts at least one; earlier days from the file', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const day = (d: string) => new Date(`2030-01-${d}T10:00:00Z`);
    q.freeze(1, ['alpha:F-001-T01'], day('05'));
    q.freeze(2, ['beta:F-002-T01'], day('05'));
    q.progress(1, 'alpha:F-001-T01', { state: 'done' }, day('06'));
    // 25 Dec to 4 Jan before the history: one each (11); 5 Jan two; 6 Jan one; 7 Jan none, counted one: 15 / 14.
    assert.equal(q.queuesRan(at), 1.1);
    // No history yet: the evening queue file's days (7 and 8 Dec 2026 ran two queues), one on every other day.
    assert.equal(new QueueStore(new DatabaseSync(':memory:')).queuesRan(new Date('2026-12-09T20:00:00Z')), 1.1);
    assert.equal(new QueueStore(new DatabaseSync(':memory:')).queuesRan(new Date('2026-12-30T20:00:00Z')), 1);
  });

  it("F-181-T07: is served: GET /api/live-index/queue-batches, each queue's latest batch for the batch river", async () => {
    const store = new Store(':memory:');
    store.queues().freeze(2, steps, at);
    store.queues().progress(2, 'alpha:F-001-T01', { state: 'done', pr: 7 }, at);
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const get = (q = '') =>
        fetch(origin + '/api/live-index/queue-batches' + q, { headers: { authorization: 'Bearer ' + token } });
      const r = await get();
      assert.equal(r.status, 200);
      const body = (await r.json()) as { batches: { queue: number; steps: { step: string; state: string }[] }[] };
      assert.deepEqual(
        body.batches.map((b) => [b.queue, b.steps.map((s) => [s.step, s.state])]),
        [
          [
            2,
            [
              ['alpha:F-001-T01', 'done'],
              ['beta:F-002-T01', 'open'],
            ],
          ],
        ],
      );
      assert.equal((await get('?queue=1')).status, 400);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });

  it('is served: GET /api/live-index/queues-ran', async () => {
    const store = new Store(':memory:');
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const r = await fetch(origin + '/api/live-index/queues-ran', { headers: { authorization: 'Bearer ' + token } });
      assert.equal(r.status, 200);
      const body = (await r.json()) as { average: number };
      assert.ok(body.average >= 1, JSON.stringify(body));
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

// B-368-T02 (owner 2026-12-13, "i think i still dont see situation real time"): an agent outside NERV's runner (the
// main session's Claude Code agents) says when it starts, advances and ends a step of its queue's batch, so the
// River's queue head names its runner and its current step runs now. Checked input; invalid input refused.
describe("B-368-T02 a queue's agent outside NERV's runner", () => {
  it('starts on a step of the batch, advances to the next, ends; a new batch has none; bad input is refused', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.throws(() => q.start(1, steps[0]!, 'claude', at), /Q-01 has no batch/);
    q.freeze(1, steps, at);
    assert.throws(() => q.start(1, 'alpha:F-009-T01', 'claude', at), /is not in Q-01's batch/);
    assert.throws(() => q.start(1, steps[0]!, 'someone', at), /runner is one of claude, claude-sdk, antigravity/);
    assert.equal(q.served()[0]!.agent, null);
    q.start(1, steps[0]!, 'claude', at);
    assert.deepEqual(q.served()[0]!.agent, { runner: 'claude', step: steps[0], since: at.toISOString(), ended: null });
    const later = new Date(at.getTime() + 60_000);
    q.progress(1, steps[0]!, { state: 'done', pr: 12 }, later);
    q.start(1, steps[1]!, 'claude', later);
    assert.deepEqual(q.served()[0]!.agent, {
      runner: 'claude',
      step: steps[1],
      since: later.toISOString(),
      ended: null,
    });
    q.end(1, later);
    assert.deepEqual(q.served()[0]!.agent?.ended, later.toISOString());
    assert.throws(() => new QueueStore(new DatabaseSync(':memory:')).end(1, at), /Q-01 has no batch/);
    q.progress(1, steps[1]!, { state: 'done', pr: 13 }, later);
    q.sweep(1, 'done', 'sweep PRs alpha#3', later);
    q.report(1, REPORT, later);
    q.freeze(1, ['alpha:F-001-T02'], later);
    assert.equal(q.served()[0]!.agent, null);
  });

  it('across the join: nerv queue N start|end through the CLI, then GET /api/live-index/queue-batches serves the agent', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-agent-'));
    const cli = cliIn(home);
    try {
      assert.equal((await cli('queue', '2', 'freeze', ...steps)).status, 0);
      const started = await cli('queue', '2', 'start', steps[0]!, '--runner', 'claude');
      assert.equal(started.status, 0, started.stderr);
      assert.match(started.stdout, /Agent: claude on alpha:F-001-T01 since /);
      assert.match((await cli('queue', '2', 'start', steps[0]!)).stderr, /Usage: queue N/);
      const store = new Store(databasePath(home));
      const token = 'a'.repeat(32);
      const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
      const agent = async () =>
        (
          (await (
            await fetch(origin + '/api/live-index/queue-batches', { headers: { authorization: 'Bearer ' + token } })
          ).json()) as { batches: { agent: { runner: string; step: string; ended: string | null } | null }[] }
        ).batches[0]!.agent;
      try {
        assert.deepEqual(
          [(await agent())?.runner, (await agent())?.step, (await agent())?.ended],
          ['claude', steps[0], null],
        );
        assert.equal((await cli('queue', '2', 'end')).status, 0);
        assert.notEqual((await agent())?.ended, null);
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('F-181-T31 the past batches for the River', () => {
  const t = (h: number) => new Date(at.getTime() + h * 3_600_000);
  const settled = (q: QueueStore, queue: number, list: string[], from: number) => {
    q.freeze(queue, list, t(from));
    list.forEach((s, i) => q.progress(queue, s, { state: 'done', pr: 20 + i }, t(from + 1)));
    q.sweep(queue, 'done', 'sweep PRs alpha#30', t(from + 2));
    q.report(queue, REPORT, t(from + 3));
  };

  it('lists the batches before each queue latest that ended in the last day, oldest first, with when they ended', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    settled(q, 1, ['alpha:F-001-T01'], 0);
    settled(q, 2, ['alpha:F-002-T01', 'alpha:F-002-T02'], 30);
    q.freeze(1, ['alpha:F-001-T02'], t(31));
    q.freeze(2, ['alpha:F-002-T03'], t(34));
    // Queue 1's first batch ended 31 h before: out of the day; queue 2's ended at 33 h; each latest batch is not past.
    assert.deepEqual(q.past(t(35)), [
      {
        queue: 2,
        batch: 1,
        frozen: t(30).toISOString(),
        ended: t(33).toISOString(),
        steps: [
          { step: 'alpha:F-002-T01', state: 'done', pr: 20, note: null, updated: t(31).toISOString() },
          { step: 'alpha:F-002-T02', state: 'done', pr: 21, note: null, updated: t(31).toISOString() },
        ],
      },
    ]);
    assert.deepEqual(
      q.past(t(35), 2).map((b) => [b.queue, b.batch, b.ended]),
      [
        [1, 1, t(3).toISOString()],
        [2, 1, t(33).toISOString()],
      ],
    );
    assert.deepEqual(new QueueStore(new DatabaseSync(':memory:')).past(t(35)), []);
  });

  it('is served with the latest batches: GET /api/live-index/queue-batches answers past too', async () => {
    const store = new Store(':memory:');
    const now = new Date();
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const q = store.queues();
    q.freeze(1, ['alpha:F-001-T01'], ago(5));
    q.progress(1, 'alpha:F-001-T01', { state: 'done', pr: 12 }, ago(4));
    q.sweep(1, 'done', 'sweep PRs alpha#13', ago(3));
    q.report(1, REPORT, ago(3));
    q.freeze(1, ['alpha:F-001-T02'], ago(2));
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const r = await fetch(origin + '/api/live-index/queue-batches', {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(r.status, 200);
      const body = (await r.json()) as {
        batches: { batch: number }[];
        past: { queue: number; batch: number; ended: string; steps: { step: string; pr: number | null }[] }[];
      };
      assert.deepEqual(
        body.batches.map((b) => b.batch),
        [2],
      );
      assert.deepEqual(
        body.past.map((b) => [b.queue, b.batch, b.ended, b.steps.map((s) => [s.step, s.pr])]),
        [[1, 1, ago(3).toISOString(), [['alpha:F-001-T01', 12]]]],
      );
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });

  it('F-239-T02: says how many coding jobs the owner lets run in one repository, for a new queue', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-batches-'));
    const store = new Store(':memory:', undefined, { home });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const said = async (config: object) => {
      const all = { port: 4317, language: 'en', timeZone: 'Europe/Rome', ...config };
      writeFileSync(join(home, 'config.json'), JSON.stringify(all));
      const r = await fetch(origin + '/api/live-index/queue-batches', {
        headers: { authorization: 'Bearer ' + token },
      });
      return ((await r.json()) as { jobsPerRepo?: number }).jobsPerRepo;
    };
    try {
      assert.equal(await said({ codingJobsPerRepo: 2 }), 2);
      assert.equal(await said({}), undefined);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('F-185-T19 the steps skipped twice', () => {
  it('names a step its queue skipped in two batches in a row, with the later reason, until a later batch takes it', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.deepEqual(q.skippedTwice(), []);
    const close = () => {
      q.sweep(1, 'skipped', 'nothing landed', at);
      q.report(1, REPORT, at);
    };
    q.freeze(1, steps, at);
    q.progress(1, steps[0]!, { state: 'skipped', note: 'waits on a design' }, at);
    q.progress(1, steps[1]!, { state: 'skipped', note: 'flaky test' }, at);
    close();
    q.freeze(1, steps, at);
    q.progress(1, steps[0]!, { state: 'skipped', note: 'needs a decision' }, at);
    q.progress(1, steps[1]!, { state: 'done', pr: 4 }, at);
    assert.deepEqual(q.skippedTwice(), [{ queue: 1, batch: 2, step: steps[0], reason: 'needs a decision' }]);
    close();
    // Another queue's step skipped once is not named; a later batch that takes the step again clears it.
    q.freeze(2, ['gamma:F-003-T01'], at);
    q.progress(2, 'gamma:F-003-T01', { state: 'skipped', note: 'later' }, at);
    assert.equal(q.skippedTwice().length, 1);
    q.freeze(1, [steps[0]!], at);
    assert.deepEqual(q.skippedTwice(), []);
  });

  it('is served with the batches: GET /api/live-index/queue-batches answers skippedTwice too', async () => {
    const store = new Store(':memory:');
    const q = store.queues();
    q.freeze(1, [steps[0]!], at);
    q.progress(1, steps[0]!, { state: 'skipped', note: 'waits on a design' }, at);
    q.sweep(1, 'skipped', 'nothing landed', at);
    q.report(1, REPORT, at);
    q.freeze(1, [steps[0]!], at);
    q.progress(1, steps[0]!, { state: 'skipped', note: 'needs a decision' }, at);
    const server = makeServer(store, 'k'.repeat(32), { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    try {
      const { port } = server.address() as import('node:net').AddressInfo;
      const r = await fetch(`http://127.0.0.1:${port}/api/live-index/queue-batches`, {
        headers: { authorization: 'Bearer ' + 'k'.repeat(32) },
      });
      assert.equal(r.status, 200);
      const body = (await r.json()) as { skippedTwice: unknown };
      assert.deepEqual(body.skippedTwice, [{ queue: 1, batch: 2, step: steps[0], reason: 'needs a decision' }]);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
