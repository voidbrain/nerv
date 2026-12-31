// F-191-T01: idle and overdue notices, the pure parts: which stalls hold now, when each is due, and its words in en
// and it. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkGraphNode } from '../src/live-index.ts';
import {
  isDue,
  MOVES_AGAIN,
  movedLine,
  movedMessage,
  scanStalls,
  stallLine,
  stallMessage,
  type StallInput,
} from '../src/stall-notices.ts';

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
// F-170-T15: a night queue, 23:00 to 05:00, with a confirmed batch.
const NIGHT = {
  queue: 3,
  runner: 'claude' as const,
  model: 'default',
  from: '23:00',
  to: '05:00',
  batch: { frozen: '2026-12-14T12:00:00Z', steps: ['nerv:S01'] },
  drafts: [],
};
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
      nights: [NIGHT],
    };
    assert.deepEqual(keys(input({ nodes: null, settings })), []);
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

  it('a night queue with a confirmed batch that did not start at its From is a stall during its hours', () => {
    const settings = { nights: [NIGHT] };
    const at = (iso: string, over: Partial<StallInput> = {}) =>
      scanStalls(input({ now: new Date(iso), settings, ...over })).stalls.filter((s) => s.kind === 'queue');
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
    // Only drafts, no confirmed batch: nothing is due to start.
    const drafts = { nights: [{ ...NIGHT, batch: null, drafts: ['nerv:S01'] }] };
    assert.deepEqual(at('2026-12-14T23:30:00Z', { settings: drafts }), []);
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

  it('CI overdue while a train or lander of that repository runs is not a stall; elsewhere it is (B-454-T03)', () => {
    const ci = (repo: string) => ({
      repo,
      harnessVersion: null,
      lastAudit: null,
      reviews: [],
      activities: [{ kind: 'ci', last: null, next: '2026-12-10', state: 'overdue' as const, evidence: null }],
    });
    const health = [ci('alpha'), ci('beta')];
    assert.deepEqual(keys(input({ nodes: [], health, landers: new Set(['alpha']) })), ['overdue:beta:ci']);
    assert.deepEqual(keys(input({ nodes: [], health })), ['overdue:alpha:ci', 'overdue:beta:ci']);
  });
});

describe('isDue (F-191-T01)', () => {
  const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
  it('idle after 1 h, at any hour: quiet hours, not a fixed day, hold notices (owner 2026-12-14)', () => {
    // B-454-T04 (owner 2026-12-18): after 1 hour (B-441-T02 made it 10 minutes; it was 2 h).
    assert.equal(isDue('idle', ago(59), NOW), false);
    assert.equal(isDue('idle', ago(60), NOW), true);
    assert.equal(isDue('idle', '2026-12-13T20:00:00Z', new Date('2026-12-14T06:00:00Z')), true);
    assert.equal(isDue('idle', '2026-12-13T20:00:00Z', new Date('2026-12-14T23:30:00Z')), true);
  });
  it('green PRs after 30 min, a queue after 1 h (B-454-T04), an overdue procedure at once', () => {
    assert.equal(isDue('no-lander', ago(29), NOW), false);
    assert.equal(isDue('no-lander', ago(30), NOW), true);
    assert.equal(isDue('queue', ago(59), NOW), false);
    assert.equal(isDue('queue', ago(60), NOW), true);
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
    assert.equal(stallLine(review, 'en', o), 'Harness: health check late since 1 Dec.');
    assert.equal(stallLine(review, 'it', o), 'Harness: controllo generale in ritardo dal 1 dic.');
  });
  it('one message for every notice raised together', () => {
    assert.equal(stallMessage(['A.', 'B.'], 'en'), 'Nothing is moving:\n• A.\n• B.');
    assert.equal(stallMessage(['A.'], 'it'), 'Niente si muove:\n• A.');
  });
});

describe('an uncertain self-update (B-441-T10)', () => {
  const uncertain = {
    state: 'uncertain' as const,
    at: '2026-12-14T14:40:00Z',
    reasons: ['The updater has said nothing since 2026-12-14T14:40:00Z (last step: Stopping the service).'],
    recovery: ['nerv nodes lifecycle-inspect --action start', 'nerv nodes lifecycle-recover --fence 7'],
  };
  const o = { now: NOW, timeZone: 'UTC' };
  it('is one stall, with its cause and recovery, due at once', () => {
    const { stalls } = scanStalls(input({ nodes: [], updater: uncertain }));
    assert.deepEqual(stalls, [
      {
        key: 'update:uncertain',
        kind: 'update',
        since: uncertain.at,
        what: [uncertain.reasons[0], ...uncertain.recovery],
      },
    ]);
    assert.ok(isDue('update', uncertain.at, new Date(uncertain.at)));
  });
  it('says the cause and the copy-paste recovery, and that NERV does not release it', () => {
    const [stall] = scanStalls(input({ nodes: [], updater: uncertain })).stalls;
    const line = stallLine({ ...stall!, since: uncertain.at }, 'en', o);
    assert.match(line, /self-update is uncertain since today 14:40/);
    assert.ok(line.includes(uncertain.reasons[0]!));
    assert.ok(line.includes('NERV does not release it'));
    for (const command of uncertain.recovery) assert.ok(line.includes(command));
    assert.match(stallLine({ ...stall!, since: uncertain.at }, 'it', o), /aggiornamento .* incerto/);
  });
  it("is not held to morning while a night queue's cover lets stalls speak, and says once when it settles", () => {
    assert.ok(MOVES_AGAIN.has('update'));
    const settled = { key: 'update:uncertain', kind: 'update' as const, since: uncertain.at };
    assert.equal(movedLine(settled, 'en', o), "NERV's self-update is settled (uncertain since today 14:40).");
    assert.equal(movedLine(settled, 'it', o), "L'aggiornamento di NERV non è più incerto (lo era da oggi 14:40).");
  });
  it('a running, finished, dismissed or unread update is no stall', () => {
    for (const updater of [
      { ...uncertain, state: 'running' as const },
      { ...uncertain, state: 'completed' as const },
      { ...uncertain, dismissed: true },
      null,
    ])
      assert.deepEqual(scanStalls(input({ nodes: [], updater })).stalls, []);
  });
});

describe('movedLine and movedMessage (B-454-T01)', () => {
  const o = { now: NOW, timeZone: 'UTC' };
  const since = '2026-12-14T12:30:00Z';
  it("a queue's moving-again line names its queue, in en and it", () => {
    const q1 = { key: 'idle:queue:1', kind: 'idle' as const, since };
    const q2 = { key: 'idle:queue:2', kind: 'idle' as const, since };
    assert.equal(movedLine(q1, 'en', o), 'Q-01 runs again (none since today 12:30).');
    assert.equal(movedLine(q2, 'en', o), 'Q-02 runs again (none since today 12:30).');
    assert.equal(movedLine(q1, 'it', o), 'Q-01 è di nuovo al lavoro (nessun job da oggi 12:30).');
    assert.equal(
      movedLine({ key: 'idle', kind: 'idle', since }, 'en', o),
      'An agent runs again (none since today 12:30).',
    );
  });
  it('names the job that started (F-185-T51)', () => {
    const q1 = { key: 'idle:queue:1', kind: 'idle' as const, since };
    assert.equal(movedLine(q1, 'en', o, 'alpha:S01'), 'Q-01 runs again: alpha:S01 started (none since today 12:30).');
    assert.equal(
      movedLine(q1, 'it', o, 'alpha:S01'),
      'Q-01 è di nuovo al lavoro: alpha:S01 è partito (nessun job da oggi 12:30).',
    );
  });
  it('the message never repeats a line', () => {
    assert.equal(movedMessage(['A.', 'A.', 'B.'], 'en'), 'Moving again:\n• A.\n• B.');
    assert.equal(movedMessage(['A.', 'A.'], 'it'), 'Di nuovo in moto:\n• A.');
  });
});
