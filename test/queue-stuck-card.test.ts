// B-435-T04: a stuck queue tells the owner why. Seen 2026-12-17 on NERV-01: after B-435-T01 a freeze that finds no step
// that can run freezes nothing, and the queue just sat. The supervisor now sends one information card (an inbox notice,
// no approval) naming the queue and each reason, held through quiet hours (owner 2026-12-17: "tonite i dont want to get
// a notif every 5 minutes") and said once per stuck spell. Across the join: QueueStore.next → supervisor → notice,
// with watch.ts's own quiet-hours clock. Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { watchQuiet } from '../src/watch.ts';

const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
const T1 = 'a:F-001-T01';
const T2 = 'a:F-001-T02';
const T3 = 'a:F-001-T03';
const T4 = 'a:F-001-T04';
const LIB = 'lib:F-009-T05';
const LIB2 = 'lib:F-009-T06';

function node(id: string, placement: number, extra: Partial<WorkGraphNode> = {}): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:${stepId.slice(0, 5)}`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement,
    ownerKind: null,
    remainingHours: 0.5,
    agentHours: 0.5,
    ownerHours: null,
    estimate: 0.5,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
    ...extra,
  };
}

/** Q-02 holds T1 (open in its batch) and T3 (done in its batch before, PR #7 still open); T2 waits on LIB. */
function stuckWorld(language: 'en' | 'it', count = 2) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  let clock = new Date('2030-01-08T22:30:00Z'); // 23:30 in Rome: inside 23:00-08:00
  q.freeze(2, [T3], clock);
  q.progress(2, T3, { state: 'done', pr: 7 }, clock);
  q.sweep(2, 'skipped', 'nothing landed', clock);
  q.report(2, REPORT, clock);
  q.freeze(2, [T1], clock);
  q.setControl(2, 'paused', clock); // Q-02 asks for no start card of its own
  let nodes = [
    node(T1, 1),
    node(T2, 2, { dependsOn: [LIB] }),
    node(T3, 3, { prs: [{ number: 7, state: 'open', ci: null }] }),
    node(LIB, 50, { ownerKind: 'check', agentReady: false }),
  ];
  const notes: string[] = [];
  const acts: unknown[] = [];
  /** B-544-T01: the next write of a notice waits for `next` (it rejects: the inbox did not take it). */
  const inbox: { writes: number; next?: () => Promise<void> } = { writes: 0 };
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: count }),
    nodes: async () => nodes,
    repos: () => ['a', 'lib'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => language,
    note: () => undefined,
    approval: () => null,
    act: async (action) => {
      acts.push(action);
      return { approvalId: 'ap-1', outcome: 'approval', reason: 'invented' };
    },
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    notify: async (message) => {
      inbox.writes++;
      const write = inbox.next;
      inbox.next = undefined;
      if (write) await write();
      notes.push(message);
    },
    quiet: (at) => watchQuiet(at, 'Europe/Rome', { from: '23:00', until: '08:00' }),
    now: () => clock,
  });
  return {
    q,
    notes,
    inbox,
    acts,
    supervisor,
    next: () => q.next(1, nodes, clock),
    setNodes: (n: WorkGraphNode[]) => (nodes = n),
    nodes: () => nodes,
    at: (iso: string) => (clock = new Date(iso)),
    now: () => clock,
  };
}

// B-441-T01: a freeze that left a step out for an unreleased change (F-185-T22) names that wait in the queue's health,
// not 'other' or no cause at all.
describe('B-441-T01 a queue that waits only for a release says so in its health', () => {
  const unreleased = new Map([[LIB, `${LIB} is merged (#4) but in no published release of lib (latest v1.0.0)`]]);
  const waitsRelease = [
    node(T2, 2, { dependsOn: [LIB] }),
    node(LIB, 50, { state: 'done', status: 'closed', agentReady: false }),
  ];
  for (const [language, wait, action] of [
    ['en', `${T2} waits for a release with ${LIB}`, 'starts once the release is published'],
    ['it', `${T2} aspetta un rilascio con ${LIB}`, 'avvia quando la release è pubblicata'],
  ] as const)
    it(`after its last batch ended (${language})`, async () => {
      const w = stuckWorld(language);
      w.at('2030-01-09T09:00:00Z');
      w.q.freeze(1, [T4], w.now());
      w.q.progress(1, T4, { state: 'done', pr: 8 }, w.now());
      w.q.sweep(1, 'skipped', 'nothing landed', w.now());
      w.q.report(1, REPORT, w.now());
      w.setNodes(waitsRelease);
      assert.equal(w.q.next(1, waitsRelease, w.now(), unreleased).frozen, false);
      await w.supervisor.tick();
      w.at('2030-01-09T09:11:00Z');
      const h = w.supervisor.health(w.now()).find((x) => x.queue === 1)!;
      assert.deepEqual([h.state, h.causes, h.wait, h.action], ['idle', ['release'], wait, action]);
    });

  it('before its first batch', async () => {
    const w = stuckWorld('en');
    w.setNodes(waitsRelease);
    w.q.next(1, waitsRelease, w.now(), unreleased);
    await w.supervisor.tick();
    const h = w.supervisor.health(w.now()).find((x) => x.queue === 1)!;
    assert.deepEqual([h.state, h.causes], ['waiting', ['release']]);
  });
});

const settled = () => new Promise<void>((done) => setImmediate(done));

describe('B-544-T01 a stuck card the inbox could not take is written at the next pass, once', () => {
  it('a failed write is tried again at the next pass; a write still going is not sent twice', async () => {
    const w = stuckWorld('en');
    w.at('2030-01-09T09:00:00Z');
    w.next();
    w.inbox.next = () => Promise.reject(new Error('inbox is down'));
    await w.supervisor.tick();
    await settled();
    assert.equal(w.inbox.writes, 1);
    assert.equal(w.notes.length, 0, 'the inbox did not take it');
    let fail: (e: Error) => void = () => {};
    w.inbox.next = () => new Promise<void>((_, reject) => (fail = reject));
    await w.supervisor.tick();
    assert.equal(w.inbox.writes, 2, 'the next pass writes it');
    w.at('2030-01-09T09:05:00Z');
    await w.supervisor.tick();
    assert.equal(w.inbox.writes, 2, 'a write still going is not sent again');
    fail(new Error('inbox is down'));
    await settled();
    await w.supervisor.tick();
    assert.equal(w.inbox.writes, 3, 'it failed again: the next pass writes it');
    assert.equal(w.notes.length, 1);
    for (let i = 0; i < 3; i++) {
      w.at(`2030-01-09T09:${10 + i * 5}:00Z`);
      await w.supervisor.tick();
    }
    assert.equal(w.inbox.writes, 3, 'written: no later pass repeats it');
    assert.equal(w.notes.length, 1);
  });
});

describe('B-435-T04 a stuck queue sends the owner one information card saying why', () => {
  it('holds the card through quiet hours, says it once after, and never asks for an approval', async () => {
    const w = stuckWorld('en');
    assert.equal(w.next().frozen, false);
    await w.supervisor.tick();
    assert.deepEqual(w.notes, [], 'quiet hours: held, not pushed');
    w.at('2030-01-09T03:00:00Z'); // 04:00 in Rome: still quiet; the queue is asked again, same reasons
    assert.equal(w.next().frozen, false);
    await w.supervisor.tick();
    assert.deepEqual(w.notes, []);
    w.at('2030-01-09T07:05:00Z'); // 08:05 in Rome: quiet hours over
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1, 'said once at the end of quiet hours');
    assert.equal(
      w.notes[0],
      [
        'Q-01 cannot start anything: no step can run now, so no batch was frozen. Why, and what would unstick it:',
        "- a:F-001-T01 is in Q-02's batch: it is free once Q-02 is done with it or stops.",
        '- a:F-001-T02 waits on lib:F-009-T05: it can start once that step is done or merged.',
        '- a:F-001-T03 is already in PR #7: merging or closing that PR moves it on.',
      ].join('\n'),
    );
    assert.deepEqual(w.acts, [], 'an information card, not an approval');
    // Every later pass and every later freeze with the same reasons: no repeat.
    for (let i = 0; i < 5; i++) {
      w.at(`2030-01-09T07:${10 + i * 5}:00Z`);
      assert.equal(w.next().frozen, false);
      await w.supervisor.tick();
    }
    assert.equal(w.notes.length, 1, 'once per stuck spell, not every pass');
  });

  // Review of #1884 (finding 1): only a cause not said yet makes a new card; a cleared cause updates the card silently
  // (this test said a merged PR made a new card before; the owner's "never repeated" rule changed it).
  it('a new cause is a new card, a cleared one is not; a frozen batch ends the spell, so the next one is said again', async () => {
    const w = stuckWorld('en');
    w.at('2030-01-09T09:00:00Z');
    w.next();
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1);
    // PR #7 merged: T3 awaits verification, no longer work; a cause cleared, nothing new to say.
    w.setNodes(w.nodes().map((n) => (n.id === T3 ? { ...n, status: 'implemented' as const } : n)));
    w.next();
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1, 'a cleared cause is not a new card');
    // A new cause: T5 waits on another prerequisite.
    w.setNodes([
      ...w.nodes(),
      node('a:F-001-T05', 5, { dependsOn: [LIB2] }),
      node(LIB2, 51, { ownerKind: 'check', agentReady: false }),
    ]);
    w.next();
    await w.supervisor.tick();
    assert.equal(w.notes.length, 2);
    assert.doesNotMatch(w.notes[1]!, /#7/);
    assert.match(w.notes[1]!, /a:F-001-T05 waits on lib:F-009-T06/);
    // A new ready step: the queue moves.
    w.setNodes([...w.nodes(), node(T4, 4)]);
    assert.equal(w.next().frozen, true);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 2, 'a queue that moved says nothing');
    w.q.progress(1, T4, { state: 'done' }, new Date('2030-01-09T09:30:00Z'));
    w.q.sweep(1, 'skipped', 'nothing landed', new Date('2030-01-09T09:30:00Z'));
    w.q.report(1, REPORT, new Date('2030-01-09T09:30:00Z'));
    w.setNodes(w.nodes().map((n) => (n.id === T4 ? { ...n, state: 'done' as const, agentReady: false } : n)));
    assert.equal(w.next().frozen, false);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 3, 'a new stuck spell after the queue moved: said again');
    assert.equal(w.notes[2], w.notes[1]);
  });

  it('a Workshop reorder, or one more step on a cause already said, is no new card (review of #1884)', async () => {
    const w = stuckWorld('en');
    w.at('2030-01-09T09:00:00Z');
    w.next();
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1);
    w.setNodes([
      ...w.nodes().map((n) => (n.id === T1 ? { ...n, placement: 2 } : n.id === T2 ? { ...n, placement: 1 } : n)),
      node('a:F-001-T06', 6, { dependsOn: [LIB] }),
    ]);
    assert.equal(w.next().frozen, false);
    await w.supervisor.tick();
    assert.equal(w.notes.length, 1, 'same causes in another order, one more step on LIB: nothing new');
  });

  it('a card held overnight is dropped when the queue was stopped, and says only what still holds (review of #1884)', async () => {
    const stopped = stuckWorld('en');
    stopped.next(); // 23:30, quiet
    stopped.at('2030-01-09T01:00:00Z');
    stopped.q.setControl(1, 'stopped', new Date('2030-01-09T01:00:00Z'));
    stopped.at('2030-01-09T07:05:00Z');
    await stopped.supervisor.tick();
    stopped.q.setControl(1, null);
    await stopped.supervisor.tick();
    assert.deepEqual(stopped.notes, [], 'stopped overnight: the stale card is never said');

    const freed = stuckWorld('en');
    freed.next();
    // Overnight LIB merged: queue A could freeze T2 now, so it is not stuck. (B-445-T05 changed this case deliberately:
    // T1 done by queue B with no PR known is held now, so it no longer frees a step.)
    freed.setNodes(freed.nodes().map((n) => (n.id === LIB ? { ...n, status: 'implemented' as const } : n)));
    freed.at('2030-01-09T07:05:00Z');
    await freed.supervisor.tick();
    assert.deepEqual(freed.notes, [], 'a cleared reason that frees a step: nothing said');

    const merged = stuckWorld('en');
    merged.next();
    merged.setNodes(merged.nodes().map((n) => (n.id === T3 ? { ...n, status: 'implemented' as const } : n)));
    merged.at('2030-01-09T07:05:00Z');
    await merged.supervisor.tick();
    assert.equal(merged.notes.length, 1);
    assert.doesNotMatch(merged.notes[0]!, /#7/, 'PR #7 merged overnight: only what remains is said');
    assert.match(merged.notes[0]!, /a:F-001-T02 waits on lib:F-009-T05/);

    const above = stuckWorld('en', 0);
    above.at('2030-01-09T09:00:00Z');
    above.next();
    await above.supervisor.tick();
    assert.deepEqual(above.notes, [], 'a queue above the configured count says nothing');
  });

  it('with no step ready, names only the steps that wait on a prerequisite alone, never a blocked one (review of #1884)', async () => {
    const w = stuckWorld('en');
    w.at('2030-01-09T09:00:00Z');
    w.setNodes([
      node(LIB, 50, { ownerKind: 'check', agentReady: false }),
      node('a:F-001-T07', 7, { dependsOn: [LIB], state: 'locked', agentReady: false }),
      node('a:F-001-T08', 8, { dependsOn: [LIB], state: 'blocked', agentReady: false }),
    ]);
    w.next();
    await w.supervisor.tick();
    assert.match(w.notes[0]!, /- a:F-001-T07 waits on lib:F-009-T05: it can start/);
    assert.doesNotMatch(w.notes[0]!, /T08/);
  });

  it('says it in Italian, and names an empty graph in plain words', async () => {
    const w = stuckWorld('it');
    w.at('2030-01-09T09:00:00Z');
    w.next();
    await w.supervisor.tick();
    assert.equal(
      w.notes[0],
      [
        'Q-01 non può avviare nulla: nessun passo può partire ora, quindi nessun lotto è stato congelato. Perché, e cosa la sbloccherebbe:',
        '- a:F-001-T01 è nel lotto di Q-02: si libera quando Q-02 lo ha finito o si ferma.',
        '- a:F-001-T02 aspetta lib:F-009-T05: può partire quando quel passo è finito o unito.',
        '- a:F-001-T03 è già nella PR #7: unire o chiudere quella PR lo sblocca.',
      ].join('\n'),
    );
    const e = stuckWorld('en');
    e.at('2030-01-09T09:00:00Z');
    e.setNodes([node(LIB, 50, { ownerKind: 'check', agentReady: false })]);
    e.next();
    await e.supervisor.tick();
    assert.match(e.notes[0]!, /- No step in the work graph is ready for an agent/);
  });

  it('groups the steps that wait on one prerequisite', async () => {
    const w = stuckWorld('en');
    w.at('2030-01-09T09:00:00Z');
    w.setNodes([
      node(T2, 2, { dependsOn: [LIB] }),
      node(T4, 4, { dependsOn: [LIB] }),
      node(LIB, 50, { ownerKind: 'check', agentReady: false }),
    ]);
    w.next();
    await w.supervisor.tick();
    assert.match(
      w.notes[0]!,
      /- a:F-001-T02 and a:F-001-T04 wait on lib:F-009-T05: they can start once that step is done or merged\./,
    );
  });
});
