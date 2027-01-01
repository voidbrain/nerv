// F-256-T13, F-256-T18, F-192-T04, F-192-T05, F-192-T06: the roles together. The lander, the updater, a reader and a
// keeper's repair never have the same pull request or project at once, share their places, and none of them makes work of
// what another one does. Real tables and rules, invented projects; nothing is started on GitHub.
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { atWork, atWorkText, clash, placesView, repairClash, reviewRoom, updaterHas } from '../src/at-work.ts';
import { EvaJobs, EvaLockedError } from '../src/eva-jobs.ts';
import { neighboursOf } from '../src/job-neighbours.ts';
import { jobWaitText } from '../src/job-rules.ts';
import { KeeperRepairs } from '../src/keeper-repair.ts';
import { landerReading, openPrs, prReading } from '../src/keeper-prs.ts';
import { KEEPER_CHECK, Schedules } from '../src/schedules.ts';
import { KEEPERS_SCHEDULE } from '../src/keeper-duties.ts';
import { REPAIRS_OFF, repairsOff } from '../src/repair-day.ts';
import { KeeperStore, idlePrReading } from '../src/keeper.ts';
import { Lander } from '../src/lander.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { Ledger } from '../src/ledger.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { NO_PLACE, placesForJobs } from '../src/places.ts';
import { repairSteps } from '../src/keeper-tasks.ts';
import { PrReviews } from '../src/pr-reviews.ts';
import { BesideJobs } from '../src/queue-beside.ts';
import { QueueStore } from '../src/queue-store.ts';
import { Store } from '../src/store.ts';
import { ReviewGate } from '../src/review-gate.ts';
import { defaultAutoUpdatePolicy } from '../src/update-policy.ts';
import { Updater, type Unit } from '../src/updater-role.ts';
import { ghAnswer } from './fixtures/gh-prs.ts';
import { handAll } from './fixtures/keeper-round.ts';

const HOUR = 3_600_000;
const sha = (n: number) => String(n).padStart(40, '0');
const ago = (h: number) => new Date(Date.now() - h * HOUR);

function world() {
  const store = new Store(':memory:');
  const { db } = store;
  // The lander makes its own tables.
  new Lander({ db, checkout: () => undefined, notify: () => undefined }).stop();
  const jobs = new EvaJobs(db);
  const found = new KeeperStore(db);
  const w = {
    store,
    db,
    jobs,
    found,
    repairs: new KeeperRepairs(db, found),
    rounds: new LandingRounds(db),
    reviews: new PrReviews(db),
    queues: new QueueStore(db),
    job: (repo: string, step: string) =>
      jobs.begin({ id: `coding-${step.toLowerCase()}-0a1b2c3d`, sortieId: 's', key: `coding:${repo}`, hash: 'x' }),
    lands: (repo: string, pr: number) =>
      w.rounds.runBegan(repo, { pid: 1, born: null, prs: [pr], limitMs: HOUR }, new Date()),
    reads: (repo: string, pr: number, end?: 'APPROVE' | 'CHANGES') => {
      const asked = w.reviews.ask(
        { repo, pr, head: sha(pr), base: 'main', class: 'design', builders: ['one'] },
        new Date(),
      );
      w.reviews.begins(asked.id, { reader: `r${asked.id}`, model: 'two', why: 'w' }, new Date());
      if (end) w.reviews.says(asked.id, `r${asked.id}`, { verdict: end, findings: [], tokens: 1 }, new Date());
      return asked.id;
    },
    /** What the keeper finds among open pull requests that moved three days ago, or just now. */
    prs: (branches: Record<number, string>, idle = true, strange: number[] = []) => {
      const list = Object.keys(branches).map((n) => ({
        number: Number(n),
        updated_at: ago(idle ? 80 : 0).toISOString(),
      }));
      const open = new Map(
        Object.entries(branches).map(([n, ref]) => [Number(n), { ref, ours: !strange.includes(Number(n)) }]),
      );
      return prReading(idlePrReading(list, new Date()), open, db, 'alpha', new Date());
    },
    /** NERV read what each waiting repair is told. */
    hand: () => handAll(w.repairs, new Date()),
    subjects: (reading: ReturnType<typeof prReading>) =>
      'found' in reading ? reading.found.map((f) => f.subject) : null,
  };
  return w;
}
const updater = (db: DatabaseSync, asked: string[]) => {
  const unit: Unit = {
    id: 'oven',
    project: 'alpha',
    name: 'Oven',
    target: 'app:oven',
    running: async () => 'a'.repeat(40),
    newest: async () => ({ commit: 'b'.repeat(40), since: ago(1).toISOString() }),
    hold: async () => null,
    update: async () => void asked.push('update'),
  };
  return new Updater(db, {
    units: async () => [unit],
    now: async () => ({ steps: {}, moving: 0, idle: 0 }),
    look: async () => [],
    lacking: async () => ({ every: null, works: false }),
    policy: () => defaultAutoUpdatePolicy(),
    timeZone: () => 'UTC',
    notify: () => undefined,
  });
};

test('one pull request has one of them at a time, whoever comes second', () => {
  for (const first of ['lands', 'reads'] as const) {
    const w = world();
    w.found.keep('alpha', { 'idle-prs': { found: [{ subject: '#7', what: 'It stands.', clears: 'x' }] } }, new Date());
    w.repairs.settle(new Date());
    w.hand();
    const step = w.repairs.nodes(['alpha'])[0]!.stepId;
    assert.equal(repairClash(w.db, 'alpha', step), null);
    w[first]('alpha', 7);
    assert.equal(repairClash(w.db, 'alpha', step)?.pr, 7, first);
    assert.equal(repairClash(w.db, 'alpha', 'F-001-T01'), null, 'a step of the backlog is no repair');
  }
  const w = world();
  w.found.keep('alpha', { 'idle-prs': { found: [{ subject: '#7', what: 'It stands.', clears: 'x' }] } }, new Date());
  w.repairs.settle(new Date());
  w.hand();
  w.job('alpha', w.repairs.nodes(['alpha'])[0]!.stepId);
  assert.deepEqual(atWork(w.db), [{ who: 'repair', repo: 'alpha', pr: 7 }]);
  assert.equal(reviewRoom(w.db, 'alpha', 7), 'a repair works in alpha on #7');
  assert.equal(reviewRoom(w.db, 'alpha', 8), null, 'a reader changes nothing: another pull request can be read');
  assert.ok(clash(w.db, { who: 'lander', repo: 'alpha', pr: 7 }));
});

test('in one project a repair, the lander and an update never run together; another project goes on', () => {
  const w = world();
  w.lands('alpha', 3);
  assert.equal(repairClash(w.db, 'alpha', 'K-001-T01')?.who, 'lander');
  assert.equal(repairClash(w.db, 'beta', 'K-001-T01'), null);
  assert.equal(clash(w.db, { who: 'updater', repo: 'alpha', pr: null })?.who, 'lander');
  w.rounds.runEnded('alpha');
  w.job('alpha', 'K-001-T01');
  assert.equal(clash(w.db, { who: 'lander', repo: 'alpha', pr: 3 })?.who, 'repair');
  assert.equal(clash(w.db, { who: 'updater', repo: 'alpha', pr: null })?.who, 'repair');
  // A lander past its limit is stuck: that is a finding, and holds nobody for ever.
  w.rounds.runBegan('beta', { pid: 1, born: null, prs: [4], limitMs: 1 }, ago(1));
  assert.equal(repairClash(w.db, 'beta', 'K-002-T01'), null);
});

test('a queue says why its repair waits, before and at the start, in both languages', () => {
  const w = world();
  w.lands('alpha', 3);
  const node = { id: 'alpha:K-001-T01', repo: 'alpha', stepId: 'K-001-T01', areas: [] } as unknown as WorkGraphNode;
  const beside = new BesideJobs({ db: w.db, repos: () => ['alpha'], jobsPerRepo: () => 3 }).held(node, [], new Date());
  const start = neighboursOf({ db: w.db, allowlist: () => [] }).wait('alpha', { job: '', step: 'K-001-T01' }, true);
  assert.deepEqual([beside?.cause, start?.cause], ['at-work', 'at-work']);
  assert.equal(jobWaitText(start!, 'en'), 'waits for the lander, which works on alpha#3');
  assert.equal(jobWaitText(start!, 'it'), 'aspetta il lander, che lavora su alpha#3');
});

test('the lander waits for a repair in its project; the pull request stays asked for', async () => {
  const w = world();
  w.job('alpha', 'K-001-T01');
  const taken = (repo: string, pr: number) => !!clash(w.db, { who: 'lander', repo, pr });
  const lander = new Lander({ db: w.db, checkout: () => '/nowhere', notify: () => undefined, retryMs: 60_000, taken });
  lander.request({ repo: 'alpha', pr: 3, head: sha(3) }, 'one', 'auto');
  await lander.settled('alpha');
  assert.equal(lander.rows()[0]!.state, 'waiting');
  lander.stop();
});

test('an update waits for a repair in its project, and holds the others while it runs', async () => {
  const w = world();
  const asked: string[] = [];
  const role = updater(w.db, asked);
  // Its hour begins, then comes.
  for (const at of [ago(1), new Date()]) {
    w.store.watchPoll(at);
    await role.tick(at);
  }
  w.job('alpha', 'K-001-T01');
  await assert.rejects(role.once('oven'), /It waits: a repair works in alpha/);
  assert.deepEqual(asked, []);
  w.jobs.finish('coding-k-001-t01-0a1b2c3d', 'completed');
  await role.once('oven');
  assert.deepEqual(asked, ['update']);
  assert.equal(repairClash(w.db, 'alpha', 'K-002-T01')?.who, 'updater');
  assert.equal(reviewRoom(w.db, 'alpha', 9), 'alpha is being updated');
  assert.equal(atWorkText({ who: 'updater', repo: 'alpha', pr: null }), 'alpha is being updated');
});

test('coding jobs, repairs and reviews share five places, and the page can say who has them', () => {
  const w = world();
  for (const [repo, step] of [
    ['a', 'F-001-T01'],
    ['b', 'K-001-T01'],
    ['c', 'K-002-T01'],
  ] as const)
    w.job(repo, step);
  w.reads('d', 1);
  w.reads('e', 2);
  assert.deepEqual(placesView(w.db), {
    limit: 5,
    jobs: 3,
    repairs: 2,
    repairLimit: 3,
    reviews: 2,
    reviewLimit: 2,
    day: { ran: 2, limit: 12, tokens: 8_000_000, tokenLimit: 40_000_000, full: false, next: null },
    looks: { ran: 0, limit: 2 },
  });
  assert.throws(
    () =>
      w.jobs.begin(
        { id: 'coding-f-002-t01-0a1b2c3d', sortieId: 's', key: 'coding:f', hash: 'x' },
        new Date(),
        () => 'x',
      ),
    EvaLockedError,
  );
  assert.equal(reviewRoom(w.db, 'f', 3), NO_PLACE);
});

test('a review that waits only for a place gets the next one, before the queues', () => {
  const w = world();
  for (const n of [1, 2, 3, 4]) w.job(`r${n}`, `F-00${n}-T01`);
  const { id } = w.reviews.ask(
    { repo: 'x', pr: 1, head: sha(1), base: 'main', class: 'design', builders: [] },
    new Date(),
  );
  assert.equal(placesForJobs(w.db), 4);
  w.reviews.waits(id, 'its limit is used up');
  assert.equal(placesForJobs(w.db), 4, 'one that could not start anyway keeps no place');
  w.reviews.waits(id, NO_PLACE);
  assert.equal(placesForJobs(w.db), 5);
  assert.equal(reviewRoom(w.db, 'x', 1), null);
  // Switched off, or GitHub's limit used up: nobody would take that place.
  w.reviews.looks(new Date());
  w.reviews.looked('reviews are switched off', new Date());
  assert.equal(placesForJobs(w.db), 4);
  w.reviews.looks(new Date());
  w.reviews.looked(null, new Date());
  assert.equal(placesForJobs(w.db), 5);
});

test('the keeper makes no finding of what the lander or a reader has, or of what waits for the owner', () => {
  const w = world();
  const mine = { 1: 'coding/a', 2: 'coding/b', 3: 'coding/c', 4: 'coding/d', 5: 'coding/e', 6: 'coding/f' };
  assert.deepEqual(w.subjects(w.prs(mine)), ['#1', '#2', '#3', '#4', '#5', '#6']);
  w.lands('alpha', 1);
  w.reads('alpha', 2);
  w.reviews.notes(w.reads('alpha', 3, 'APPROVE'), "waits for the owner's answer: F-001-T02");
  w.rounds.begin('alpha');
  w.rounds.end('alpha', { prs: [{ pr: 4, lands: true, why: 'it is asked for in the next round' }] });
  const ledger = new Ledger(w.db);
  const sortie = ledger.openSortie('owner', 'x', 'trusted');
  w.db
    .prepare("INSERT INTO actions(id,sortie_id,tool,args,ballot,created) VALUES('a1',?,'coding.approve_pr',?,'{}',?)")
    .run(sortie, JSON.stringify({ repo: 'alpha', pr: 5 }), new Date().toISOString());
  w.db
    .prepare("INSERT INTO approvals(id,action_id,card,expires) VALUES('p1','a1','{}',?)")
    .run(new Date(Date.now() + HOUR).toISOString());
  assert.deepEqual(w.subjects(w.prs(mine)), ['#6']);
});

test('the lander at work is no finding of the lander either; one that stands is', () => {
  const w = world();
  const round = (why: string) => {
    w.rounds.begin('alpha', ago(3));
    w.rounds.end('alpha', { prs: [{ pr: 4, lands: true, why }] }, ago(0.1));
    w.db.prepare("UPDATE landing_rounds SET prs=json_set(prs,'$[0].since',?)").run(ago(2).toISOString());
    return w.subjects(landerReading(w.rounds.view(), 'alpha', new Date()));
  };
  assert.deepEqual(round('a lander lands it now'), []);
  assert.deepEqual(round('it is asked for in the next round'), ['ready #4']);
});

test('one the lander hands back, or whose review asks for changes, is a repair with no press of the owner', () => {
  const w = world();
  const branches = { 7: 'coding/f-001-t01-0a1b2c3d', 8: 'coding/f-002-t01-0a1b2c3d', 9: 'feat/own-session' };
  w.rounds.begin('alpha');
  w.rounds.sendBack('alpha', 7, sha(7), 'check failed: build', true);
  w.rounds.sendBack('alpha', 9, sha(9), 'it conflicts with main', false);
  w.rounds.end('alpha', { prs: [] });
  w.reads('alpha', 8, 'CHANGES');
  const reading = w.prs(branches, false);
  assert.deepEqual(w.subjects(reading), ['#7', '#8'], 'the maker of #9 has a day for it');
  w.found.keep('alpha', { 'idle-prs': reading }, new Date());
  w.repairs.settle(new Date());
  assert.deepEqual(
    w.repairs.outcomes().map((o) => [o.subject, o.outcome]),
    [
      ['#7', 'repair'],
      ['#8', 'repair'],
    ],
  );
  w.hand();
  const [node] = w.repairs.nodes(['alpha']);
  assert.match(w.repairs.note(node!.id)!, /#7 does not land: check failed: build/);
  assert.equal((w.db.prepare('SELECT count(*) AS n FROM approvals').get() as { n: number }).n, 0, 'no card');
});

test('a repair’s own pull request gets no repair: the try failed, the second stops it, and what is left is asked once', () => {
  const w = world();
  const red = (...prs: number[]) => ({
    'idle-prs': {
      found: prs.map((n) => ({ subject: `#${n}`, what: `Pull request #${n} does not land: red.`, clears: 'x' })),
    },
    'main-ci': { found: [{ subject: 'ci', what: 'CI on main is red.', clears: 'x' }] },
  });
  w.found.keep('alpha', { ...red(), 'idle-prs': { found: [] } }, ago(3));
  w.repairs.settle(ago(3));
  const work = (queue: number, step: string, pr: number, h: number) => {
    w.queues.freeze(queue, [step], ago(h));
    w.queues.progress(queue, step, { state: 'done', pr }, ago(h));
  };
  work(1, 'alpha:K-001-T01', 21, 2.9);
  w.repairs.settle(ago(2.8));
  w.found.keep('alpha', red(21), ago(2.7));
  w.repairs.settle(ago(2.7));
  w.hand();
  assert.deepEqual(
    w.repairs.nodes(['alpha']).map((n) => n.id),
    ['alpha:K-001-T02'],
  );
  assert.equal(w.repairs.repairs().length, 1);
  w.repairs.settle(ago(2.6));
  const own = () => w.repairs.outcomes().find((o) => o.subject === '#21')!;
  assert.deepEqual([own().outcome, own().proof], ['owner', 'risk']);
  work(2, 'alpha:K-001-T02', 22, 2.5);
  w.repairs.settle(ago(2.4));
  w.found.keep('alpha', red(21, 22), ago(2.3));
  w.repairs.settle(ago(2.3));
  assert.equal(w.repairs.repairs()[0]!.state, 'stopped');
  w.repairs.told(w.repairs.untold(), ago(2.2));
  w.found.keep(
    'alpha',
    { 'idle-prs': { found: [{ subject: '#21', what: 'Pull request #21 has not moved.', clears: 'x' }] } },
    ago(2),
  );
  w.repairs.settle(ago(2));
  assert.ok(own().told, 'other words about it do not ask again');
  assert.equal(w.repairs.repairs().length, 1);
});

test('the pull request of a repair passes the review gate like any other', async () => {
  const w = world();
  const branch = 'coding/k-001-t01-0a1b2c3d';
  const pr = {
    number: 30,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: sha(30),
    baseRefName: 'main',
    headRefName: branch,
    statusCheckRollup: [],
    files: ['src/a.ts'],
  };
  const gate = new ReviewGate({
    reviews: () => w.reviews,
    gh: async (args) => ghAnswer([pr] as never, args),
    repos: () => ['alpha', 'project-harness'],
    viewer: async () => 'voidbrain',
    ownerApproved: () => [],
  });
  const before = await gate.mayLand('alpha', 30, true);
  assert.deepEqual([before.verdict, /no review yet/.test(before.why ?? '')], ['NONE', true]);
  w.reads('alpha', 30, 'APPROVE');
  assert.equal((await gate.mayLand('alpha', 30, true)).verdict, 'APPROVE');
  assert.match((await gate.mayLand('project-harness', 30, true)).why!, /no review yet/);
});

test('a service that the updater looks after is no finding; one whose update failed is', async () => {
  const w = world();
  assert.equal(updaterHas(w.db, 'oven'), false, 'nobody looks after it yet');
  const role = updater(w.db, []);
  for (const at of [ago(1), new Date()]) {
    w.store.watchPoll(at);
    await role.tick(at);
  }
  assert.equal(updaterHas(w.db, 'oven'), true);
  assert.equal(updaterHas(w.db, 'oven', new Date(Date.now() + 4 * HOUR)), false, 'it stopped looking');
  await role.once('oven');
  assert.equal(updaterHas(w.db, 'oven'), true, 'it updates it now');
  w.db.exec("UPDATE updater_runs SET state='failed'");
  assert.equal(updaterHas(w.db, 'oven'), false);
});

test('with repairs switched off none is offered, and one a queue holds goes too', () => {
  const w = world();
  const red = { 'main-ci': { found: [{ subject: 'ci', what: 'CI is red.', clears: 'x' }] } };
  for (const project of ['alpha', 'beta']) w.found.keep(project, red, new Date());
  w.repairs.settle(new Date());
  w.hand();
  const offered = (on: boolean) =>
    repairSteps(
      w.db,
      () => ['alpha', 'beta'],
      () => ({ autoRepair: on }),
    )
      .first()
      .map((n) => n.id);
  assert.deepEqual(offered(true), ['alpha:K-001-T01', 'beta:K-002-T01']);
  assert.deepEqual(offered(false), []);
  w.queues.freeze(1, ['alpha:K-001-T01'], new Date());
  const beside = (on: boolean) =>
    new BesideJobs({
      db: w.db,
      repos: () => ['alpha'],
      jobsPerRepo: () => 3,
      limits: () => ({ autoRepair: on }),
    }).held({ repo: 'alpha', stepId: 'K-001-T01', areas: [] } as unknown as WorkGraphNode, [], new Date());
  assert.equal(beside(true), null);
  assert.equal(beside(false)?.cause, 'repair-off');
  assert.match(jobWaitText(beside(false)!, 'it'), /riparazioni/);
  // The queue let it go: no failed try, and it comes back when the repairs are on again.
  w.queues.progress(1, 'alpha:K-001-T01', { state: 'skipped', note: REPAIRS_OFF }, new Date());
  w.repairs.settle(new Date());
  w.hand();
  assert.deepEqual(offered(true), ['alpha:K-001-T02', 'beta:K-002-T01']);
  assert.equal(w.repairs.repairs()[0]!.misses, 0);
});

test('the owner’s pause of the keepers’ look stops their repairs too', () => {
  const w = world();
  assert.equal(repairsOff(w.db, {}), false);
  const schedules = new Schedules(w.db);
  const own = {
    name: 'Project keepers',
    job: { kind: 'check' as const, check: KEEPER_CHECK },
    when: { hourly: { minute: 30 } },
    timeZone: 'UTC',
  };
  schedules.keepOwn(KEEPERS_SCHEDULE, own, new Date());
  assert.equal(repairsOff(w.db, {}), false);
  w.db.prepare("UPDATE schedules SET state='paused' WHERE id=?").run(KEEPERS_SCHEDULE);
  assert.equal(repairsOff(w.db, {}), true);
  assert.equal(repairsOff(w.db, { autoRepair: false }), true);
});

test('one that somebody has is in hand, not gone; one that is not ours is never made a repair', () => {
  const w = world();
  const held = (r: ReturnType<typeof prReading>) => ('held' in r ? [...(r.held ?? [])].sort() : null);
  const mine = { 1: 'coding/a', 2: 'coding/b' };
  w.lands('alpha', 1);
  assert.deepEqual([w.subjects(w.prs(mine)), held(w.prs(mine))], [['#2'], ['#1']]);
  assert.deepEqual([w.subjects(w.prs(mine, true, [2])), held(w.prs(mine, true, [2]))], [[], ['#1', '#2']]);
  assert.deepEqual(w.subjects(w.prs({ 3: 'coding/c' })), ['#3'], 'a closed one is held by nobody');
});

test('ours are the pull requests of our own account, drafts too, from our own branch, that wait for nobody', () => {
  const pr = (over: object) => ({
    number: 1,
    updated_at: ago(80).toISOString(),
    ref: 'coding/a',
    login: 'voidbrain',
    bot: false,
    draft: false,
    head: 'voidbrain/alpha',
    asks: false,
    ...over,
  });
  const ours = (over: object) => openPrs([pr(over)], 'alpha').get(1)!.ours;
  assert.equal(ours({}), true);
  assert.equal(ours({ draft: true }), true);
  for (const over of [
    { login: 'stranger' },
    { bot: true },
    { head: 'stranger/alpha' },
    { head: null },
    { asks: true },
    { login: undefined },
    { draft: undefined },
  ])
    assert.equal(ours(over), false, JSON.stringify(over));
});
