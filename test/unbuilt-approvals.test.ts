// A yes of the owner with no step behind it is a finding with its date (F-256-T16). Neutral invented pages and steps;
// the first two cases have the form of two that happened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planStep, unbuiltApprovals, type PlanPage } from '../src/unbuilt-approvals.ts';
import { approvalReading } from '../src/plan-reader.ts';
import { rulesClones } from './fixtures/rules-clones.ts';

const step = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  title: 'Build the lamp',
  goal: 'The lamp shines',
  status: 'closed',
  category: 'code',
  acceptance: [],
  ...more,
});
const plan = (project: string, ...steps: Record<string, unknown>[]) => steps.map((s) => planStep(project, s)!);
const page = (text: string, path = 'docs/ideas/kite.md'): PlanPage => ({ project: 'alpha', path, text });
const found = (text: string, steps: ReturnType<typeof plan>, path?: string) =>
  unbuiltApprovals('alpha', [page(text, path)], steps);

const KITE = `# A kite that films

Owner, 2026-12-10, in chat: "a new project for this?". Evaluated the same day (F-007-T06).

## Owner decisions

- K0. Create the project once beta:F-006-T01 has landed? Recommended: yes.

**Answered 2026-12-10, owner in chat: "k questions ok"**: K0 to K6 as recommended. K0: the repository is created
once beta:F-006-T01 has landed.
`;
const asked = step('F-007-T03', {
  title: 'Owner: decide each idea',
  category: 'owner-check',
  effort: { ownerKind: 'decision' },
  acceptance: ['2026-12-14: every idea of docs/ideas/kite.md has a decision, closed'],
});
const evaluated = step('F-007-T06', {
  title: 'Evaluate the kite',
  category: 'research',
  acceptance: ['docs/ideas/kite.md, 2026-12-13'],
});
const condition = (status: string) =>
  plan('beta', step('F-006-T01', { status, acceptance: ['2026-12-14, closed: it works'] }));

test('an idea agreed "once X has landed" is a finding from the day X landed, until a step carries it out', () => {
  const before = plan('alpha', asked, evaluated);
  assert.deepEqual(found(KITE, [...before, ...condition('ready')]), [], 'X has not landed: nothing is late');
  assert.deepEqual(found(KITE, before), [], 'nobody knows X: nothing is said');
  const [f, ...more] = found(KITE, [...before, ...condition('closed')]);
  assert.equal(more.length, 0);
  assert.equal(f!.since, '2026-12-14T00:00:00.000Z');
  assert.match(f!.what, /docs\/ideas\/kite\.md: agreed on 2026-12-10, its condition met on 2026-12-14/);
  const builds = step('F-001-T01', { status: 'planned', acceptance: ['The plan is docs/ideas/kite.md of alpha'] });
  assert.deepEqual(found(KITE, [...before, ...condition('closed'), ...plan('kite', builds)]), []);
  assert.equal(
    found(KITE.replace('landed.\n', 'landed: kite:F-001-T01.\n'), [
      ...before,
      ...condition('closed'),
      ...plan('kite', step('F-001-T01', { status: 'planned' })),
    ]).length,
    0,
  );
});

const REVIEWS = `# Two more reviews

**Decided 2026-12-07 (F-180-T02).**

## Owner decision (2026-12-07, F-180-T02)

- **1. News from outside:** **Yes.** Build it in the template.
- **2. Better lamps:** **Yes.** Build it here (F-180-T03).
`;
const reviews = plan(
  'alpha',
  step('F-180-T01', { title: 'Design: two more reviews', acceptance: ['docs/decisions/reviews.md, 2026-12-10'] }),
  step('F-180-T02', { title: 'Owner decision: yes or no on each', effort: { ownerKind: 'decision' } }),
  step('F-180-T03', { title: 'Build Better lamps', acceptance: ['2026-12-07: News from outside and Better lamps'] }),
);

test('of two reviews agreed on one day, the one that no step builds is the finding', () => {
  const [f, ...more] = found(REVIEWS, reviews, 'docs/decisions/reviews.md');
  assert.equal(more.length, 0);
  assert.equal(f!.since, '2026-12-07T00:00:00.000Z');
  assert.match(f!.what, /News from outside$/);
  const named = REVIEWS.replace('the template.', 'the template (F-256-T16).');
  const later = plan('alpha', step('F-256-T16', { status: 'planned', title: 'A researcher looks outside' }));
  assert.deepEqual(found(named, [...reviews, ...later], 'docs/decisions/reviews.md'), []);
});

test('a question, a recommendation, a kept idea and a yes without a day are no finding', () => {
  for (const text of [
    '## Owner decisions\n\n- 2026-12-10: build it? Recommendation: **yes**.',
    'Owner 2026-12-14: "ok, keep as an idea": the kite waits.',
    'Owner 2026-12-14: "yes". Nothing to build: it was only a question.',
    'The owner said "ok".',
    'Nothing runs until the owner approves; 2026-12-10.',
  ])
    assert.deepEqual(found(text, []), [], text);
  assert.equal(found('Owner 2026-12-14 in chat: "ok" to the kite.', []).length, 1);
});

test('a record with an open step is in hand; one whose steps were all closed before the yes is not', () => {
  const record = 'Owner 2026-12-14 in chat: "ok" to a second lamp.';
  const path = 'docs/work/records/F-020.md';
  const closed = (day: string) => plan('alpha', step('F-020-T01', { acceptance: [`${day}, closed`] }));
  assert.equal(found(record, closed('2026-12-01'), path).length, 1);
  assert.deepEqual(found(record, closed('2026-12-15'), path), []);
  assert.deepEqual(
    found(record, plan('alpha', step('F-020-T02', { status: 'planned', category: 'research' })), path),
    [],
  );
});

test('a yes written only in the step that asked for it is found too', () => {
  const only = step('F-030-T01', {
    title: 'Owner: a second lamp?',
    effort: { ownerKind: 'decision' },
    acceptance: ['2026-12-09, owner in chat: "ok, build it"'],
  });
  const [f] = unbuiltApprovals('alpha', [], plan('alpha', only));
  assert.match(f!.what, /F-030-T01\.json: agreed on 2026-12-09/);
  const next = step('F-030-T02', { status: 'planned' });
  assert.deepEqual(unbuiltApprovals('alpha', [], plan('alpha', only, next)), []);
});

test('the pages and steps are read from the clones, in every project, and what cannot be read is said', async (t) => {
  const c = rulesClones();
  t.after(c.close);
  const file = (s: Record<string, unknown>) => ({
    [`docs/work/tasks/${String(s.id)}.json`]: JSON.stringify(s, null, 2),
  });
  c.commit('alpha', { 'docs/ideas/kite.md': KITE, ...file(asked), ...file(evaluated) });
  c.commit('beta', file(step('F-006-T01', { acceptance: ['2026-12-14, closed'] })));
  const read = (...projects: string[]) => approvalReading(c.clones, 'alpha', projects);
  const first = await read('alpha', 'beta');
  assert.ok('found' in first && first.found.length === 1, JSON.stringify(first));
  assert.deepEqual(await approvalReading(c.clones, 'beta', ['alpha', 'beta']), { found: [] });
  c.commit('kite', file(step('F-001-T01', { status: 'planned', acceptance: ['From docs/ideas/kite.md'] })));
  assert.deepEqual(await read('alpha', 'beta', 'kite'), { found: [] });
  const silent = await read('alpha', 'beta', 'gamma');
  assert.ok('unread' in silent && silent.unread.includes('gamma'), JSON.stringify(silent));
  c.commit('bare', { 'README.md': 'nothing else' });
  assert.deepEqual(await approvalReading(c.clones, 'bare', []), { found: [] });
});
