import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ROLES } from '../src/keeper-duties.ts';
import { KeeperProofs } from '../src/keeper-proofs.ts';
import { KeeperStore } from '../src/keeper.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import type { LiveIndexGraphView } from '../src/live-index.ts';
import { PlanStore, type Plan } from '../src/planner.ts';
import { readPurposeFacts, rolePurpose, type PurposeFacts } from '../src/role-purpose.ts';
import { roleTimesNow } from '../src/role-stalls.ts';
import { roleState, type LastDone } from '../src/role-times.ts';

const NOW = new Date('2026-12-31T12:00:00Z');
const role = (id: string) => ROLES.find((r) => r.id === id)!;
const FINE: PurposeFacts = {
  standingQueues: 0,
  greenPrAgeHours: 0,
  overtakenInOrder: 0,
  runningAgeHours: 1,
  waitingStepAgeHours: 1,
};
const onTime = (): LastDone => ({
  at: new Date(NOW.getTime() - 60_000).toISOString(),
  result: 'done',
  read: 1,
  unread: 0,
  found: 0,
  next: null,
  since: null,
});
const view = (id: string, facts: PurposeFacts) => {
  const r = { ...role(id), step: undefined };
  return rolePurpose(r, onTime(), facts, NOW);
};

test('F-256-T51: a role that ran on time with five standing queues is red', () => {
  const p = view('dispatcher', { ...FINE, standingQueues: 5 });
  assert.equal(p.state, 'filled', 'it ran on time');
  assert.equal(p.red, true);
  assert.equal(p.figure, 5);
  assert.equal(p.limit, 0);
});

test('F-256-T51: a role inside its limit is not red', () => {
  assert.equal(view('dispatcher', FINE).red, false);
});

test('F-256-T51: each purpose is red over its limit', () => {
  assert.equal(view('lander', { ...FINE, greenPrAgeHours: 9 }).red, true);
  assert.equal(view('planner', { ...FINE, overtakenInOrder: 1 }).red, true);
  assert.equal(view('updater', { ...FINE, runningAgeHours: 200 }).red, true);
  assert.equal(view('reviewer', { ...FINE, waitingStepAgeHours: 99 }).red, true);
});

test('F-256-T51: a role that did not run on time is red whatever its figure', () => {
  const r = { ...role('dispatcher'), step: undefined };
  const late = { ...onTime(), at: new Date(NOW.getTime() - 9_999 * 3_600_000).toISOString() };
  assert.equal(roleState(r, late, NOW), 'late');
  assert.equal(rolePurpose(r, late, FINE, NOW).red, true);
});

test('F-256-T51: a role without a purpose figure keeps its state and is not red when filled', () => {
  const p = view('project', { ...FINE, standingQueues: 5 });
  assert.equal(p.figure, null);
  assert.equal(p.red, false);
});

test('F-256-T51: a figure that was not read says so, and is neither reached nor over', () => {
  const said = (standingQueues: number | null) => view('dispatcher', { ...FINE, standingQueues }).reached;
  assert.deepEqual([said(null), said(0), said(1)], ['unread', 'reached', 'over']);
  assert.equal(view('dispatcher', { ...FINE, standingQueues: null }).red, false);
  assert.equal(view('project', FINE).reached, null, 'it has no figure to read');
});

test('F-256-T51: a role whose last run failed or hangs is red, also one with a part still open', () => {
  for (const result of ['failed', 'stuck'] as const)
    for (const step of [undefined, 'F-001-T01'])
      assert.equal(rolePurpose({ ...role('lander'), step }, { ...onTime(), result }, FINE, NOW).red, true, result);
});

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const UNREAD: PurposeFacts = {
  standingQueues: null,
  greenPrAgeHours: null,
  overtakenInOrder: null,
  runningAgeHours: null,
  waitingStepAgeHours: null,
};
const graph = (nodes: object[], unknown: object[] = [], snapshot: string | null = ago(0.1).toISOString()) =>
  ({ state: 'ready', snapshot, unknown, graph: { nodes } }) as unknown as LiveIndexGraphView;
const waiting = (implementedOn: string | null, more = {}) => ({
  kind: 'step',
  status: 'implemented',
  implementedOn,
  ...more,
});
const queue = (n: number) => ({ subject: `Q-0${n}`, what: 'It starts nothing.', clears: 'It starts a step.' });

test('F-256-T51: a base where nothing was looked at knows no figure', () => {
  assert.deepEqual(readPurposeFacts(new DatabaseSync(':memory:'), null, NOW), UNREAD);
});

test('F-256-T51: the queues that stand are those the last look found; an old or failed look is no figure', () => {
  const db = new DatabaseSync(':memory:');
  const keeper = new KeeperStore(db);
  const said = () => readPurposeFacts(db, null, NOW).standingQueues;
  keeper.keep('nerv', { 'queues-stopped': { found: [1, 2, 3, 4, 5].map(queue) } }, ago(1));
  assert.equal(said(), 5);
  keeper.keep('nerv', { 'queues-stopped': { found: [] } }, ago(0.5));
  assert.equal(said(), 0);
  keeper.keep('nerv', { 'queues-stopped': { unread: 'The queues cannot be read here.' } }, ago(0.2));
  assert.equal(said(), null);
  keeper.keep('nerv', { 'queues-stopped': { found: [] } }, ago(9));
  assert.equal(said(), null);
});

test('F-256-T51: the lander counts from when a pull request may land, and one project not read hides no other', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT, merged_as TEXT, proof TEXT, updated TEXT)',
  );
  const rounds = new LandingRounds(db);
  const said = (now = NOW) => readPurposeFacts(db, null, now).greenPrAgeHours;
  const round = (repo: string, hours: number, result: Parameters<LandingRounds['end']>[1]) => {
    rounds.begin(repo, ago(hours));
    rounds.end(repo, result, ago(hours));
  };
  round('alpha', 9, { prs: [{ pr: 1, lands: false, why: 'its checks run' }] });
  assert.equal(said(ago(8.5)), 0, 'what may not land is not the lander’s to land');
  round('alpha', 3, { prs: [{ pr: 1, lands: true, why: 'ready' }] });
  round('alpha', 1, { prs: [{ pr: 1, lands: true, why: 'ready' }] });
  assert.equal(said(), 3);
  round('beta', 1, { error: 'GitHub did not answer' });
  assert.equal(said(), null, 'inside the limit, and beta may hold an older one');
  round('alpha', 1, { prs: [{ pr: 2, lands: true, why: 'ready' }] });
  round('gamma', 6, { prs: [{ pr: 3, lands: true, why: 'ready' }] });
  round('gamma', 1, { prs: [{ pr: 3, lands: true, why: 'ready' }] });
  assert.equal(said(), 6, 'over the limit, whatever beta holds');
});

test('F-256-T51: the updater counts from when main had newer code than what runs', () => {
  const db = new DatabaseSync(':memory:');
  const units = new KeeperStore<'unit-version'>(db, {
    prefix: 'unit:',
    looksAt: () => [{ id: 'unit-version', look: 'hourly' }],
  });
  const proofs = new KeeperProofs(db);
  const said = () => readPurposeFacts(db, null, NOW).runningAgeHours;
  const look = (unit: string, behind: Date | null) => {
    units.keep(unit, { 'unit-version': { found: [] } }, ago(1));
    proofs.keep(unit, 'unit-version', ago(1), { behind: behind?.toISOString() ?? null });
  };
  look('unit:oven', null);
  assert.equal(said(), 0);
  look('unit:lamp', ago(80));
  assert.equal(said(), 80);
  look('unit:lamp', ago(5));
  units.keep('unit:bell', { 'unit-version': { unread: 'It did not answer.' } }, ago(1));
  assert.equal(said(), null);
});

test('F-256-T51: the reviewer counts from the end of the day a step was built; the owner’s steps are not its own', () => {
  const said = (view: LiveIndexGraphView | null) =>
    readPurposeFacts(new DatabaseSync(':memory:'), view, NOW).waitingStepAgeHours;
  assert.equal(said(graph([])), 0);
  assert.equal(said(graph([waiting('2026-12-31')])), 0);
  assert.equal(said(graph([waiting('2026-12-28'), waiting('2026-12-30')])), 60);
  assert.equal(said(graph([waiting('2026-12-01', { status: 'closed' }), waiting('2026-12-01', { lane: 'owner' })])), 0);
  assert.equal(said(graph([waiting(null)])), null, 'nobody knows since when');
  assert.equal(said(graph([waiting(null), waiting('2026-12-28')])), 60);
  assert.equal(said(graph([], [{ repo: 'beta', reason: 'silent' }])), null);
  assert.equal(said({ state: 'off' }), null);
});

test('F-256-T51: the answer of the roles has each purpose beside the last run, from the running base', async () => {
  const db = new DatabaseSync(':memory:');
  new KeeperStore(db).keep('nerv', { 'queues-stopped': { found: [1, 2, 3, 4, 5].map(queue) } }, ago(1));
  const ask = (index: () => Promise<LiveIndexGraphView>) => roleTimesNow(db, [], {}, index, NOW);
  const { purposes, roles } = await ask(async () => graph([waiting('2026-12-28')]));
  assert.deepEqual(Object.keys(purposes!).sort(), ['dispatcher', 'lander', 'planner', 'reviewer', 'updater']);
  const { figure, limit, reached, red } = purposes!['dispatcher']!;
  assert.deepEqual({ figure, limit, reached, red }, { figure: 5, limit: 0, reached: 'over', red: true });
  assert.ok(roles['dispatcher'], 'its last run stands beside it');
  assert.equal(purposes!['reviewer']!.red, true);
  // F-256-T45 finds what was overtaken: until then nobody counts it, and that is said.
  assert.equal(purposes!['planner']!.reached, 'unread');
  // An index that fails takes no other figure with it.
  const without = await ask(() => Promise.reject(new Error('silent')));
  assert.deepEqual([without.purposes!['reviewer']!.reached, without.purposes!['dispatcher']!.figure], ['unread', 5]);
});

test('F-256-T51: a figure older than the rhythm of its role is not read, with its date, never reached', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT, merged_as TEXT, proof TEXT, updated TEXT)',
  );
  const rounds = new LandingRounds(db);
  const keeper = new KeeperStore(db);
  const units = new KeeperStore<'unit-version'>(db, {
    prefix: 'unit:',
    looksAt: () => [{ id: 'unit-version', look: 'hourly' }],
  });
  const look = (at: Date) => {
    rounds.begin('alpha', at);
    rounds.end('alpha', { prs: [] }, at);
    keeper.keep('nerv', { 'queues-stopped': { found: [] } }, at);
    units.keep('unit:oven', { 'unit-version': { found: [] } }, at);
    new KeeperProofs(db).keep('unit:oven', 'unit-version', at, { behind: null });
    return readPurposeFacts(db, graph([], [], at.toISOString()), NOW);
  };
  const said = (facts: PurposeFacts) =>
    ['dispatcher', 'lander', 'updater', 'reviewer'].map((id) => {
      const { reached, figure, readAt } = view(id, facts);
      return { reached, figure, readAt };
    });
  const old = ago(9);
  for (const p of said(look(old))) assert.deepEqual(p, { reached: 'unread', figure: null, readAt: old.toISOString() });
  for (const p of said(look(ago(0.5)))) assert.deepEqual(p, { reached: 'reached', figure: 0, readAt: null });
});

test('F-256-T45: the planner’s count of overtaken steps is a figure when it found some, never a 0 nor an old one', () => {
  const db = new DatabaseSync(':memory:');
  const store = new PlanStore(db);
  const said = (overtaken: number | undefined, hours: number) => {
    store.keep({ at: ago(hours).toISOString(), next: [], look: [], more: {}, overtaken } as unknown as Plan);
    const { overtakenInOrder, readAt } = readPurposeFacts(db, null, NOW);
    return [overtakenInOrder, readAt?.overtakenInOrder ?? null];
  };
  assert.deepEqual(said(3, 1), [3, null]);
  assert.deepEqual(said(undefined, 1), [null, null]);
  // A round compares what changed since the one before it: none found is not "none overtaken".
  assert.deepEqual(said(0, 1), [null, null]);
  assert.deepEqual(said(3, 99), [null, ago(99).toISOString()], 'an old plan says nothing of now');
});

test('F-256-T51: a new look that has no answer does not make an old figure of the lander new', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT, merged_as TEXT, proof TEXT, updated TEXT)',
  );
  const rounds = new LandingRounds(db);
  rounds.end('alpha', {}, ago(9));
  rounds.begin('alpha', ago(9));
  rounds.end('alpha', { prs: [{ pr: 1, lands: true, why: 'ready' }] }, ago(9));
  rounds.begin('alpha', ago(0.1));
  assert.equal(readPurposeFacts(db, null, NOW).greenPrAgeHours, null, 'over the limit nine hours ago, not known now');
});

test('F-256-T51: the answer says that nobody has confirmed the limits', async () => {
  const { purposeLimits } = await roleTimesNow(new DatabaseSync(':memory:'), [], {}, async () => graph([]), NOW);
  assert.equal(purposeLimits, 'proposed');
});
