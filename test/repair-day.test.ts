// F-256-T13: at most so many repairs, and so many tokens, in the last 24 hours over all projects; the rest waits. Real
// tables and rules, invented projects; no job runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placesView } from '../src/at-work.ts';
import { CodingJobHistory } from '../src/coding-job-history.ts';
import { validateSwitches } from '../src/config-switches.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { neighboursOf } from '../src/job-neighbours.ts';
import { jobWaitText } from '../src/job-rules.ts';
import { KeeperRepairs } from '../src/keeper-repair.ts';
import { KeeperStore } from '../src/keeper.ts';
import { repairSteps } from '../src/keeper-tasks.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { BesideJobs } from '../src/queue-beside.ts';
import type { OpenPrCount } from '../src/queues.ts';
import { QueueStore } from '../src/queue-store.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { NEXT_DAY, REPAIR_SHARE, repairDay } from '../src/repair-day.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { Store } from '../src/store.ts';
import { handAll } from './fixtures/keeper-round.ts';

const HOUR = 3_600_000;
const NOW = new Date();
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR);
const M = 1_000_000;

function world() {
  const { db } = new Store(':memory:');
  const jobs = new EvaJobs(db);
  new CodingJobHistory(db);
  const found = new KeeperStore(db);
  const w = {
    db,
    found,
    repairs: new KeeperRepairs(db, found),
    queues: new QueueStore(db),
    /** A job that began `h` hours ago; it still runs when it has no tokens, and says none with null. */
    ran: (step: string, h: number, tokens?: number | null) => {
      const run = `${step.toLowerCase()}-0a1b2c3d`;
      jobs.begin({ id: `coding-${run}`, sortieId: 's', key: `coding:${step}`, hash: 'x' }, ago(h));
      db.prepare(
        "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,model,step_id,started,state,result,tokens) VALUES(?,?,'x','claude','m',?,?,'completed','done',?)",
      ).run(run, run, step, ago(h).toISOString(), tokens ?? null);
      if (tokens !== undefined) jobs.finish(`coding-${run}`, 'completed');
    },
    wait: (step: string, limits = {}) =>
      neighboursOf({ db, allowlist: () => [], limits: () => limits }).wait('alpha', { job: '', step }, true),
  };
  return w;
}
const step = (n: number) => `K-${String(n).padStart(3, '0')}-T01`;

test('twelve repairs in the last 24 hours by default: the next waits before its job starts, and any other step goes on', () => {
  const w = world();
  for (let n = 1; n <= 11; n++) w.ran(step(n), 20 - n, 100_000);
  w.ran('F-001-T01', 1, 90 * M);
  assert.equal(w.wait(step(20)), null, 'the eleven leave room, and other work is not counted');
  w.ran(step(12), 1, 100_000);
  const wait = w.wait(step(20))!;
  assert.equal(wait.cause, 'repair-day');
  assert.equal(
    jobWaitText(wait, 'en'),
    'waits for the next day: 12 of at most 12 repairs and 1.2 of at most 40 million tokens in 24 hours',
  );
  assert.equal(
    jobWaitText(wait, 'it'),
    'aspetta il giorno dopo: 12 riparazioni su al massimo 12 e 1,2 milioni di token su al massimo 40 in 24 ore',
  );
  const node = { id: `alpha:${step(20)}`, repo: 'alpha', stepId: step(20), areas: [] } as unknown as WorkGraphNode;
  const beside = (limits: object) =>
    new BesideJobs({ db: w.db, repos: () => ['alpha'], jobsPerRepo: () => 3, limits: () => limits }).held(
      node,
      [],
      NOW,
    );
  assert.equal(beside({})?.cause, 'repair-day', 'a queue says it too');
  assert.equal(beside({ repairsPerDay: 13 }), null);
  assert.equal(w.wait('F-002-T01'), null, 'a step of the backlog is no repair');
  assert.equal(w.wait(step(20), { repairsPerDay: 13 }), null, 'config.json may allow more');
});

test('the tokens count too, a job with none told by its whole share; what is older than 24 hours is over', () => {
  const w = world();
  w.ran(step(1), 25, 39 * M);
  assert.equal(w.wait(step(9)), null);
  w.ran(step(2), 10, 40 * M - 2 * REPAIR_SHARE);
  assert.equal(w.wait(step(9)), null, 'the next one still fits');
  w.ran(step(3), 5);
  assert.equal(w.wait(step(9)), null, 'one that runs may use its share, and one more fits');
  w.ran(step(4), 4, null);
  assert.equal(w.wait(step(9))?.cause, 'repair-day');
  const day = repairDay(w.db, {}, NOW);
  assert.deepEqual([day.ran, day.tokens, day.full], [3, 40 * M, true]);
  assert.equal(day.next, new Date(ago(10).getTime() + 24 * HOUR).toISOString(), 'when the oldest leaves the day');
});

test('one that still runs counts for as long as it runs, and a limit of 0 lets none start', () => {
  const w = world();
  w.ran(step(1), 30);
  assert.equal(repairDay(w.db, { repairsPerDay: 1 }, NOW).full, true);
  const none = world();
  for (const limits of [{ repairsPerDay: 0 }, { repairTokensPerDay: 0 }]) {
    const day = repairDay(none.db, limits, NOW);
    assert.deepEqual([day.full, day.next], [true, null]);
  }
  assert.equal(
    repairDay(none.db, { repairTokensPerDay: 1 }, NOW).full,
    false,
    'less than one share still lets one start',
  );
});

test('the queues are offered no more than the day has room for', () => {
  const w = world();
  const red = { 'main-ci': { found: [{ subject: 'ci', what: 'CI is red.', clears: 'x' }] } };
  const all = ['alpha', 'beta', 'gamma', 'delta'];
  for (const project of all) w.found.keep(project, red, NOW);
  w.repairs.settle(NOW);
  handAll(w.repairs, NOW);
  const offered = (limits: object) =>
    repairSteps(
      w.db,
      () => all,
      () => limits,
    ).first().length;
  assert.equal(offered({}), 3);
  assert.equal(offered({ repairsPerDay: 2 }), 2);
  assert.equal(offered({ repairsPerDay: 0 }), 0);
  assert.equal(offered({ repairTokensPerDay: 0 }), 0);
  assert.equal(offered({ autoRepair: false }), 0);
});

test('late looks come last, two a day over all projects, and none where drafts already stand at half their limit', () => {
  const w = world();
  const look = (project: string) => ({
    'late-looks': { found: [{ subject: `${project}:F-001-T01`, what: `A look at ${project} is late.`, clears: 'x' }] },
  });
  const all = ['alpha', 'beta', 'gamma', 'delta', 'nerv'];
  for (const project of all) w.found.keep(project, look(project), NOW);
  w.found.keep('gamma', { 'queues-stopped': { found: [{ subject: 'q', what: 'It stands.', clears: 'x' }] } }, NOW);
  w.found.keep('delta', { 'idle-prs': { found: [{ subject: '#7', what: 'It is idle.', clears: 'x' }] } }, NOW);
  w.repairs.settle(NOW);
  handAll(w.repairs, NOW);
  const counts: Record<string, OpenPrCount | undefined> = Object.fromEntries(all.map((r) => [r, { open: 0 }]));
  const offered = () => {
    const kinds = new Map(w.repairs.repairs().map((r) => [`${r.repo}:${step(r.n)}`, r.kind]));
    return repairSteps(
      w.db,
      () => all,
      () => ({}),
      undefined,
      (repo) => counts[repo],
    )
      .first()
      .map((n) => [n.repo, kinds.get(n.id)]);
  };
  assert.deepEqual(
    offered(),
    [
      ['delta', 'idle-prs'],
      ['nerv', 'queues-stopped'],
      ['alpha', 'late-looks'],
    ],
    'a stopped queue and an idle pull request go first',
  );
  counts.alpha = { open: 0, drafts: 5 };
  counts.beta = { open: 0, drafts: 1, still: Array.from({ length: 14 }, (_, pr) => ({ pr, who: 'owner' as const })) };
  counts.gamma = undefined;
  assert.deepEqual(
    offered().map(([repo]) => repo),
    ['delta', 'nerv'],
    'half the drafts, half of those in all, or not counted: no look starts there',
  );
  counts.alpha = { open: 0, drafts: 4 };
  counts.beta = counts.gamma = { open: 0 };

  const looks = w.repairs.repairs().filter((r) => r.kind === 'late-looks');
  w.ran(step(looks[0]!.n), 2, 100_000);
  assert.equal(w.wait(step(looks[1]!.n)), null, 'a second one may start');
  w.ran(step(looks[1]!.n), 1, 100_000);
  assert.equal(offered().length, 2, 'the third is not offered');
  const wait = w.wait(step(looks[2]!.n))!;
  assert.equal(wait.cause, 'repair-day');
  assert.equal(jobWaitText(wait, 'en'), 'waits for the next day: 2 of at most 2 late looks at built steps in 24 hours');
  assert.equal(
    jobWaitText(wait, 'it'),
    'aspetta il giorno dopo: 2 controlli in ritardo di passi costruiti su al massimo 2 in 24 ore',
  );
  const other = w.repairs.repairs().find((r) => r.kind === 'idle-prs')!;
  assert.equal(w.wait(step(other.n)), null, 'any other repair goes on');
  assert.deepEqual(placesView(w.db, {}, NOW).looks, { ran: 2, limit: 2 }, 'the page of the roles says it');
});

test('one a queue let go for the day is no failed try: it comes back under a new step', () => {
  const w = world();
  const red = { 'main-ci': { found: [{ subject: 'ci', what: 'CI is red.', clears: 'x' }] } };
  w.found.keep('alpha', red, NOW);
  w.repairs.settle(NOW);
  for (let day = 1; day <= 3; day++) {
    handAll(w.repairs, NOW);
    const [node] = w.repairs.nodes(['alpha']);
    assert.equal(node!.id, `alpha:K-001-T0${day}`);
    w.queues.freeze(day, [node!.id], NOW);
    w.queues.progress(day, node!.id, { state: 'skipped', note: NEXT_DAY }, NOW);
    w.repairs.settle(NOW);
  }
  handAll(w.repairs, NOW);
  const [node] = w.repairs.nodes(['alpha']);
  assert.equal(node!.id, 'alpha:K-001-T04');
  assert.doesNotMatch(w.repairs.note(node!.id)!, /earlier try/);
  assert.equal(w.repairs.outcomes()[0]!.outcome, 'repair');
});

test('a queue lets the repair go for the day and takes its next step', async () => {
  const store = new Store(':memory:');
  const steps = [`alpha:${step(1)}`, 'alpha:F-001-T01'];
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
  const started: string[] = [];
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    limits: () => ({ repairsPerDay: 0 }),
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    allowances: () => [],
    language: () => 'en',
    timeZone: () => 'UTC',
    note: () => undefined,
    approval: () => null,
    act: async () => assert.fail('no card is asked'),
    startStep: async (p) => {
      started.push(p.step);
      return { state: 'held' };
    },
    coverBatch: async (p) => store.queueCoverBatch(p),
  });
  const run = { runner: 'claude', model: 'default', start: 'now', queue: 1 } as QueueRun;
  store.saveQueueSetting({ queues: 1, runs: [run], seen: store.forecastSettings().get(), save: [] }, 'page');
  store.queues().freeze(1, steps);
  await supervisor.tick();
  assert.deepEqual(
    store
      .queues()
      .current(1)!
      .steps.map((s) => [s.step, s.state, s.note]),
    [
      [steps[0], 'skipped', NEXT_DAY],
      [steps[1], 'open', null],
    ],
  );
  assert.deepEqual(started, [steps[1]]);
  store.close();
});

test('the Roles section gets the day of the repairs with its limits', () => {
  const w = world();
  w.ran(step(1), 2, 5 * M);
  assert.deepEqual(placesView(w.db, { repairsPerDay: 1 }).day, {
    ran: 1,
    limit: 1,
    tokens: 5 * M,
    tokenLimit: 40 * M,
    full: true,
    next: new Date(ago(2).getTime() + 24 * HOUR).toISOString(),
  });
  const times = readRoleTimes(w.db, { now: NOW, projects: [], commit: () => true, limits: { repairsPerDay: 7 } });
  assert.equal(times.places!.day.limit, 7);
});

test('the two limits of config.json are whole numbers', () => {
  for (const key of ['repairsPerDay', 'repairTokensPerDay'] as const) {
    assert.equal(validateSwitches({ [key]: 0 })[key], 0);
    for (const wrong of [-1, 1.5, '3', true, null])
      assert.throws(() => validateSwitches({ [key]: wrong }), new RegExp(`Invalid ${key}`));
  }
});
