// B-602-T02: a queue added again kept a batch from before, three steps skipped and two finished elsewhere: approved, it
// started nothing, froze nothing and gave no reason. It closes that batch, freezes the next one and starts under its own
// approval; while something still holds the old batch it stays, with the reason. The real store, ledger and Save, with
// the job starts faked. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { EvaJobs } from '../src/eva-jobs.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { SETTING_CHANGED } from '../src/rpc.ts';
import { startQueueStep, type StartStepParams } from '../src/queue-start.ts';
import { jobsLeft, queueTerms, type PressedSave } from '../src/queue-setting.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { TakenUnread, type TakenSteps } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';

const id = (n: number) => `alpha:F-001-T0${n}`;
const node = (n: number, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: id(n),
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    kind: 'step',
    title: `Invented step ${n}`,
    lane: 'agent',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: n,
    prs: [],
    claim: null,
    block: null,
    ownerKind: null,
    ...extra,
  }) as unknown as WorkGraphNode;
const NOW = new Date('2030-01-08T09:00:00.000Z');
const LATER = '2030-01-09T09:00:00.000Z';

const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((end) => end()));

/** Queue 5 with its batch from before: T01 to T03 skipped, T04 implemented and T05 closed elsewhere, T06 and T07 to do. */
function queue(change: Record<number, Partial<WorkGraphNode>> = {}, deps: Partial<QueueSupervisorDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-old-batch-'));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const finished: Record<number, Partial<WorkGraphNode>> = {
    4: { status: 'implemented', remainingHours: 0 },
    5: { state: 'done', status: 'closed', remainingHours: 0 },
  };
  const nodes = [1, 2, 3, 4, 5, 6, 7].map((n) => node(n, { ...finished[n], ...change[n] }));
  const starts: StartStepParams[] = [];
  const cancelled: string[] = [];
  const queues = store.queues();
  queues.freeze(5, [1, 2, 3, 4, 5].map(id), new Date('2030-01-05T09:00:00.000Z'));
  for (const n of [1, 2, 3]) queues.progress(5, id(n), { state: 'skipped', note: 'waits on a design' }, NOW, nodes);
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (a) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(a) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async () => assert.fail('no card is made'),
    cancelCard: async (a) => cancelled.push(a),
    // The nervous side's own checks (the grant, its steps, the batch); only the job itself is faked.
    startStep: async (p) => {
      const start = () => ({ jobId: `job-${starts.push(p)}` });
      return startQueueStep({ db: store.db, grants: queues.grants, queues, count: 5, start }, p);
    },
    coverBatch: async (p) => store.queueCoverBatch(p),
    // As the runtime's queueNext: the freeze is given the jobs the queue has left.
    next: async (q) => {
      const terms = queueTerms(
        store.forecastSettings().get(),
        q,
        NOW,
        { runner: 'claude', model: 'default' },
        undefined,
      );
      const left = jobsLeft(terms, queues.grants, q, NOW);
      return queues.next(q, nodes, NOW, undefined, [], undefined, undefined, undefined, false, left);
    },
    now: () => NOW,
    ...deps,
  });
  return {
    store,
    queues,
    nodes,
    starts,
    cancelled,
    supervisor,
    /** The owner adds queue 5 with a limit of one job, and Saves. */
    save: (
      steps = 1,
      drawn: PressedSave[] = [{ queue: 5, grant: queues.grants.standing(5)?.id ?? null, agent: 'claude' }],
    ) => {
      const { queues: n = 0, runs = [], ...rest } = store.forecastSettings().get();
      const run = { runner: 'claude' as const, model: 'default', start: 'now' as const, until: { steps } };
      store.saveQueueSetting(
        {
          queues: 5,
          runs: [run],
          seen: { ...rest, ...(n ? { queues: n } : {}), ...(runs.length ? { runs } : {}) },
          save: drawn,
        },
        'page',
      );
    },
    batch: () => queues.current(5)!,
    status: () => supervisor.status().find((s) => s.queue === 5)!,
  };
}
type Queue = ReturnType<typeof queue>;

/** The old batch is as it was, nothing started, and the queue says why. */
const held = (h: Queue, why: RegExp) => {
  assert.equal(h.batch().batch, 1);
  assert.deepEqual(
    h.batch().steps.map((s) => s.state),
    ['skipped', 'skipped', 'skipped', 'open', 'open'],
  );
  assert.equal(h.starts.length, 0);
  assert.match(h.status().wait ?? 'no reason', why);
  assert.ok(h.status().causes.length, 'with its cause');
};

describe('B-602-T02 a batch from before, finished elsewhere', () => {
  it('closes, the next one freezes and one job starts, under the approval of the Save', async () => {
    const h = queue();
    h.save();
    await h.supervisor.tick();
    assert.equal(h.batch().batch, 2);
    assert.deepEqual(
      h.batch().steps.map((s) => s.step),
      [id(6)],
      'the limit of one job freezes one step',
    );
    const old = h.queues.current(5, 1)!;
    assert.deepEqual(
      old.steps.map((s) => s.state),
      ['skipped', 'skipped', 'skipped', 'done', 'done'],
    );
    assert.match(old.steps[3]!.note!, /finished outside this queue: implemented/);
    assert.match(old.steps[4]!.note!, /finished outside this queue: closed/);
    assert.equal(h.queues.closing(5, 1)!.sweep, 'skipped');
    assert.deepEqual(
      h.starts.map((s) => [s.batch, s.step]),
      [[2, id(6)]],
    );
    // One job was asked for: when it ends, no other starts.
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    h.queues.progress(5, id(6), { state: 'done', pr: 9 }, NOW, h.nodes);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.equal(h.batch().batch, 2, 'and nothing more freezes');
    assert.deepEqual(h.status().causes, ['approval-limit']);
    assert.ok(h.status().wait);
    assert.match(h.queues.closing(5, 2)!.report!, /jobs are used up/);
    // Passes later nothing has changed; a new Save goes on at once, with one job more.
    const closed = h.queues.closing(5, 2)!.updated;
    await h.supervisor.tick();
    assert.equal(h.queues.closing(5, 2)!.updated, closed);
    h.save();
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => [s.batch, s.step]),
      [
        [2, id(6)],
        [3, id(7)],
      ],
    );
  });

  it('with no Save the new batch waits for one, and says so', async () => {
    const h = queue();
    h.store.forecastSettings().save({ queues: 5 });
    await h.supervisor.tick();
    assert.equal(h.batch().batch, 2);
    assert.equal(h.starts.length, 0);
    assert.deepEqual(h.status().causes, ['needs-save']);
  });

  for (const state of ['approved', 'proposed'] as const)
    it(`the old batch's own ${state} card never counts for the new one`, async () => {
      const h = queue();
      h.store.forecastSettings().save({ queues: 5 });
      const old = h.batch();
      const card = [4, 5].map((n) => ({ step: id(n), repo: 'alpha', runner: 'claude' as const, model: 'default' }));
      const g = h.queues.grants.propose(5, 1, old.frozen, card, NOW)!;
      h.queues.grants.setApproval(5, 1, g.round, 'old-card');
      if (state === 'approved') assert.ok(h.queues.grants.approve(5, 1, 'old-card', NOW));
      // The card still waits: the ledger says so to the supervisor.
      const deps = { approval: () => ({ decision: null, expires: LATER }) };
      if (state === 'proposed') Object.assign((h.supervisor as unknown as { deps: object }).deps, deps);
      await h.supervisor.tick();
      assert.equal(h.batch().batch, 2);
      assert.equal(h.starts.length, 0);
      assert.equal(h.queues.grants.get(5, 2), null, 'the new batch has no approval');
      assert.equal(h.queues.grants.get(5, 1)!.state, state === 'approved' ? 'ended' : 'refused');
      assert.equal(h.queues.grants.approve(5, 1, 'old-card', NOW), false, 'approved late, the old card does nothing');
      assert.deepEqual(h.cancelled, state === 'approved' ? [] : ['old-card']);
    });

  for (const control of ['paused', 'stopped'] as const)
    // B-622 (changed on purpose, owner 2026-12-26: "when i pause a queue it should complete or handover the finished
    // step"): it was left with its finished steps open for ever.
    it(`B-622 a ${control} queue completes its finished steps and closes that batch, and starts nothing`, async () => {
      const h = queue();
      h.save();
      h.queues.setControl(5, control, NOW);
      await h.supervisor.tick();
      assert.equal(h.batch().batch, 1, 'no next batch');
      assert.deepEqual(
        h.batch().steps.map((s) => s.state),
        ['skipped', 'skipped', 'skipped', 'done', 'done'],
      );
      assert.ok(h.queues.closing(5, 1)!.report, 'its batch is closed');
      assert.equal(h.starts.length, 0);
      assert.match(h.status().wait!, /paused|stopped/);
      assert.equal(h.queues.control(5), control);
    });
});

describe('B-622 a paused queue with a finished step and one still to do', () => {
  const paused = (change: Record<number, Partial<WorkGraphNode>> = {}) => {
    const h = queue({ 4: { status: 'planned', remainingHours: 1 }, ...change });
    h.save();
    h.queues.setControl(5, 'paused', NOW);
    return h;
  };
  const states = (h: Queue) => h.batch().steps.map((s) => s.state);

  it('completes the finished one; the other waits for Resume, which starts it', async () => {
    const h = paused();
    await h.supervisor.tick();
    assert.deepEqual(states(h), ['skipped', 'skipped', 'skipped', 'open', 'done']);
    assert.equal(h.starts.length, 0);
    await h.supervisor.control(5, 'resume');
    assert.deepEqual(
      h.starts.map((s) => [s.batch, s.step]),
      [[1, id(4)]],
    );
  });

  it('leaves a finished one an open PR still names', async () => {
    const h = paused({
      5: { state: 'done', status: 'closed', prs: [{ number: 9, state: 'open' }] as WorkGraphNode['prs'] },
    });
    await h.supervisor.tick();
    assert.deepEqual(states(h), ['skipped', 'skipped', 'skipped', 'open', 'open']);
  });

  it('is not held by an open PR on the step still to do', async () => {
    const h = paused({
      4: { status: 'planned', remainingHours: 1, prs: [{ number: 9, state: 'open' }] as WorkGraphNode['prs'] },
    });
    await h.supervisor.tick();
    assert.deepEqual(states(h), ['skipped', 'skipped', 'skipped', 'open', 'done']);
  });
});

describe('B-602-T02 what holds the old batch, and is said', () => {
  const graph: [string, Record<number, Partial<WorkGraphNode>>, RegExp][] = [
    ['an open PR on a step', { 4: { prs: [{ number: 12, state: 'open', ci: null }] } as never }, /T04.*PR #12/],
    ['an open PR on a skipped step', { 2: { prs: [{ number: 13, state: 'open', ci: null }] } as never }, /T02.*PR #13/],
    ['a claim', { 5: { claim: { owner: 'agent-x', branch: null, since: null, expires: LATER } } }, /T05.*agent-x/],
  ];
  for (const [name, change, why] of graph)
    it(name, async () => {
      const h = queue(change);
      h.save();
      await h.supervisor.tick();
      held(h, why);
    });

  const none: TakenSteps = { prs: [], claims: new Map() };
  const claims = new Map([[id(1), { owner: 'agent-y', branch: null, since: null, expires: LATER }]]);
  const github: [string, () => Promise<TakenSteps>, RegExp][] = [
    ['a claim only GitHub knows', async () => ({ ...none, claims }), /T01.*agent-y/],
    ['GitHub not read', async () => Promise.reject(new TakenUnread('no answer', true)), /cannot be read/],
  ];
  for (const [name, taken, why] of github)
    it(name, async () => {
      const h = queue({}, { taken });
      h.save();
      await h.supervisor.tick();
      held(h, why);
    });

  it('a job that runs on one of its steps outside the queue, or whose end is not known', async () => {
    for (const state of ['running', 'uncertain']) {
      const h = queue();
      h.save();
      new EvaJobs(h.store.db);
      h.store.db
        .prepare(
          "INSERT INTO eva_jobs(id, sortie_id, lock_key, hash, state, started) VALUES('coding-f-001-t04-abcdef12', 's', 'coding:alpha', 'h', ?, ?)",
        )
        .run(state, NOW.toISOString());
      await h.supervisor.tick();
      held(h, /alpha/);
    }
  });

  it('an agent outside NERV on it', async () => {
    const h = queue();
    h.save();
    h.queues.start(5, id(4), 'claude', NOW);
    await h.supervisor.tick();
    held({ ...h, status: () => ({ ...h.status(), causes: ['other'] }) }, /claude/);
  });

  it('a claim or an agent that comes while GitHub is read', async () => {
    const h = queue({}, { taken: async () => (h.queues.start(5, id(4), 'claude', NOW), none) });
    h.save();
    await h.supervisor.tick();
    assert.equal(h.batch().batch, 1);
    assert.equal(h.batch().steps[3]!.state, 'open');
  });

  it('a step still to do keeps the batch, and runs', async () => {
    const h = queue({ 5: { state: 'available', status: 'planned', remainingHours: 1 } });
    h.save();
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => [s.batch, s.step]),
      [[1, id(5)]],
    );
  });

  it('a step planned with no hours left is not finished: the queue says what to do', async () => {
    const h = queue({ 4: { status: 'planned', remainingHours: 0 } });
    h.save();
    await h.supervisor.tick();
    // F-185-T48 (changed on purpose): T05, closed elsewhere, is marked done although T04 is not finished.
    assert.deepEqual(
      h.batch().steps.map((x) => x.state),
      ['skipped', 'skipped', 'skipped', 'open', 'done'],
    );
    assert.equal(h.starts.length, 0);
    assert.match(h.status().wait!, /T04.*done or skipped/);
  });
});

// Review of #2577: the freeze ignored the limit, so a queue limited to 1 job froze up to ten steps.
describe('B-602-T02 a freeze takes at most the jobs its queue has left', () => {
  const run = (steps: number | null, named: string[] = []) => {
    const h = queue();
    for (const n of [4, 5]) h.queues.progress(5, id(n), { state: 'done' }, NOW, h.nodes);
    h.queues.sweep(5, 'skipped', 'invented', NOW);
    h.queues.report(5, 'Landed\nnone\nFailed\nnone\nWaiting on the owner\nnone\nNext batch\nnone', NOW);
    const next = () => {
      const left = jobsLeft({ runner: 'claude', steps }, h.queues.grants, 5, NOW);
      return h.queues.next(5, h.nodes, NOW, undefined, named, undefined, undefined, undefined, false, left);
    };
    return { ...h, next };
  };
  const taken = (r: { batch: { steps: { step: string }[] } | null }) => r.batch!.steps.map((s) => s.step);

  it('its setting before a Save, no limit without one, and the named steps first', () => {
    assert.deepEqual(taken(run(1).next()), [id(6)]);
    assert.deepEqual(taken(run(null).next()), [id(6), id(7)]);
    assert.deepEqual(taken(run(1, [id(7)]).next()), [id(7)]);
    assert.deepEqual(taken(run(1, [id(7), id(6)]).next()), [id(7)]);
  });

  it('a skipped step it would carry counts too', () => {
    const h = run(1);
    // T01 changed since its skip: it is carried first, and is the one step.
    h.store.db.exec('DELETE FROM queue_skip_marks');
    assert.equal(taken(h.next()).length, 1);
  });

  it('what the Save has left, and nothing once it is used up', () => {
    const h = run(5);
    const grant = (steps: number, state: string) =>
      h.store.db
        .prepare(
          "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES('g', 5, 'claude', 'default', ?, ?, '2030-01-07')",
        )
        .run(steps, state);
    grant(2, 'ended');
    const job = (n: number) =>
      h.store.db
        .prepare(
          "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, started, round, grant_id) VALUES(5, 1, ?, ?, 'claude', 'default', 'ended', '2030-01-07', 1, 'g')",
        )
        .run(id(n), `job-${n}`);
    job(4);
    job(5);
    const r = h.next();
    assert.equal(r.frozen, false);
    assert.match(r.note, /jobs are used up/);
    h.store.db.exec("DELETE FROM queue_jobs WHERE job_id = 'job-5'; UPDATE queue_standing SET state = 'approved'");
    assert.deepEqual(taken(h.next()), [id(6)], 'one of its two jobs is left');
  });
});

// Second review of #2577: with its one job used, a Save with 3 jobs in place of 1 asked for nothing and left 0.
describe('B-602-T02 a used-up queue gets more jobs from a Save, and only from one', () => {
  /** Five steps frozen under a limit of 1, its one job done. */
  const usedUp = async () => {
    const h = queue({
      4: { status: 'planned', remainingHours: 1 },
      5: { state: 'available', status: 'planned', remainingHours: 1 },
    });
    for (const n of [1, 2, 3]) h.queues.progress(5, id(n), { state: 'open' }, NOW, h.nodes);
    h.save(1);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((x) => x.step),
      [id(1)],
    );
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    h.queues.progress(5, id(1), { state: 'done', pr: 9 }, NOW, h.nodes);
    await h.supervisor.tick();
    assert.deepEqual(h.status().causes, ['approval-limit']);
    assert.equal(h.queues.grants.jobLimit(5, 1, NOW)!.left, 0);
    return h;
  };
  const finish = (h: Queue, n: number) => {
    h.queues.grants.endJob(`job-${h.starts.length}`, 'ended', 'done', NOW);
    h.queues.progress(5, id(n), { state: 'done', pr: 9 + n }, NOW, h.nodes);
  };

  it('3 jobs in place of 1: three more start, on the same batch, under a new approval', async () => {
    const h = await usedUp();
    const before = h.queues.grants.standing(5)!;
    const old = h.queues.grants.get(5, 1)!;
    h.save(3);
    const now = h.queues.grants.standing(5)!;
    assert.notEqual(now.id, before.id);
    assert.notEqual(now.approval, before.approval);
    assert.equal(h.queues.grants.standingById(before.id)!.state, 'ended', 'the old approval stays ended');
    assert.equal(h.queues.grants.jobLimit(5, 3, NOW)!.left, 3);
    for (const n of [2, 3, 4]) {
      await h.supervisor.tick();
      assert.equal(h.starts.at(-1)!.step, id(n));
      assert.notEqual(h.starts.at(-1)!.approval, old.approval, 'no start under the old one');
      finish(h, n);
    }
    await h.supervisor.tick();
    assert.equal(h.starts.length, 4, 'one and then three');
    assert.deepEqual(h.status().causes, ['approval-limit']);
  });

  it('the same limit saved again is a new consent for that many', async () => {
    const h = await usedUp();
    h.save(1);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
    finish(h, 2);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
  });

  it('nothing else gives it jobs: another pass, a Resume, a changed count or settings written without a Save', async () => {
    const h = await usedUp();
    const settings = h.store.forecastSettings();
    const run = { runner: 'claude' as const, model: 'default', start: 'now' as const, until: { steps: 3 } };
    await h.supervisor.tick();
    await h.supervisor.control(5, 'pause');
    await h.supervisor.control(5, 'resume');
    settings.save({ ...settings.get(), queues: 6 });
    await h.supervisor.settingsSaved(true);
    settings.save({ ...settings.get(), queues: 5, runs: [run] });
    await h.supervisor.settingsSaved(true);
    h.supervisor.stop();
    assert.equal(h.starts.length, 1);
    assert.equal(h.queues.grants.jobLimit(5, 3, NOW)!.left, 0);
    assert.deepEqual(h.status().causes, ['approval-limit']);
  });
});

// B-604: with a blocked step the queue asked to mark it done or skipped, so unfinished work could be marked done; and a
// queue whose jobs are used up said that its end passed.
describe('B-604 what a queue says while it starts nothing', () => {
  const todo = { state: 'available', status: 'planned', remainingHours: 1 } as const;
  /** T05 is the one open step to do, with `change`; T04 is finished elsewhere. */
  const wait = async (change: Partial<WorkGraphNode>, language: 'en' | 'it' = 'en', others = {}) => {
    const h = queue({ 5: { ...todo, ...change }, ...others }, { language: () => language });
    h.save();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 0);
    assert.equal(h.batch().steps[4]!.state, 'open');
    return h.status();
  };
  const T05 = 'alpha:F-001-T05';

  it('a step that waits on unfinished work names it, and nothing asks to mark it done', async () => {
    const locked: Partial<WorkGraphNode> = { state: 'locked', agentReady: false, dependsOn: [id(6)] };
    const en = await wait(locked);
    assert.ok(en.wait!.includes(`${T05} is blocked: it waits for ${id(6)}`), en.wait!);
    assert.doesNotMatch(en.wait!, /done or skipped/);
    assert.ok(en.causes.includes('prerequisite'));
    const it = await wait(locked, 'it');
    assert.ok(it.wait!.includes(`${T05} è bloccato: aspetta ${id(6)}`), it.wait!);
    assert.doesNotMatch(it.wait!, /fatto o saltato/);
  });

  it('a blocked step names the owner step, the blocked record, or that no cause is known', async () => {
    const blocked = { state: 'blocked', agentReady: false } as const;
    const owner = await wait({ ...blocked, block: { kind: 'owner', id: 'alpha:F-009-T01' } });
    assert.ok(owner.wait!.includes(`${T05} is blocked: it waits for the owner's step alpha:F-009-T01`), owner.wait!);
    assert.ok(owner.causes.includes('owner'));
    const record = await wait({ ...blocked, block: { kind: 'record-blocked', id: 'alpha:F-009' } }, 'it');
    assert.ok(record.wait!.includes(`${T05} è bloccato: il record alpha:F-009 è segnato Bloccato`), record.wait!);
    const unknown = await wait(blocked);
    assert.ok(unknown.wait!.includes(`${T05} is blocked in the work graph, which names no cause`), unknown.wait!);
    for (const s of [owner, record, unknown]) assert.doesNotMatch(s.wait!, /done or skipped|fatto o saltato|no longer/);
  });

  it('beside a blocked step, only the step with no open work is asked to be marked', async () => {
    const s = await wait({ state: 'locked', agentReady: false, dependsOn: [id(6)] }, 'en', {
      4: { status: 'planned', remainingHours: 0 },
    });
    assert.match(s.wait!, /no open work for alpha:F-001-T04\. Mark each done or skipped/);
    assert.ok(s.wait!.includes(`${T05} is blocked: it waits for ${id(6)}`), s.wait!);
  });

  it('used-up jobs are named, with the Save that gives new ones', async () => {
    for (const [language, words] of [
      ['en', 'its jobs are used up: a Save in the River gives it new ones'],
      ['it', 'i suoi job sono finiti: un Salva nel River gliene dà di nuovi'],
    ] as const) {
      const h = queue({}, { language: () => language });
      h.save();
      await h.supervisor.tick();
      h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
      h.queues.progress(5, id(6), { state: 'done', pr: 9 }, NOW, h.nodes);
      await h.supervisor.tick();
      assert.deepEqual(h.status().causes, ['approval-limit']);
      assert.equal(h.status().wait, words);
    }
  });
});

// B-604, review: the numbers do not change when a queue uses up its jobs, so a second press, or a line drawn before,
// approved it once more. A press names the approval its line was drawn from; another one since, and nothing is saved.
describe('B-604 a press counts once, for the state its line showed', () => {
  const run = (queue: number) => ({
    runner: 'claude' as const,
    model: 'default',
    start: 'now' as const,
    until: { steps: 1 },
    queue,
  });
  /** What the page draws a Save line from: each queue's health after the last pass. */
  const drawn = (h: Queue, queues = [5]) =>
    h.supervisor
      .health(NOW)
      .filter((x) => queues.includes(x.queue))
      .map((x) => ({ queue: x.queue, grant: x.standing ?? null, agent: x.agent ?? null }));
  const grants = (h: Queue) => h.store.db.prepare('SELECT queue FROM queue_standing ORDER BY rowid').all().length;
  const finish = (h: Queue, step: number) => {
    h.queues.grants.endJob(`job-${h.starts.length}`, 'ended', 'done', NOW);
    h.queues.progress(5, id(step), { state: 'done', pr: 9 }, NOW, h.nodes);
  };
  const setup = async () => {
    const h = queue();
    h.store.forecastSettings().save({ queues: 5, runs: [run(1), run(5)] });
    await h.supervisor.tick();
    const press = (save: PressedSave[], by: 'page' | 'phone' = 'page') => {
      const seen = h.store.forecastSettings().get();
      return h.store.saveQueueSetting({ queues: 5, runs: seen.runs!, seen, save }, by).approved;
    };
    return { h, press };
  };
  const CHANGED = { code: SETTING_CHANGED };

  it('a second press after the first job started approves nothing, waiting or used up', async () => {
    const { h, press } = await setup();
    const first = drawn(h);
    assert.deepEqual(first, [{ queue: 5, grant: null, agent: 'claude' }]);
    assert.equal(h.supervisor.health(NOW).find((x) => x.queue === 5)!.agent, 'claude', 'the agent a Save approves');
    assert.deepEqual(press(first), [5]);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1);
    assert.throws(() => press(first), CHANGED);

    finish(h, 6);
    await h.supervisor.tick();
    assert.deepEqual(h.status().causes, ['approval-limit']);
    const used = drawn(h);
    assert.equal(used[0]!.grant, h.queues.grants.standing(5)!.id);
    assert.deepEqual(press(used), [5]);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2);
    assert.throws(() => press(used), CHANGED);
    assert.equal(grants(h), 2, 'one approval for each line pressed');
  });

  it('two pages with the same line: the second one, a phone too, saves nothing', async () => {
    const { h, press } = await setup();
    const [page, phone] = [drawn(h), drawn(h)];
    assert.deepEqual(press(page), [5]);
    assert.throws(() => press(phone, 'phone'), CHANGED, 'before its job starts');
    await h.supervisor.tick();
    assert.throws(() => press(phone, 'phone'), CHANGED, 'and after');
    assert.equal(grants(h), 1);
  });

  it('an old shared line renews no queue that used up its jobs since, and approves none of the others', async () => {
    const { h, press } = await setup();
    const old = [{ queue: 1, grant: null, agent: 'claude' as const }, ...drawn(h)];
    press(drawn(h));
    await h.supervisor.tick();
    finish(h, 6);
    await h.supervisor.tick();
    assert.deepEqual(h.status().causes, ['approval-limit']);
    assert.throws(() => press(old), CHANGED);
    assert.equal(h.queues.grants.standing(1), null);
    assert.equal(grants(h), 1);
    assert.equal(h.queues.grants.jobLimit(5, 1, NOW)!.left, 0);
  });

  it('a line drawn from a pass before the approval changed keeps the approval that pass read', async () => {
    const { h, press } = await setup();
    press(drawn(h));
    assert.deepEqual(
      drawn(h),
      [{ queue: 5, grant: null, agent: 'claude' }],
      'no pass since: the line is old, and so is what it names',
    );
    assert.throws(() => press(drawn(h)), CHANGED);
  });
});
