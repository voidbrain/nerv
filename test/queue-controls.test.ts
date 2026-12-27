// F-164-T93: Pause, Stop and Resume stored per queue (with Pause all), the one source every page reads; served at
// /api/queues/controls; and obeyed across the join: the supervisor's Stop reaches the nervous side's running job
// (queue.stopJob), whose end is cancelled with its worktree kept, and Resume starts that step again. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { heldElsewhere, riverPlan, servedLanes } from '../src/batch-river.ts';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { closeBatch } from '../src/queue-close.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { sweepProposal } from '../src/queue-sweep.ts';
import { QueueStore, type QueueControlRow } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { makeServer } from '../src/server.ts';
import { ownerSession } from './fixtures/owner-session.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const AT = new Date('2030-01-08T09:00:00.000Z');

describe('F-164-T93 queue controls in the store', () => {
  it('Pause, Stop and Resume one queue; a Pause never softens a Stop', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.equal(q.control(1), null);
    q.setControl(1, 'paused', AT);
    assert.equal(q.control(1), 'paused');
    q.setControl(1, 'stopped', AT);
    q.setControl(1, 'paused', AT);
    assert.equal(q.control(1), 'stopped');
    q.setControl(1, null);
    assert.equal(q.control(1), null);
    assert.deepEqual(q.controls(), []);
  });

  it('Pause all pauses every queue not already stopped; Resume all clears them and says which were held', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.setControl(3, 'stopped', AT);
    q.pauseAll(AT);
    const rows = q.controls();
    assert.equal(rows.length, 8);
    assert.deepEqual(
      rows.filter((r) => r.control === 'stopped').map((r) => r.queue),
      [3],
    );
    assert.deepEqual(q.resumeAll(), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(q.controls(), []);
  });

  // F-185-T43, owner 2026-12-26: "put this in another queue and close this, without losing or parking its steps".
  it('Remove frees the open steps for another queue; back, it does not take again what that queue took', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [1, 2].map((n) => ({
      id: `alpha:B-00${n}-T01`,
      repo: 'alpha',
      kind: 'step',
      title: `Step ${n}`,
      status: 'planned',
      dependsOn: [],
      blockedBy: [],
      prs: [],
    })) as unknown as WorkGraphNode[];
    const ids = nodes.map((n) => n.id);
    q.freeze(1, ids, AT);
    assert.deepEqual([...q.heldSteps(nodes, AT).taken].sort(), ids);
    q.remove(1, AT);
    assert.deepEqual(q.controls(), [{ queue: 1, control: 'stopped', since: AT.toISOString(), removed: true }]);
    assert.deepEqual([...q.heldSteps(nodes, AT).taken], [], 'free for every other queue');
    q.freeze(2, [ids[0]!], AT);
    // Pause all and a Stop leave it removed; Resume all does not bring it back.
    q.pauseAll(AT);
    q.setControl(1, 'stopped', AT);
    assert.ok(!q.resumeAll().includes(1));
    assert.deepEqual(
      q.controls().map((c) => [c.queue, c.removed]),
      [[1, true]],
    );
    q.setControl(1, null);
    assert.deepEqual(q.controls(), []);
    assert.ok(q.heldSteps(nodes, AT, { queue: 1, last: q.current(1) }).taken.has(ids[0]!), 'queue 2 has it');
    assert.ok(!q.heldSteps(nodes, AT, { queue: 1, last: q.current(1) }).taken.has(ids[1]!));
  });

  it('refuses to remove a queue whose job runs', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    Object.assign(q.grants, { running: () => ({ queue: 1 }) });
    assert.throws(() => q.remove(1, AT), /has a job running: stop it first/);
    assert.deepEqual(q.controls(), []);
  });

  it('refuses a queue outside 1 to 8 and an unknown control', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.throws(() => q.setControl(0, 'paused'), /A queue is a whole number from 1 to 8/);
    assert.throws(() => q.setControl(9, null), /A queue is a whole number from 1 to 8/);
    assert.throws(() => q.setControl(1, 'halted' as 'paused'), /A queue control is paused or stopped/);
    assert.deepEqual(q.controls(), []);
  });
});

describe('F-164-T93 /api/queues/controls', () => {
  it('GET lists the controls; POST takes a queue or "all" and pause, stop or resume; anything else is refused', async () => {
    const store = new Store(':memory:');
    const calls: [number | 'all', string][] = [];
    const rows: QueueControlRow[] = [{ queue: 1, control: 'paused', since: AT.toISOString() }];
    Object.assign(store, {
      queueControls: () => rows,
      // F-213-T06: the GET also lists each queue's claude-sdk spend, for the queue card's cap line.
      queueSpend: () => [{ queue: 1, usd: 1.5 }],
      // F-268-T03: and the API credit's limits in force, so a missing setting is seen.
      creditLimits: () => ({ jobUsd: 1, dayUsd: 5 }),
      queueControl: async (queue: number | 'all', action: string) => {
        calls.push([queue, action]);
        return rows;
      },
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, body?: unknown, auth: string | false = token) => {
      const r = await fetch(origin + '/api/queues/controls', {
        method,
        headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as unknown };
    };
    try {
      assert.deepEqual((await call('GET')).json, {
        controls: rows,
        spend: [{ queue: 1, usd: 1.5 }],
        credit: { jobUsd: 1, dayUsd: 5 },
      });
      assert.deepEqual((await call('POST', { queue: 2, action: 'stop' })).json, { controls: rows });
      assert.equal((await call('POST', { queue: 'all', action: 'pause' })).status, 200);
      for (const bad of [
        { queue: 0, action: 'pause' },
        { queue: 9, action: 'stop' },
        [],
        null,
        { queue: 2, action: 'halt' },
        { queue: '2', action: 'pause' },
        { queue: 2 },
        { queue: 2, action: 'pause', extra: true },
      ])
        assert.equal((await call('POST', bad)).status, 400, JSON.stringify(bad));
      assert.equal((await call('POST', { queue: 2, action: 'pause' }, false)).status, 401);
      const notJson = await fetch(origin + '/api/queues/controls', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: '{queue: 1',
      });
      assert.equal(notJson.status, 400);
      // Review of #2530: a queue's approval outlives Pause and Stop, so Resume starts work with no card: the owner's
      // page or phone, never the admin token.
      for (const queue of [2, 'all']) {
        const refused = await call('POST', { queue, action: 'resume' });
        assert.equal(refused.status, 403);
        assert.match((refused.json as { error: string }).error, /press Resume on the page or the phone/);
      }
      assert.equal((await call('POST', { queue: 2, action: 'remove' })).status, 403);
      const session = await ownerSession(origin, token);
      assert.equal((await call('POST', { queue: 2, action: 'resume' }, session)).status, 200);
      assert.equal((await call('POST', { queue: 2, action: 'remove' }, session)).status, 200);
      assert.deepEqual(calls, [
        [2, 'stop'],
        ['all', 'pause'],
        [2, 'resume'],
        [2, 'remove'],
      ]);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

// F-251-T01: a Stop gives back the steps no job started; the stopped job's step stays with the queue.
describe('F-251-T01 Stop releases the unstarted batch steps', () => {
  const nodes = [1, 2, 3].map((n) => ({
    id: `alpha:F-00${n}-T01`,
    repo: 'alpha',
    kind: 'step',
    title: `Step ${n}`,
    status: 'planned',
    dependsOn: [],
    blockedBy: [],
    prs: [],
  })) as unknown as WorkGraphNode[];
  const ids = nodes.map((n) => n.id);
  const build = () => {
    const db = new DatabaseSync(':memory:');
    const q = new QueueStore(db);
    const supervisor = new QueueSupervisor({
      db,
      settings: () => ({ queues: 2 }),
      nodes: async () => nodes,
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async () => ({ outcome: 'approval', reason: '' }),
      now: () => AT,
    } as unknown as ConstructorParameters<typeof QueueSupervisor>[0]);
    return { q, supervisor };
  };

  it('Stop frees the steps no job started; the running job step stays and Resume never runs a freed one', () => {
    const { q, supervisor } = build();
    q.freeze(1, ids, AT);
    q.grants.claimJob({ queue: 1, batch: 1, step: ids[0]!, runner: 'claude', model: 'default', round: 1 });
    supervisor.setControl(1, 'stop');
    assert.deepEqual(
      q.current(1)!.steps.map((s) => s.state),
      ['open', 'skipped', 'skipped'],
    );
    assert.deepEqual([...q.heldSteps(nodes, AT).taken], [ids[0]!], 'only the stopped job step is held');
    q.freeze(2, [ids[1]!, ids[2]!], AT);
    supervisor.setControl(1, 'resume');
    assert.deepEqual(
      [...q.heldSteps(nodes, AT, { queue: 2 }).taken].sort(),
      ids.slice(0, 1),
      'free again after Resume',
    );
    assert.deepEqual(
      q
        .current(1)!
        .steps.filter((s) => s.state === 'open')
        .map((s) => s.step),
      [ids[0]],
    );
  });

  it('a step whose job is over stays too: it may wait for its limit, its PR or its next try', () => {
    for (const end of [
      ['failed', { cause: 'session-resume', resetAt: '2099-01-01T00:00:00.000Z' }],
      ['failed', { cause: 'crash' }],
      ['ended', {}],
    ] as const) {
      const { q, supervisor } = build();
      q.freeze(1, ids, AT);
      const job = q.grants.claimJob({
        queue: 1,
        batch: 1,
        step: ids[0]!,
        runner: 'claude',
        model: 'default',
        round: 1,
      });
      q.grants.endJob(job, end[0], null, AT, end[1]);
      supervisor.setControl(1, 'stop');
      assert.deepEqual(
        q.current(1)!.steps.map((s) => s.state),
        ['open', 'skipped', 'skipped'],
        JSON.stringify(end),
      );
      assert.throws(() => q.freeze(2, [ids[0]!], AT));
    }
  });

  it('a batch an agent outside NERV works on stays whole', () => {
    const { q, supervisor } = build();
    q.freeze(1, ids, AT);
    q.start(1, ids[1]!, 'claude', AT);
    supervisor.setControl(1, 'stop');
    assert.ok(q.current(1)!.steps.every((s) => s.state === 'open'));
    supervisor.setControl(1, 'resume');
    q.end(1, AT);
    supervisor.setControl(1, 'stop');
    assert.deepEqual(
      q.current(1)!.steps.map((s) => s.state),
      ['skipped', 'open', 'skipped'],
      'once it ended, only its last step stays',
    );
  });

  it('after Resume the River holds a released step for no queue', () => {
    const { q, supervisor } = build();
    q.freeze(1, ids, AT);
    q.grants.claimJob({ queue: 1, batch: 1, step: ids[0]!, runner: 'claude', model: 'default', round: 1 });
    supervisor.setControl(1, 'stop');
    supervisor.setControl(1, 'resume');
    // Above the number, so the queue freezes nothing more and the River names what it still holds.
    assert.deepEqual([...heldElsewhere(new Map([[1, q.current(1)!.steps]]), 0, [])], [[ids[0], 1]]);
  });

  for (const where of ['store', 'River'])
    it(`two Stops in a row are no two skips: the queue carries the steps again (${where})`, () => {
      const inStore = where === 'store';
      const { q, supervisor } = build();
      const free = {
        state: 'available',
        block: null,
        agentHours: 1,
        estimate: 1,
        placement: null,
        areas: [],
        area: 'misc',
      };
      const open = nodes.map((n) => ({ ...n, ...free })) as unknown as WorkGraphNode[];
      const report = '## Landed\nNone.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nNone.\n';
      const close = () => {
        q.report(1, report);
        q.sweep(1, 'skipped', 'nothing to close', AT);
      };
      const freeze = () => q.next(1, open, AT).batch!.steps.map((s) => s.step);
      const river = (batch: number) => {
        const past = q
          .served()
          .filter((b) => b.batch > 1)
          .map((b) => ({
            queue: 1,
            batch: b.batch - 1,
            ended: AT.toISOString(),
            steps: q.current(1, b.batch - 1)!.steps,
          }));
        const { open: running, closed } = servedLanes(q.served(), past);
        const plan = riverPlan(open, { queues: 1, current: new Map(running.map((b) => [b.queue, b.steps])), closed });
        return { before: closed.get(1)!.before, next: plan[0]!.steps.map((s) => s.id), batch };
      };
      for (const batch of [1, 2]) {
        if (batch === 1) q.freeze(1, ids, AT);
        supervisor.setControl(1, 'stop');
        supervisor.setControl(1, 'resume');
        close();
        if (inStore) assert.deepEqual(q.skippedTwice(), []);
        else assert.deepEqual(river(batch), { before: [], next: ids, batch });
        assert.deepEqual(freeze(), ids, `carried from batch ${batch}`);
      }
      // One real skip beside a Stop, on either side, is one skip; two real ones hold the step as before.
      const skip = (note: string) => {
        q.progress(1, ids[0]!, { state: 'skipped', note }, AT);
        // B-445-T01: its estimate changes, so the skip alone does not hold it.
        open[0]!.agentHours! += 0.1;
      };
      skip('the checks failed');
      assert.deepEqual(q.skippedTwice(), [], 'a Stop, then a skip');
      supervisor.setControl(1, 'stop');
      supervisor.setControl(1, 'resume');
      close();
      assert.deepEqual(freeze(), ids);
      supervisor.setControl(1, 'stop');
      supervisor.setControl(1, 'resume');
      assert.deepEqual(q.skippedTwice(), [], 'a skip, then a Stop');
      close();
      for (const note of ['the checks failed', 'they failed again']) {
        assert.ok(freeze().includes(ids[0]!));
        skip(note);
        supervisor.setControl(1, 'stop');
        supervisor.setControl(1, 'resume');
        close();
      }
      assert.deepEqual(
        q.skippedTwice().map((s) => [s.step, s.reason]),
        [[ids[0], 'they failed again']],
      );
      if (!inStore) assert.deepEqual(river(6), { before: [ids[0]], next: ids.slice(1), batch: 6 });
      assert.deepEqual(freeze(), ids.slice(1));
    });

  it('the report of a closed batch lists a released step neither as failed nor as waiting on the owner', () => {
    const { q, supervisor } = build();
    q.freeze(1, ids, AT);
    supervisor.setControl(1, 'stop');
    const b = q.current(1)!;
    const { report } = closeBatch(b, sweepProposal(b, new Map()), new Map(), []);
    assert.match(report, /3 steps given back by a Stop/);
    assert.match(report, /## Failed\n- none\n\n## Waiting on the owner\n- none/);
  });

  it('Pause keeps every step of the batch', () => {
    const { q, supervisor } = build();
    q.freeze(1, ids, AT);
    supervisor.setControl(1, 'pause');
    assert.ok(q.current(1)!.steps.every((s) => s.state === 'open'));
    assert.deepEqual([...q.heldSteps(nodes, AT).taken].sort(), ids);
  });
});

// codingRepos takes only POSIX absolute paths (src/config.ts), so coding jobs, and this join, run on macOS and Linux.
describe('F-164-T93 Stop and Resume across the join', { skip: process.platform === 'win32' }, () => {
  it('Stop reaches the running job through queue.stopJob; Resume starts its step again on the same card', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-controls-'));
    roots.push(home);
    const repo = join(home, 'repos', 'alpha');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      }),
    );
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    try {
      // The first run waits until it is stopped; the second finishes.
      let runs = 0;
      store.codingAgentRunner = (): CodingJobAgentRunner => (_worktree, _prompt, signal) => {
        runs++;
        if (runs > 1) return Promise.resolve({ testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 });
        return new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('aborted'))));
      };
      store.forecastSettings().save({ queues: 1 });
      const q = store.queues();
      const step = 'alpha:F-001-T01';
      q.freeze(1, [step]);
      const node = { id: step, repo: 'alpha', stepId: 'F-001-T01', kind: 'step', state: 'available', dependsOn: [] };
      const sortieId = store.ledger.openSortie('owner', 'Queue A', 'trusted');
      const supervisor = new QueueSupervisor({
        db: store.db,
        settings: () => ({ queues: 1 }),
        nodes: async () => [node as unknown as WorkGraphNode],
        repos: () => ['alpha'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => 'en',
        note: () => undefined,
        approval: (id) =>
          (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
            { decision: string | null; expires: string } | undefined) ?? null,
        act: async (action) => {
          const res = store.runAction(sortieId, { tool: action.tool, args: action.args, stage: 'production' });
          return { outcome: 'approval', reason: '', ...(res.approvalId ? { approvalId: res.approvalId } : {}) };
        },
        // The nervous RPCs, called in place.
        startStep: async (params) => store.queueStartStep(params),
        stopJob: async (queue) => store.queueStopJob(queue),
      });
      await supervisor.tick();
      const approval = q.grants.get(1, 1)!.approval!;
      assert.equal(store.decide(approval, 'approve', 'owner').error, undefined);
      await supervisor.tick();
      const first = q.grants.running(1)!;
      assert.equal(first.step, step);
      // B-436-T02: the job reaches its agent after its git calls, asynchronous child processes; Stop comes once it runs.
      for (const end = Date.now() + 10_000; runs < 1 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));

      await supervisor.control(1, 'stop');
      await store.codingJobs!.settled(first.jobId);
      const stopped = q.grants.jobs(1, 1)[0]!;
      assert.deepEqual([stopped.state, stopped.cause], ['failed', 'cancelled']);
      assert.ok(stopped.stopped, 'the job row says the queue stopped it');
      assert.match(String(stopped.reason), /worktree preserved/);
      await supervisor.tick();
      assert.equal(q.grants.jobs(1, 1).length, 1, 'a stopped queue starts nothing');
      assert.equal(supervisor.status()[0]!.state, 'paused');

      // review #1792: a Stop of a job that already ended, or never ran here, stops and marks nothing.
      const ghost = q.grants.claimJob({ queue: 2, batch: 1, step, runner: 'claude', model: 'default', round: 1 });
      assert.equal(store.queueStopJob(2), null);
      assert.equal(q.grants.running(2)!.stopped, null);
      q.grants.endJob(ghost, 'ended', null);

      await supervisor.control(1, 'resume');
      const again = q.grants.jobs(1, 1)[1]!;
      assert.equal(again.step, step);
      await store.codingJobs!.settled(again.jobId);
      assert.deepEqual(
        q.grants.jobs(1, 1).map((j) => j.state),
        ['failed', 'ended'],
      );
    } finally {
      store.close();
    }
  });
});
