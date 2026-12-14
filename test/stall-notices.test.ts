// F-191-T01: idle and overdue notices, the pure parts: which stalls hold now, when each is due, and its words in en
// and it. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkGraphNode } from '../src/live-index.ts';
import { isDue, scanStalls, stallLine, stallMessage, type StallInput } from '../src/stall-notices.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: (over.repo ?? 'alpha') + ':' + id,
  repo: 'alpha',
  stepId: id,
  parent: null,
  kind: 'step',
  title: 'Step ' + id,
  lane: 'agent',
  runner: null,
  areas: [],
  area: 'misc',
  areaRank: null,
  pinned: false,
  block: null,
  placement: null,
  ownerKind: null,
  remainingHours: null,
  agentHours: 2,
  ownerHours: null,
  estimate: 2,
  estimateMissing: false,
  actualHours: null,
  status: 'planned',
  state: 'available',
  source: { repo: 'alpha', file: null, commit: null, url: null },
  slack: null,
  earliestStart: null,
  earliestStartAtLeast: false,
  implementedOn: null,
  closedOn: null,
  notBefore: null,
  prs: [],
  category: null,
  agentReady: null,
  claim: null,
  onCriticalPath: false,
  dependsOn: [],
  unlocks: [],
  mustFollow: [],
  mustPrecede: [],
  ...over,
});

const NOW = new Date('2026-12-14T15:00:00Z');
const input = (over: Partial<StallInput> = {}): StallInput => ({
  now: NOW,
  timeZone: 'UTC',
  nodes: [node('S02', { placement: 2 }), node('S01', { placement: 1 })],
  jobs: [],
  queueAgents: [],
  green: new Map(),
  landers: new Set(),
  landCards: new Set(),
  settings: {},
  nights: [],
  health: [],
  ...over,
});
const keys = (i: StallInput) => scanStalls(i).stalls.map((s) => s.key);
const queueKeys = (i: StallInput) => keys(i).filter((k) => k !== 'idle');

describe('scanStalls (F-191-T01)', () => {
  it('ready agent steps with no agent running are one idle stall naming them in order', () => {
    const scan = scanStalls(input());
    assert.deepEqual(scan.stalls, [{ key: 'idle', kind: 'idle', what: ['alpha:S01', 'alpha:S02'] }]);
    assert.deepEqual(scan.unread, []);
  });

  it('a running job, a running queue agent or a live claim anywhere means an agent runs', () => {
    const running = { state: 'running' as const, started: '2026-12-14T14:00:00Z' };
    assert.deepEqual(keys(input({ jobs: [running] })), []);
    assert.deepEqual(keys(input({ queueAgents: [{ since: '2026-12-14T10:00:00Z', ended: null }] })), []);
    const claimed = node('S09', { state: 'locked', claim: { owner: 'x', branch: null, since: null, expires: null } });
    assert.deepEqual(keys(input({ nodes: [node('S01'), claimed] })), []);
  });

  it('an ended job, an ended or stale queue agent and an expired claim do not count', () => {
    const jobs = [{ state: 'completed' as const, started: '2026-12-14T09:00:00Z' }];
    const queueAgents = [
      { since: '2026-12-14T09:00:00Z', ended: '2026-12-14T10:00:00Z' },
      { since: '2026-12-13T01:00:00Z', ended: null },
    ];
    const expired = node('S09', {
      state: 'locked',
      claim: { owner: 'x', branch: null, since: null, expires: '2026-12-14T12:00:00Z' },
    });
    assert.deepEqual(keys(input({ jobs, queueAgents, nodes: [node('S01'), expired] })), ['idle']);
  });

  it('owner steps, locked steps, steps awaiting verification or with an open PR are not ready work', () => {
    const nodes = [
      node('OWN', { ownerKind: 'procedure', lane: 'owner' }),
      node('LOCK', { state: 'locked' }),
      node('IMPL', { status: 'implemented' }),
      node('PR', { prs: [{ number: 7, state: 'open', ci: null }] }),
    ];
    assert.deepEqual(keys(input({ nodes })), []);
  });

  it('an unreadable work graph leaves the idle notice as it is', () => {
    const scan = scanStalls(input({ nodes: null }));
    assert.deepEqual(scan.stalls, []);
    assert.deepEqual(scan.unread, ['idle', 'queue:', 'night:']);
  });

  it('without the work graph no queue is said late: a job or claim it cannot see may have started it', () => {
    const start = Date.parse('2026-12-14T14:00:00Z');
    const settings = {
      runs: [{ runner: 'claude' as const, model: 'default', start }],
    };
    const nights = [{ queue: 3, from: '23:00', to: '05:00', steps: ['alpha:A'] }];
    assert.deepEqual(keys(input({ nodes: null, settings, nights })), []);
  });

  it('a queue with no ready agent step to run is not late', () => {
    const start = Date.parse('2026-12-14T14:00:00Z');
    const settings = { runs: [{ runner: 'claude' as const, model: 'default', start }] };
    assert.deepEqual(keys(input({ nodes: [node('LOCK', { state: 'locked' })], settings })), []);
  });

  it('green PRs that could not be listed at all leave every no-lander notice as it is', () => {
    assert.deepEqual(scanStalls(input({ green: null })).unread, ['no-lander:']);
  });

  it('green PRs with no lander are one stall per repository; a lander, a train lock or a Land card clears them', () => {
    const green = new Map<string, number[] | null>([
      ['alpha', [12, 11]],
      ['beta', [5]],
      ['gamma', null],
    ]);
    const scan = scanStalls(input({ nodes: [], green, landers: new Set(['beta']), landCards: new Set(['alpha#12']) }));
    assert.deepEqual(scan.stalls, [{ key: 'no-lander:alpha', kind: 'no-lander', repo: 'alpha', what: ['#11'] }]);
    assert.deepEqual(scan.unread, ['no-lander:gamma']);
  });

  it('a later queue run that did not start is a stall from its start time, until a job starts or its time is over', () => {
    const start = Date.parse('2026-12-14T14:00:00Z');
    const settings = { runs: [{ runner: 'claude' as const, model: 'default', start }] };
    const stalls = scanStalls(input({ settings })).stalls.filter((s) => s.kind === 'queue');
    assert.deepEqual(stalls, [{ key: `queue:${start}`, kind: 'queue', since: '2026-12-14T14:00:00.000Z', what: [] }]);
    // A job started since then (or a queue agent) is the run starting.
    const jobs = [{ state: 'completed' as const, started: '2026-12-14T14:05:00Z' }];
    assert.deepEqual(queueKeys(input({ settings, jobs })), []);
    // A job started before the run's time is not.
    const before = [{ state: 'completed' as const, started: '2026-12-14T13:00:00Z' }];
    assert.deepEqual(queueKeys(input({ settings, jobs: before })), [`queue:${start}`]);
    // Its time over (until, else 12 h): nothing to say any more. A run still to come is not late.
    const over = { runs: [{ ...settings.runs[0]!, until: { at: start + 30 * 60_000 } }] };
    assert.deepEqual(queueKeys(input({ settings: over })), []);
    const later = { runs: [{ ...settings.runs[0]!, start: start + 2 * 3_600_000 }] };
    assert.deepEqual(queueKeys(input({ settings: later })), []);
  });

  // F-170-T15: each night queue from its own start time, and only with a confirmed batch (a draft does not run).
  it('a night queue with a confirmed batch that did not start is a stall during its hours', () => {
    const nights = [{ queue: 3, from: '23:00', to: '05:00', steps: ['alpha:A'] }];
    const at = (iso: string, over: Partial<StallInput> = {}) =>
      scanStalls(input({ now: new Date(iso), nights, ...over })).stalls.filter((s) => s.kind === 'queue');
    assert.deepEqual(at('2026-12-14T23:30:00Z'), [
      { key: 'night:3:2026-12-14', kind: 'queue', night: true, since: '2026-12-14T23:00:00.000Z', what: [] },
    ]);
    assert.deepEqual(
      at('2026-12-15T02:00:00Z').map((s) => s.key),
      ['night:3:2026-12-14'],
    );
    assert.deepEqual(at('2026-12-15T06:00:00Z'), []);
    assert.deepEqual(at('2026-12-14T22:00:00Z'), []);
    const jobs = [{ state: 'running' as const, started: '2026-12-14T23:01:00Z' }];
    assert.deepEqual(at('2026-12-15T02:00:00Z', { jobs }), []);
    // Its own hours: a night from 01:00 to 04:00 is late at 01:30, not at 23:30.
    const late = [{ queue: 4, from: '01:00', to: '04:00', steps: ['alpha:A'] }];
    assert.deepEqual(at('2026-12-14T23:30:00Z', { nights: late }), []);
    assert.deepEqual(
      at('2026-12-15T01:30:00Z', { nights: late }).map((s) => s.key),
      ['night:4:2026-12-15'],
    );
    // A night queue with only a draft does not run: nothing is late.
    assert.deepEqual(at('2026-12-14T23:30:00Z', { nights: [{ ...nights[0]!, steps: [] }] }), []);
  });

  it('a late queue says it alone: no idle notice beside it', () => {
    const start = Date.parse('2026-12-14T14:00:00Z');
    const settings = { runs: [{ runner: 'claude' as const, model: 'default', start }] };
    assert.deepEqual(keys(input({ settings })), [`queue:${start}`]);
  });

  it('an overdue review or activity is a stall from its due day; unreadable health leaves them', () => {
    const health = [
      {
        repo: 'alpha',
        harnessVersion: null,
        lastAudit: null,
        reviews: [
          { kind: 'audit', last: null, days: 30, due: '2026-12-01', overdue: true },
          { kind: 'token', last: null, days: 30, due: '2026-12-30', overdue: false },
        ],
        activities: [
          { kind: 'rule-review', last: null, next: '2026-12-10', state: 'overdue' as const, evidence: null },
        ],
      },
    ];
    assert.deepEqual(scanStalls(input({ nodes: [], health })).stalls, [
      { key: 'overdue:alpha:audit', kind: 'overdue', repo: 'alpha', since: '2026-12-01', what: ['audit'] },
      { key: 'overdue:alpha:rule-review', kind: 'overdue', repo: 'alpha', since: '2026-12-10', what: ['rule-review'] },
    ]);
    assert.ok(scanStalls(input({ nodes: [], health: null })).unread.includes('overdue:'));
  });
});

describe('isDue (F-191-T01)', () => {
  const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
  it('idle after 2 h, at any hour: quiet hours, not a fixed day, hold notices (owner 2026-12-14)', () => {
    assert.equal(isDue('idle', ago(119), NOW), false);
    assert.equal(isDue('idle', ago(120), NOW), true);
    assert.equal(isDue('idle', '2026-12-13T20:00:00Z', new Date('2026-12-14T06:00:00Z')), true);
    assert.equal(isDue('idle', '2026-12-13T20:00:00Z', new Date('2026-12-14T23:30:00Z')), true);
  });
  it('green PRs after 30 min, a queue after 15 min, an overdue procedure at once', () => {
    assert.equal(isDue('no-lander', ago(29), NOW), false);
    assert.equal(isDue('no-lander', ago(30), NOW), true);
    assert.equal(isDue('queue', ago(14), NOW), false);
    assert.equal(isDue('queue', ago(15), NOW), true);
    assert.equal(isDue('overdue', '2026-12-14', NOW), true);
  });
});

describe('stallLine and stallMessage (F-191-T01)', () => {
  const o = { now: NOW, timeZone: 'UTC' };
  it('each names what waits and since when, in en and it', () => {
    const idle = {
      key: 'idle',
      kind: 'idle' as const,
      what: ['alpha:S01', 'alpha:S02'],
      since: '2026-12-14T12:30:00Z',
    };
    assert.equal(
      stallLine(idle, 'en', o),
      'No agent running since today 12:30: 2 ready steps wait (alpha:S01, alpha:S02).',
    );
    assert.equal(
      stallLine(idle, 'it', o),
      'Nessun agente al lavoro da oggi 12:30: 2 passi pronti aspettano (alpha:S01, alpha:S02).',
    );
    const many = { ...idle, what: ['a:1', 'a:2', 'a:3', 'a:4', 'a:5'] };
    assert.match(stallLine(many, 'en', o), /5 ready steps wait \(a:1, a:2, a:3 and 2 more\)/);
    assert.match(stallLine(many, 'it', o), /5 passi pronti aspettano \(a:1, a:2, a:3 e altri 2\)/);
    const prs = {
      key: 'no-lander:nerv',
      kind: 'no-lander' as const,
      repo: 'nerv',
      what: ['#11', '#12'],
      since: '2026-12-14T14:10:00Z',
    };
    assert.equal(stallLine(prs, 'en', o), 'NERV: 2 green PRs wait for a lander since today 14:10 (#11, #12).');
    assert.equal(stallLine(prs, 'it', o), 'NERV: 2 PR verdi aspettano un lander da oggi 14:10 (#11, #12).');
    const one = { ...prs, what: ['#11'] };
    assert.equal(stallLine(one, 'en', o), 'NERV: 1 green PR waits for a lander since today 14:10 (#11).');
    assert.equal(stallLine(one, 'it', o), 'NERV: 1 PR verde aspetta un lander da oggi 14:10 (#11).');
    const queue = { key: 'queue:1', kind: 'queue' as const, what: [], since: '2026-12-14T14:00:00.000Z' };
    assert.equal(stallLine(queue, 'en', o), 'The queue set for today 14:00 did not start.');
    assert.equal(stallLine(queue, 'it', o), 'La coda prevista per oggi 14:00 non è partita.');
    const night = { ...queue, night: true };
    assert.equal(stallLine(night, 'en', o), 'The night queue of today 14:00 did not start.');
    assert.equal(stallLine(night, 'it', o), 'La coda notturna di oggi 14:00 non è partita.');
    const review = {
      key: 'overdue:project-harness:audit',
      kind: 'overdue' as const,
      repo: 'project-harness',
      what: ['audit'],
      since: '2026-12-01',
    };
    assert.equal(stallLine(review, 'en', o), 'Harness: audit overdue since 1 Dec.');
    assert.equal(stallLine(review, 'it', o), 'Harness: audit in ritardo dal 1 dic.');
  });
  it('one message for every notice raised together', () => {
    assert.equal(stallMessage(['A.', 'B.'], 'en'), 'Nothing is moving:\n• A.\n• B.');
    assert.equal(stallMessage(['A.'], 'it'), 'Niente si muove:\n• A.');
  });
});
