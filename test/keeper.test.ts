// F-256-T12: the free look, with invented projects: each kind of finding is seen, cleared and not told twice, and what
// could not be read is never green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  frictionReading,
  gapReading,
  healthReadings,
  idlePrReading,
  KeeperStore,
  type ProjectReadings,
  type Reading,
} from '../src/keeper.ts';
import { FINDING_KINDS, looksAt, type FindingKind } from '../src/keeper-duties.ts';
import { readHealthAnswer, type ProjectHealth } from '../src/workshop-health.ts';

const now = new Date('2030-03-10T12:00:00Z');
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const fine = (kind: string) => ({ kind, last: '2030-03-10', next: null, state: 'fine' as const, evidence: null });
const health = (change: Partial<ProjectHealth> = {}): ProjectHealth => ({
  repo: 'alpha',
  harnessVersion: '3.1.0',
  lastAudit: '2030-03-08',
  readAt: '2030-03-10T11:50:00.000Z',
  reviews: [{ kind: 'audit', last: '2030-03-08', days: 7, due: '2030-03-15', overdue: false }],
  activities: ['ci', 'coverage', 'backlog-freshness', 'security-alerts'].map(fine),
  harnessOptIns: {
    builtViews: 'absent',
    jsonRecords: 'on',
    axePerRoute: 'on',
    entities: 'on',
    auditEnforced: 'on',
    coverageEnforced: 'on',
    pinnedCiActions: 'absent',
    workOrder: 'on',
    estimates: 'on',
  },
  ...change,
});
const withActivity = (kind: string, state: 'due' | 'overdue' | 'never run' | 'unknown') =>
  health({ activities: health().activities!.map((a) => (a.kind === kind ? { ...a, state } : a)) });
const found = (r: Reading | undefined) => (r && 'found' in r ? r.found : assert.fail(`not read: ${JSON.stringify(r)}`));
const unread = (r: Reading | undefined) => (r && 'unread' in r ? r.unread : assert.fail(`read: ${JSON.stringify(r)}`));
const HEALTH_KINDS = [
  'main-ci',
  'checks-off',
  'late-reviews',
  'coverage',
  'steps-not-closed',
  'security-alerts',
] as const;

test('F-256-T12: a project in order has no finding from the live index', () => {
  const r = healthReadings(health(), now);
  assert.deepEqual(Object.keys(r).sort(), [...HEALTH_KINDS].sort());
  for (const kind of HEALTH_KINDS) assert.deepEqual(found(r[kind]), [], kind);
});

test('F-256-T12: each kind of finding of the live index is seen, with what clears it', () => {
  const cases: [FindingKind, ProjectHealth, RegExp][] = [
    ['main-ci', withActivity('ci', 'overdue'), /CI on main is red/],
    ['main-ci', withActivity('ci', 'never run'), /No CI run/],
    ['checks-off', health({ harnessOptIns: { ...health().harnessOptIns!, auditEnforced: 'off' } }), /audit/],
    ['coverage', withActivity('coverage', 'never run'), /coverage/i],
    ['coverage', health({ activities: health().activities!.filter((a) => a.kind !== 'coverage') }), /not measured/],
    ['steps-not-closed', withActivity('backlog-freshness', 'overdue'), /not closed/],
    ['security-alerts', withActivity('security-alerts', 'due'), /security alerts/i],
  ];
  for (const [kind, project, words] of cases) {
    const [f, ...more] = found(healthReadings(project, now)[kind]);
    assert.equal(more.length, 0, kind);
    assert.match(f!.what, words);
    assert.ok(f!.clears, `${kind} says what clears it`);
  }
});

test('F-256-T12: a late review is a finding of its own, since the day it was due', () => {
  const late = { kind: 'token', last: '2030-01-01', days: 30, due: '2030-01-31', overdue: true };
  const [f] = found(healthReadings(health({ reviews: [...health().reviews, late] }), now)['late-reviews']);
  assert.equal(f?.subject, 'token');
  assert.equal(f?.since, '2030-01-31T00:00:00.000Z');
});

test('F-256-T12: what the live index does not know is unread, never fine', () => {
  for (const [kind, activity] of [
    ['main-ci', 'ci'],
    ['coverage', 'coverage'],
    ['steps-not-closed', 'backlog-freshness'],
    ['security-alerts', 'security-alerts'],
  ] as const)
    assert.ok(unread(healthReadings(withActivity(activity, 'unknown'), now)[kind]), kind);
  const { activities: _a, harnessOptIns: _o, ...bare } = health({ reviews: [] });
  for (const kind of HEALTH_KINDS) assert.ok(unread(healthReadings(bare, now)[kind]), kind);
  const optIns = { ...health().harnessOptIns!, coverageEnforced: 'absent' as const };
  assert.ok(unread(healthReadings(health({ harnessOptIns: optIns }), now)['checks-off']));
});

test('F-256-T12: an index that has not read the project for hours is unread as a whole', () => {
  for (const readAt of [null, undefined, '2030-03-10T08:00:00.000Z'])
    for (const kind of HEALTH_KINDS) assert.ok(unread(healthReadings(health({ readAt }), now)[kind]), kind);
});

test('F-256-T12: project_health says when each project was last read, and a malformed time is refused', () => {
  const answer = (updated: unknown) => ({
    version: 1,
    updated,
    projects: [
      { repo: 'alpha', harnessVersion: null, lastAudit: null, reviews: [] },
      { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [] },
    ],
  });
  const read = readHealthAnswer(answer([{ repo: 'alpha', at: '2030-03-10T11:50:00.000Z', error: null }])).projects;
  assert.deepEqual(
    read.map((p) => p.readAt),
    ['2030-03-10T11:50:00.000Z', undefined],
  );
  assert.throws(() => readHealthAnswer(answer([{ repo: 'alpha', at: 'soon' }])), /malformed/);
  assert.equal('readAt' in readHealthAnswer(answer(undefined)).projects[0]!, false);
});

test('F-256-T12: a pull request nobody moved for three days is a finding, since it last moved', () => {
  const pr = (number: number, updated_at: string) => ({ number, updated_at });
  const r = idlePrReading([pr(7, '2030-03-07T11:00:00Z'), pr(8, '2030-03-09T11:00:00Z')], now);
  assert.deepEqual(
    found(r).map((f) => [f.subject, f.since]),
    [['#7', '2030-03-07T11:00:00.000Z']],
  );
  assert.ok(unread(idlePrReading({ message: 'Not Found' }, now)));
  assert.ok(unread(idlePrReading([{ number: 7 }], now)));
});

test('F-256-T12: the friction count: a line over its limit is a finding, the same one when only its numbers move', () => {
  const said = (n: number) =>
    `12 jobs in 7 day(s): 90 calls\n- by hand in ${n} of 12 jobs: npm run lint: NERV can run it\n`;
  const [a] = found(frictionReading({ code: 1, stdout: said(8), stderr: '' }));
  const [b] = found(frictionReading({ code: 1, stdout: said(9), stderr: '' }));
  assert.equal(a!.subject, b!.subject);
  assert.notEqual(a!.what, b!.what);
  assert.deepEqual(found(frictionReading({ code: 0, stdout: '12 jobs in 7 day(s)\n', stderr: '' })), []);
  assert.match(unread(frictionReading({ code: 2, stdout: '', stderr: 'Only 3 job(s) in the window' })), /Only 3/);
  assert.ok(unread(frictionReading({ code: 1, stdout: '', stderr: '' })), 'a failure without a finding is no answer');
  assert.ok(unread(frictionReading({ code: null, stdout: '', stderr: '' })));
});

test('F-256-T12: a step that waits for something done is a finding, as the gap review says it', () => {
  const gap = (kind: string, where: string) => ({
    kind,
    where,
    evidence: 'invented',
    proposal: 'alpha: record it',
    owner: 'alpha',
    key: '0123456789abcdef',
  });
  const gaps = [
    gap('Met prerequisite not recorded', 'alpha:F-001-T02'),
    gap('Waits on work that is done', 'alpha:F-001-T03'),
    gap('Waits on work that is done', 'beta:F-009-T01'),
    gap('Step without an estimate', 'alpha:F-001-T04'),
  ];
  const ready = { state: 'ready' as const, gaps, notServed: ['gamma: no local clone, so the kinds skip it'] };
  assert.deepEqual(
    found(gapReading(ready, 'alpha')).map((f) => f.subject),
    ['alpha:F-001-T02', 'alpha:F-001-T03'],
  );
  assert.deepEqual(found(gapReading({ ...ready, gaps: [] }, 'alpha')), []);
  assert.match(unread(gapReading(ready, 'gamma')), /no local clone/);
  assert.match(unread(gapReading({ state: 'failed', reason: 'invented silence' }, 'alpha')), /invented silence/);
  assert.ok(unread(gapReading({ state: 'not-set-up', commands: [] }, 'alpha')));
});

const store = () => new KeeperStore(new DatabaseSync(':memory:'));
/** Every duty of the project read and in order, but for what `change` says. */
const all = (project: string, change: ProjectReadings = {}): ProjectReadings => ({
  ...Object.fromEntries(looksAt(project).map((d) => [d.id, { found: [] }])),
  ...change,
});
const red: Reading = { found: [{ subject: 'ci', what: 'CI on main is red.', clears: 'A green run.' }] };
const one = (s: KeeperStore, project: string, at: Date) => s.view(at).find((p) => p.project === project)!;

test('F-256-T12: every kind of finding is seen, told once, kept with its since, and cleared', () => {
  for (const kind of FINDING_KINDS) {
    const s = store();
    const bad: Reading = { found: [{ subject: 'x', what: 'Something is wrong.', clears: 'Somebody repairs it.' }] };
    const first = s.keep('nerv', all('nerv', { [kind]: bad }), now);
    assert.deepEqual(
      first.fresh.map((f) => [f.project, f.kind, f.since, f.clears]),
      [['nerv', kind, now.toISOString(), 'Somebody repairs it.']],
    );
    const again = s.keep('nerv', all('nerv', { [kind]: bad }), later(60));
    assert.deepEqual(again, { fresh: [], cleared: [] }, `${kind} is not told twice`);
    assert.equal(one(s, 'nerv', later(60)).findings[0]?.since, now.toISOString());
    assert.equal(one(s, 'nerv', later(60)).state, 'found');
    const gone = s.keep('nerv', all('nerv'), later(120));
    assert.deepEqual(
      gone.cleared.map((f) => f.kind),
      [kind],
    );
    assert.equal(one(s, 'nerv', later(120)).state, 'green');
  }
});

test('F-256-T12: a state that could not be read is never green, and keeps the finding it had', () => {
  const s = store();
  s.keep('alpha', all('alpha', { coverage: { unread: 'The index is silent.' } }), now);
  assert.equal(one(s, 'alpha', now).state, 'unread');
  assert.deepEqual(one(s, 'alpha', now).unread, [
    { kind: 'coverage', why: 'The index is silent.', since: now.toISOString() },
  ]);
  s.keep('alpha', all('alpha', { 'main-ci': red }), later(60));
  const kept = s.keep('alpha', all('alpha', { 'main-ci': { unread: 'GitHub is silent.' } }), later(120));
  assert.deepEqual(kept, { fresh: [], cleared: [] });
  assert.equal(one(s, 'alpha', later(120)).state, 'found');
  assert.equal(one(s, 'alpha', later(120)).unread[0]?.since, later(120).toISOString());
  s.keep('alpha', all('alpha', { 'main-ci': { unread: 'Still silent.' } }), later(180));
  assert.equal(one(s, 'alpha', later(180)).unread[0]?.since, later(120).toISOString(), 'since the first silence');
});

test('F-256-T12: a duty never looked at, or looked at too long ago, is not green', () => {
  const s = store();
  const { coverage: _c, ...most } = all('alpha');
  s.keep('alpha', most, now);
  assert.equal(one(s, 'alpha', now).state, 'unread');
  assert.deepEqual(
    one(s, 'alpha', now).unread.map((u) => u.kind),
    ['coverage'],
  );
  s.keep('alpha', all('alpha'), now);
  assert.equal(one(s, 'alpha', later(60)).state, 'green');
  assert.equal(one(s, 'alpha', later(200)).state, 'unread', 'an old look proves nothing about now');
});

test('F-256-T12: a project that left the solution leaves the table; the others stay', () => {
  const s = store();
  s.keep('alpha', all('alpha', { 'main-ci': red }), now);
  s.keep('beta', all('beta'), now);
  s.only(['beta']);
  assert.deepEqual(
    s.view(now).map((p) => p.project),
    ['beta'],
  );
});
