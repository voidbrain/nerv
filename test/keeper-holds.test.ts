// F-256-T13: what a repair of the keepers may claim, how often it is tried, and what NERV could not read. The cases of a
// reader who ran them: somebody has the finding in hand, it goes and comes back, its words move, nobody answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkGraphNode } from '../src/live-index.ts';
import { MODEL_TIMEOUT_MS } from '../src/model.ts';
import { RuntimeRoutes, type RuntimeRoutesHost } from '../src/runtime-routes.ts';
import { at, keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';

const RED = [one('CI on main is red.', 'ci')];
const day = (n: number, hour = '10:00') => `2030-03-${String(n).padStart(2, '0')}T${hour}:00Z`;
const T1 = 'alpha:K-001-T01';
const tickets = (s: ReturnType<typeof keeperWorld>) => s.offered().map((n) => n.id);

test('a finding somebody has in hand is neither gone nor offered, and its running repair goes on', async () => {
  const s = keeperWorld();
  const pr = [one('Pull request #4 has not moved.', '#4')];
  s.look('alpha', 'idle-prs', pr);
  await s.tick(NIGHT);
  s.queues.freeze(1, [T1], at(NIGHT));
  s.look('alpha', 'idle-prs', { found: [], held: ['#4', '#5'] }, day(10, '02:00'));
  await s.tick(day(10, '02:00'));
  const [o, ...more] = s.outcome();
  assert.deepEqual([o!.outcome, o!.cleared, more.length], ['repair', null, 0], 'one nobody knew before is not added');
  assert.deepEqual(tickets(s), [T1]);
  assert.deepEqual(s.found.view(at(day(10, '02:00')))[0]!.findings, [], 'nobody is asked to look at it');
  // Not begun, it is not offered while somebody has it.
  const w = keeperWorld();
  w.look('alpha', 'idle-prs', pr);
  await w.tick(NIGHT);
  w.look('alpha', 'idle-prs', { found: [], held: ['#4'] }, day(10, '02:00'));
  await w.tick(day(10, '02:00'));
  assert.deepEqual([tickets(w), w.outcome()[0]!.outcome], [[], 'repair']);
  w.look('alpha', 'idle-prs', pr, day(10, '03:00'));
  await w.tick(day(10, '03:00'));
  assert.deepEqual(tickets(w), [T1]);
});

test('repaired is said only of a finding that a look read and no longer had after the repair’s own merge', async () => {
  let merged: string | null = null;
  const s = keeperWorld({ merged: async () => merged });
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, { state: 'done', pr: 7 }, day(10, '02:00'));
  s.look('alpha', 'main-ci', [], day(10, '03:00'));
  await s.tick(day(10, '03:05'));
  assert.equal(s.outcome()[0]!.outcome, 'by-itself', 'its pull request is still open: somebody else did it');

  merged = day(10, '04:00');
  const w = keeperWorld({ merged: async () => merged });
  w.look('alpha', 'main-ci', RED);
  await w.tick(NIGHT);
  w.work(T1, { state: 'done', pr: 7 }, day(10, '02:00'));
  w.look('alpha', 'main-ci', [], day(10, '05:00'));
  await w.tick(day(10, '05:05'));
  assert.deepEqual([w.outcome()[0]!.outcome, w.outcome()[0]!.cleared], ['repair', '2030-03-10T05:00:00.000Z']);
});

test('the time to be seen begins with the merge, and a pull request closed unmerged was a try', async () => {
  let merged: string | null = null;
  const s = keeperWorld({ merged: async () => merged });
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, { state: 'done', pr: 7 }, day(10, '02:00'));
  s.look('alpha', 'main-ci', RED, day(14));
  await s.tick(day(14));
  assert.deepEqual([tickets(s), s.round.repairs.repairs()[0]!.state], [[], 'ended'], 'four days, still open');
  merged = day(14, '11:00');
  await s.tick(day(14, '12:00'));
  await s.tick(day(17, '12:00'));
  assert.deepEqual(tickets(s), [], 'nobody looked since the merge');
  s.look('alpha', 'main-ci', RED, day(17, '13:00'));
  await s.tick(day(17, '13:00'));
  assert.deepEqual(tickets(s), ['alpha:K-001-T02']);
  merged = 'closed';
  s.work('alpha:K-001-T02', { state: 'done', pr: 8 }, day(17, '14:00'));
  await s.tick(day(17, '15:00'));
  assert.equal(s.outcome()[0]!.outcome, 'stopped');
});

test('a finding tried twice in 14 days stops whatever is said of it, asks once, and may be tried again after them', async () => {
  const s = keeperWorld();
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, 'failed', day(10, '02:00'));
  await s.tick(day(10, '02:10'));
  s.work('alpha:K-001-T02', 'failed', day(10, '04:00'));
  await s.tick(day(10));
  assert.deepEqual([s.outcome()[0]!.outcome, s.told.length], ['stopped', 1]);
  s.look('alpha', 'main-ci', [one('No CI run on main has ended.', 'ci')], day(11));
  await s.tick(day(11));
  // Gone and back: it is the same finding.
  s.look('alpha', 'main-ci', [], day(12));
  await s.tick(day(12));
  s.look('alpha', 'main-ci', RED, day(13));
  await s.tick(day(13));
  await s.tick(day(14));
  assert.deepEqual([s.outcome()[0]!.outcome, tickets(s), s.told.length], ['stopped', [], 1]);
  s.look('alpha', 'main-ci', RED, day(25));
  await s.tick(day(25));
  assert.equal(tickets(s).length, 1, 'both tries are older than 14 days');
});

test('one job that failed is one try, however its step ended', async () => {
  const s = keeperWorld();
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, 'failed', day(10, '02:00'));
  await s.tick(day(10, '02:10'));
  await s.tick(day(10, '02:20'));
  assert.deepEqual(tickets(s), ['alpha:K-001-T02']);
});

test('red, green and red again every few hours starts no more than two jobs in a fortnight', async () => {
  const s = keeperWorld();
  let begun = 0;
  for (let h = 0; h < 7 * 24; h++) {
    const now = new Date(at(NIGHT).getTime() + h * 3_600_000).toISOString();
    s.look('alpha', 'main-ci', h % 4 === 3 ? [] : RED, now);
    await s.tick(now);
    for (const n of s.offered()) {
      begun++;
      s.work(n.id, { state: 'done', pr: 100 + begun }, now);
    }
  }
  assert.equal(begun, 2);
});

test('the tries of one finding do not stop another of the same repair', async () => {
  const s = keeperWorld();
  const step = (n: number) => one(`Waits on work that is done: ${n}.`, `alpha:F-00${n}-T01`);
  s.look('alpha', 'waits-on-done', [step(1)]);
  await s.tick(NIGHT);
  s.work(T1, 'failed', day(10, '02:00'));
  await s.tick(day(10, '02:03'));
  s.look('alpha', 'waits-on-done', [step(1), step(2)], day(10, '02:05'));
  await s.tick(day(10, '02:10'));
  s.work('alpha:K-001-T02', 'failed', day(10, '03:00'));
  await s.tick(day(10, '03:10'));
  const states = Object.fromEntries(s.outcome().map((o) => [o.subject, o.outcome]));
  assert.deepEqual(states, { 'alpha:F-001-T01': 'stopped', 'alpha:F-002-T01': 'repair' });
  assert.deepEqual(tickets(s), ['alpha:K-001-T03']);
});

// F-185-T48: a repair whose text no start could hold was skipped by hand, and that counted as a try of it.
test('a repair skipped before any job of it ran is no try: it comes back an hour later, as often as that happens', async () => {
  const s = keeperWorld();
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  for (const [n, hour] of [2, 4, 6].entries()) {
    const step = `alpha:K-001-T0${n + 1}`;
    const now = day(10, `0${hour}:00`);
    s.queues.freeze(n + 1, [step], at(now));
    s.queues.progress(n + 1, step, { state: 'skipped', note: 'too long for one start' }, at(now));
    await s.tick(now);
    assert.deepEqual([s.round.repairs.repairs()[0]!.misses, s.outcome()[0]!.outcome], [0, 'repair']);
    assert.deepEqual(s.round.repairs.nodes(['alpha'], 2, at(day(10, `0${hour}:30`))), [], 'not at once');
    const later = s.round.repairs.nodes(['alpha'], 2, at(day(10, `0${hour + 1}:05`)));
    assert.deepEqual(
      later.map((x) => x.id),
      [`alpha:K-001-T0${n + 2}`],
    );
  }
});

const only = (nodes: Partial<WorkGraphNode>[]) => ({ nodes: nodes as WorkGraphNode[], projects: ['alpha'] });

test('nobody answers for eight days: each is said, and none of it is a try', async () => {
  const nothing = 'outcome: nothing | proof: docs/page.md | why: The page says so.';
  const step = 'outcome: step | proof: alpha:F-001-T01';
  const down = () => Promise.reject(new Error('asleep'));
  const cases = [
    { note: nothing, over: { read: down }, what: 'second-reader' },
    { note: nothing, over: { read: async () => ({ model: 'small-local', text: '' }) }, what: 'second-reader' },
    { note: nothing, over: { proof: down }, what: 'clone:alpha' },
    { note: step, over: { graph: async () => null }, what: 'live-index' },
    { note: step, over: { graph: async () => only([]) }, what: 'live-index' },
    { note: null, over: { merged: down }, what: 'merged:alpha' },
  ];
  for (const { note, over, what } of cases) {
    const s = keeperWorld(over);
    s.look('alpha', 'main-ci', RED);
    await s.tick(NIGHT);
    s.work(T1, note ? { state: 'skipped', note } : { state: 'done', pr: 7 }, day(10, '02:00'));
    for (let d = 10; d <= 18; d++) {
      s.look('alpha', 'main-ci', RED, day(d));
      await s.tick(day(d));
    }
    const label = `${what} ${note}`;
    assert.deepEqual([s.outcome()[0]!.outcome, tickets(s)], ['repair', []], label);
    assert.equal(s.round.repairs.repairs()[0]!.misses, 0, label);
    const said = s.round.unread().find((u) => u.what === what);
    assert.ok(said && said.since <= at(day(10)).toISOString(), `${label}: ${JSON.stringify(s.round.unread())}`);
  }
});

test('a local model that never answers holds the round for its limit only: the rest is done, and it is asked again', async (t) => {
  let asked = 0;
  // As src/process-client.ts: a call without an answer ends at the limit it was given.
  const host = {
    modelCall: (_method: string, _params: unknown, timeoutMs: number) => (
      asked++,
      new Promise((_, no) => setTimeout(() => no(new Error('the model did not answer in time')), timeoutMs))
    ),
  } as unknown as RuntimeRoutesHost;
  const model = new RuntimeRoutes(host).explainModel();
  const s = keeperWorld({
    read: (ask) => model.ask({ ...ask, privacy: 'local-only', route: 'local', think: false }),
    solution: { repositories: async () => ({ names: ['lantern'] }), settings: async () => ({ names: [] }) },
  });
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, { state: 'skipped', note: 'outcome: nothing | proof: docs/page.md | why: It is so.' }, day(10, '02:00'));
  s.look('beta', 'main-ci', RED, day(10));

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turn = () => new Promise(setImmediate);
  let over = false;
  const round = s.tick(day(10)).then(() => (over = true));
  while (!asked) await turn();
  t.mock.timers.tick(MODEL_TIMEOUT_MS - 1);
  await turn();
  assert.equal(over, false, 'it has its whole time');
  t.mock.timers.tick(1);
  await round;
  t.mock.timers.reset();
  assert.ok(MODEL_TIMEOUT_MS <= 120_000, 'the next look waits for it');
  assert.deepEqual(
    s.round.unread().map((u) => [u.what, u.why]),
    [['second-reader', 'the model did not answer in time']],
  );
  assert.deepEqual([s.outcome()[0]!.outcome, s.round.repairs.repairs()[0]!.misses], ['repair', 0], 'it is no try');
  assert.equal(s.outcome('beta')[0]!.outcome, 'repair', 'the finding after it has its repair');
  assert.equal(s.offered().length, 1);
  assert.equal(s.told.length, 1, 'and the owner has the message of the day');

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const next = s.tick(day(10, '10:05'));
  while (asked < 2) await turn();
  t.mock.timers.tick(MODEL_TIMEOUT_MS);
  await next;
});

test('while NERV cannot read whether it is merged, a finding that went waits too', async () => {
  let down = true;
  const s = keeperWorld({
    merged: async () => (down ? Promise.reject(new Error('refused')) : day(10, '02:30')),
  });
  s.look('alpha', 'main-ci', RED);
  await s.tick(NIGHT);
  s.work(T1, { state: 'done', pr: 7 }, day(10, '02:00'));
  s.look('alpha', 'main-ci', [], day(10, '03:00'));
  await s.tick(day(10, '03:05'));
  assert.equal(s.outcome()[0]!.cleared, null);
  down = false;
  await s.tick(day(10, '04:05'));
  assert.deepEqual([s.outcome()[0]!.outcome, s.round.unread()], ['repair', []], 'what is read again is said no more');
});

test('a look for the solution that is refused is said', async () => {
  const s = keeperWorld({
    solution: { repositories: async () => ({ unread: 'refused' }), settings: async () => ({ names: [] }) },
  });
  await s.tick(day(10));
  assert.deepEqual(
    s.round.unread().map((u) => [u.what, u.why]),
    [['solution:repository', 'refused']],
  );
});

test('the day’s message is Italian under Italian headings, without the IDs of the backlog', async () => {
  const s = keeperWorld({ language: () => 'it' });
  s.look('alpha', 'main-ci', RED);
  s.look('beta', 'waits-on-done', [
    one('Waits on work that is done: beta:F-001-T02 waits on F-003-T01.', 'beta:F-001-T02'),
  ]);
  await s.tick(NIGHT);
  for (const step of [T1, 'beta:K-002-T01']) s.work(step, 'failed', day(10, '02:00'));
  await s.tick(day(10, '02:10'));
  for (const step of ['alpha:K-001-T02', 'beta:K-002-T02']) s.work(step, 'failed', day(10, '03:00'));
  await s.tick(day(10));
  const [text] = s.told as [string];
  assert.match(text, /alpha: La CI su main è rossa\./);
  assert.match(text, /beta: Aspetta un lavoro già fatto/);
  assert.doesNotMatch(text, /[BFK]-\d{3}|waits on/);
});
