import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dutyProblems } from '../src/duty-problems.ts';
import { DUTIES, FINDING_KINDS, ROLES, type Duty, type ProjectRole } from '../src/keeper-duties.ts';
import { enforcement } from '../src/duty-types.ts';
import { roleState, type LastDone } from '../src/role-times.ts';

const without = (id: string) => DUTIES.filter((d) => d.id !== id);
const changed = (id: string, change: Record<string, unknown>) =>
  DUTIES.map((d) => (d.id === id ? { ...d, ...change } : d)) as Duty[];

const NONE: LastDone = { at: null, result: null, read: 0, unread: 0, found: 0, next: null, since: null };

test('F-256-T12: the table of duties holds: each has who does it and what it may cost', () => {
  assert.deepEqual(dutyProblems(DUTIES), []);
});

test('F-256-T12: a duty nobody does, or nobody known, is refused', () => {
  assert.match(dutyProblems(changed('main-ci', { by: undefined })).join('\n'), /main-ci: nobody does it/);
  assert.match(dutyProblems(changed('main-ci', { by: 'somebody' })).join('\n'), /main-ci: nobody does it/);
});

test('F-256-T12: a duty without a cost, or plain code that costs, is refused', () => {
  assert.match(dutyProblems(changed('main-ci', { cost: undefined })).join('\n'), /main-ci: it does not say what/);
  assert.match(dutyProblems(changed('main-ci', { cost: 'subscription' })).join('\n'), /main-ci: plain code costs/);
});

test('F-256-T12: a repair reviewed by the one who made it, or by nobody, is refused', () => {
  assert.match(dutyProblems(changed('repair', { reviewedBy: 'claude' })).join('\n'), /repair: reviewed by the one/);
  assert.match(dutyProblems(changed('repair', { reviewedBy: undefined })).join('\n'), /repair: nobody reviews/);
});

test('F-256-T12: a kind of finding that no duty looks for is refused, and so is a duty named twice', () => {
  for (const kind of FINDING_KINDS)
    assert.match(dutyProblems(without(kind)).join('\n'), new RegExp(`${kind}: no duty looks for it`));
  assert.match(dutyProblems([...DUTIES, DUTIES[0]!]).join('\n'), /named twice/);
});

test('F-256-T12: the keeper gives a review finding its outcome, and another reads it', () => {
  assert.equal(DUTIES.find((d) => d.id === 'finding-outcome')?.reviewedBy, 'reviewer');
  assert.match(
    dutyProblems(changed('finding-outcome', { reviewedBy: 'claude' })).join('\n'),
    /finding-outcome: reviewed by the one/,
  );
});

test('F-256-T12: a look is plain code: no finding comes from a model', () => {
  assert.match(dutyProblems(changed('coverage', { by: 'claude', cost: 'subscription' })).join('\n'), /only plain code/);
});

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const TASKS = 'docs/work/tasks/';
const steps = new Map(
  readdirSync(TASKS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), String(json(TASKS + f)['status'])]),
);
/** Who judges a rule or a procedure, as the answers of this project and of the harness say it. */
const judges = ['docs/rules-enforced.json', 'tools/rules-enforced.json'].flatMap((path) =>
  ['rules', 'procedures']
    .flatMap((part) => Object.values((json(path)[part] ?? {}) as Record<string, { by?: string; who?: string }>))
    .flatMap((a) => (a.by === 'judgement' ? [a.who ?? ''] : [])),
);
const role = (id: string, change: Record<string, unknown>) =>
  ROLES.map((r) => (r.id === id ? { ...r, ...change } : r)) as ProjectRole[];
const said = (roles: readonly ProjectRole[], repo = { steps, judges }) => dutyProblems(DUTIES, roles, repo).join('\n');

test('F-256-T15: every role has who does it and how that is seen, or an open step that will', () => {
  assert.ok(judges.length > 20, 'the answers were read');
  assert.equal(said(ROLES), '');
  for (const r of ROLES)
    for (const path of [r.seen && 'check' in r.seen.evidence ? r.seen.evidence.check : null, r.held?.test])
      if (path) assert.ok(existsSync(path), path);
});

test('F-256-T15: a role somebody has names the hours it may stay unseen, or says why it has none', () => {
  const { seen } = ROLES.find((r) => r.id === 'reviewer')!;
  const { within: _, ...bare } = seen!;
  assert.match(said(role('reviewer', { seen: bare })), /reviewer: it has no time limit and does not say why/);
  assert.match(said(role('reviewer', { seen: { ...bare, within: 0 } })), /reviewer: it has no time limit/);
  assert.match(said(role('reviewer', { seen: { ...bare, noLimit: { en: 'x', it: '' } } })), /reviewer: it has no time/);
  assert.equal(said(role('reviewer', { seen: { ...bare, noLimit: { en: 'x', it: 'y' } } })), '');
  assert.match(
    said(role('reviewer', { seen: { ...bare, within: 1, noLimit: { en: 'x', it: 'y' } } })),
    /reviewer: it has a time limit and says why it has none/,
  );
});

// Filled since: the planner and the researcher.
test('F-256-T15: the roles of the page and the eight new ones are in the table, and those nobody fills are open', () => {
  const open = ['estimator'];
  const reviewers = ['security-reviewer', 'interface-reviewer'];
  const page = [
    'planner',
    'researcher',
    'harness',
    'project',
    'bricks',
    'coordinator',
    'scheduler',
    'dispatcher',
    'project-keeper',
    'kaji',
  ];
  const ids = ROLES.map((r) => r.id);
  for (const id of [
    'lander',
    ...open,
    ...reviewers,
    ...page,
    'coding-pilots',
    'reviewer',
    'eva-machines',
    'misato',
    'owner',
  ])
    assert.ok(ids.includes(id), id);
  for (const r of ROLES.filter((x) => [...open, ...reviewers].includes(x.id))) assert.equal(roleState(r, null), 'open');
});

test('F-256-T15: a role that nothing carries out and no step will fill is refused', () => {
  assert.match(
    said(role('scheduler', { by: undefined, seen: undefined, step: undefined })),
    /scheduler: nothing carries it out/,
  );
  assert.match(
    said(role('scheduler', { by: [], seen: undefined, step: undefined })),
    /scheduler: nothing carries it out/,
  );
  assert.match(said(role('estimator', { step: undefined })), /estimator: nothing carries it out/);
  assert.match(said(role('scheduler', { by: ['somebody'] })), /scheduler: nobody known carries it out/);
});

test('F-256-T15: a role somebody has and nothing sees done is refused, and so is the other way round', () => {
  assert.match(said(role('scheduler', { seen: undefined })), /scheduler: nothing sees that it is done/);
  assert.match(said(role('estimator', { seen: ROLES[0]!.seen })), /estimator: seen done, and nobody carries it out/);
  const unknown = { evidence: { duty: 'wind' }, how: { en: 'a', it: 'b' } };
  assert.match(said(role('scheduler', { seen: unknown })), /scheduler: no duty looks for wind/);
});

test('F-256-T15: a role whose step is closed, or is not in the backlog, is refused', () => {
  for (const status of ['implemented', 'verified', 'closed']) {
    const closed = { steps: new Map(steps).set('F-258-T10', status), judges };
    assert.match(said(ROLES, closed), /estimator: its step F-258-T10 is closed/);
  }
  assert.match(said(role('estimator', { step: 'F-999-T99' })), /estimator: its step F-999-T99 is not in the backlog/);
});

test('F-256-T15: a judge no role knows is refused, and so is a duty of no role', () => {
  assert.match(said(ROLES, { steps, judges: ['the lamp lighter'] }), /the lamp lighter: judges a rule/);
  assert.match(dutyProblems(changed('main-ci', { role: 'nobody' })).join('\n'), /main-ci: no role has it/);
  assert.match(said([...ROLES, ROLES[0]!]), /named twice/);
  assert.match(said(role('kaji', { never: { en: 'x', it: '' } })), /kaji: its words are missing/);
});

test('F-256-T15: a role is filled only when it was seen done in its time', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const keeper: ProjectRole = { ...ROLES.find((r) => r.id === 'project-keeper')!, step: undefined };
  const at = (hours: number): LastDone => ({
    ...NONE,
    at: new Date(now.getTime() - hours * 3_600_000).toISOString(),
    result: 'done',
  });
  assert.equal(roleState(keeper, at(1), now), 'filled');
  assert.equal(roleState(keeper, at(9), now), 'late');
  assert.equal(roleState(keeper, null, now), 'unknown');
  assert.equal(roleState(keeper, NONE, now), 'unknown');
  assert.equal(roleState(keeper, { ...at(1), unread: 2, result: 'partly' }, now), 'partly');
  assert.equal(roleState({ ...keeper, step: 'F-258-T10' }, at(1), now), 'part');
});

test('F-256-T15: a role says how far it reaches, and what it does with what belongs to no project', () => {
  for (const reach of [undefined, 'everywhere'])
    assert.match(said(role('kaji', { reach })), /kaji: it does not say how far it reaches/);
  for (const outside of [undefined, { en: 'An idea', it: '' }])
    assert.match(said(role('kaji', { outside })), /kaji: it does not say what it does with what belongs to no project/);
  const reach = (of: string) => ROLES.filter((r) => r.reach === of).map((r) => r.id);
  assert.deepEqual(reach('project'), ['project', 'project-keeper', 'lander']);
  assert.deepEqual(reach('machine'), ['dispatcher', 'eva-machines', 'updater', 'machine-keeper']);
  assert.deepEqual(reach('change'), ['coding-pilots', 'reviewer', 'security-reviewer', 'interface-reviewer']);
});

test('F-256-T15: a role says what starts it, and how often', () => {
  for (const when of [undefined, { rhythm: 'sometimes', say: { en: 'a', it: 'b' } }])
    assert.match(said(role('kaji', { when })), /kaji: it does not say when it acts/);
  assert.match(said(role('kaji', { when: { rhythm: 'weekly', say: { en: 'a', it: '' } } })), /it does not say when/);
});

test('F-256-T15: every role is enforced: one nothing holds needs an open step that will', () => {
  const of = (id: string) => enforcement(ROLES.find((r) => r.id === id)!);
  for (const id of ['harness', 'project', 'bricks', 'dispatcher', 'eva-machines', 'owner', 'reviewer'])
    assert.equal(of(id), 'refused');
  for (const id of ['coordinator', 'coding-pilots', 'scheduler', 'project-keeper', 'lander'])
    assert.equal(of(id), 'late');
  // Honest exceptions, each with its open step: nobody is told when one of them stops.
  const none = ROLES.filter((r) => enforcement(r) === 'no').map((r) => r.id);
  assert.deepEqual(none, ['misato']);
  for (const id of none) assert.match(said(role(id, { step: undefined })), new RegExp(`${id}: nothing enforces it`));
  assert.match(said(role('dispatcher', { held: undefined })), /dispatcher: nothing enforces it/);
  assert.equal(of('kaji'), 'open', 'not built is not enforced');
  assert.match(said(role('kaji', { held: ROLES[0]!.held })), /kaji: held, and nobody carries it out/);
});

test('F-256-T15: only a run that is done or found something fills a role', () => {
  const now = new Date('2026-12-30T12:00:00.000Z');
  const last = { ...NONE, at: '2026-12-30T11:59:00.000Z' };
  const of = (result: LastDone['result']) =>
    roleState(
      ROLES.find((r) => r.id === 'eva-machines')!,
      { ...last, result },
      now,
    );
  for (const result of ['failed', 'partly', 'stuck', 'late', 'unproven'] as const) assert.equal(of(result), result);
  for (const result of ['done', 'found'] as const) assert.equal(of(result), 'filled');
  assert.equal(of(null), 'unknown');
});
