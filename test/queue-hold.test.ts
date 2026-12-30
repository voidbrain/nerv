// B-441-T04: a queue whose every open step waits on another repository's work, a failing check or an owner decision
// is paused by NERV with that reason, and resumes by itself when the cause clears; the owner's Pause or Stop stays.
// Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { heldText, nervHold } from '../src/queue-hold.ts';
import { queueHealth, shouldWork, trackIdle, type QueueIdleStatus } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.slice(0, id.indexOf(':')),
    state: 'available',
    status: 'planned',
    dependsOn: [],
    prs: [],
    block: null,
    ownerKind: null,
    category: 'code',
    lane: 'agent',
    agentHours: 1,
    ownerHours: 0,
    ...over,
  }) as WorkGraphNode;

describe('B-441-T04 nervHold', () => {
  it('holds when every open step waits on another repository, a failing check or an owner decision', () => {
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] }),
      node('bricks:F-9-T01'),
      node('nerv:F-1-T02', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', { prs: [{ number: 42, state: 'open', ci: 'failure' }] }),
      node('nerv:F-1-T03', { dependsOn: ['nerv:F-1-T09'] }),
      node('nerv:F-1-T09', { category: 'owner-check' }),
    ];
    const hold = nervHold(['nerv:F-1-T01', 'nerv:F-1-T02', 'nerv:F-1-T03'], nodes);
    assert.deepEqual(hold?.on, ['bricks:F-9-T01', 'nerv:F-1-T00 #42', 'nerv:F-1-T09']);
    // B-441-T08, review of #2000: a failing check and an owner step are their own causes, not 'prerequisite'.
    assert.deepEqual(hold?.causes, ['prerequisite', 'pr-check', 'owner']);
    assert.equal(heldText(hold!.on, 'en'), 'paused by NERV: waits on bricks:F-9-T01, nerv:F-1-T00 #42, nerv:F-1-T09');
    assert.match(heldText(hold!.on, 'it'), /^in pausa da NERV: aspetta bricks:F-9-T01/);
  });

  it('the owner block a prerequisite reaches is named', () => {
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', { block: { kind: 'owner', id: 'nerv:F-1-T08' } }),
    ];
    assert.deepEqual(nervHold(['nerv:F-1-T01'], nodes), { on: ['nerv:F-1-T08'], causes: ['owner'] });
  });

  it('does not hold when one step can run, waits on agent work in its own repository, or there is no step', () => {
    const bricks = node('bricks:F-9-T01');
    const out = node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] });
    assert.equal(nervHold(['nerv:F-1-T01', 'nerv:F-1-T02'], [out, bricks, node('nerv:F-1-T02')]), null);
    const own = node('nerv:F-1-T03', { dependsOn: ['nerv:F-1-T00'] });
    assert.equal(nervHold(['nerv:F-1-T03'], [own, node('nerv:F-1-T00')]), null);
    assert.equal(nervHold([], [bricks]), null);
    // A prerequisite in another queue's batch is NERV's own work.
    assert.equal(nervHold(['nerv:F-1-T01'], [out, bricks], new Set(['bricks:F-9-T01'])), null);
  });

  // B-441-T08: merged is not verified; the step waiting on an implemented prerequisite names it and its PR.
  it('names a prerequisite that is merged but not verified, in its own or another repository', () => {
    const merged = { prs: [{ number: 7, state: 'merged', ci: null }], status: 'implemented' };
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', merged),
      node('nerv:F-1-T02', { dependsOn: ['bricks:F-9-T01'] }),
      node('bricks:F-9-T01', { ...merged, prs: [{ number: 12, state: 'merged', ci: null }] }),
    ];
    const hold = nervHold(['nerv:F-1-T01', 'nerv:F-1-T02'], nodes);
    assert.deepEqual(hold?.on, [
      'nerv:F-1-T00 to be verified (merged in #7)',
      'bricks:F-9-T01 to be verified (merged in #12)',
    ]);
    assert.deepEqual(hold?.causes, ['verification']);
    // Review of #2000: the action names the verification, not "done or merged".
    const status: QueueIdleStatus = {
      queue: 1,
      control: null,
      held: heldText(hold!.on, 'en'),
      batch: 32,
      job: null,
      wait: heldText(hold!.on, 'en'),
      causes: hold!.causes,
    };
    const [h] = queueHealth([status], new Map(), new Date('2030-01-01T01:00:00Z'), 'en');
    assert.equal(h!.state, 'waiting');
    assert.deepEqual(h!.causes, ['verification']);
    assert.equal(h!.action, 'starts once the prerequisite is verified');
    assert.doesNotMatch(h!.action!, /merged/);
    const [it] = queueHealth([status], new Map(), new Date('2030-01-01T01:00:00Z'), 'it');
    assert.equal(it!.action, 'avvia quando il prerequisito è verificato');
  });

  it('resumes by itself once the cause clears', () => {
    const out = node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] });
    assert.ok(nervHold(['nerv:F-1-T01'], [out, node('bricks:F-9-T01')]));
    assert.equal(nervHold(['nerv:F-1-T01'], [out, node('bricks:F-9-T01', { state: 'done' })]), null);
  });

  it('a queue held by NERV is not idle; the owner control still wins', () => {
    const held: QueueIdleStatus = {
      queue: 1,
      control: null,
      held: 'paused by NERV: waits on bricks:F-9-T01',
      batch: 32,
      job: null,
      wait: 'paused by NERV: waits on bricks:F-9-T01',
      causes: ['prerequisite'],
    };
    assert.equal(shouldWork(held, 1), false);
    const since = trackIdle(new Map([[1, '2030-01-01T00:00:00.000Z']]), [held], 1, new Date('2030-01-01T01:00:00Z'));
    // B-441-T08 (requirement changed): a held queue starts nothing, so health never says "working" for it.
    const [h] = queueHealth([held], since, new Date('2030-01-01T01:00:00Z'), 'en');
    assert.equal(h!.state, 'waiting');
    assert.equal(h!.wait, held.wait);
    assert.deepEqual(h!.causes, ['prerequisite']);
    assert.equal(shouldWork({ ...held, held: null }, 1), true);
    assert.equal(shouldWork({ ...held, held: null, control: 'paused' }, 1), false);
  });
});

// Review of #1907: a held queue was never reported idle or stuck, and its hold had no notice and no time limit. Across
// the join: queue store → supervisor pass → hold → notice, status and health, with quiet hours 23:00-08:00 (UTC here).
describe('B-441-T04 a held queue tells the owner and turns stuck when the hold lasts', () => {
  it('says the hold once after quiet hours, is stuck after 2 hours, and resumes when the cause clears', async () => {
    const A1 = 'alpha:F-001-T01';
    const B9 = 'beta:F-009-T01';
    const db = new DatabaseSync(':memory:');
    const queues = new QueueStore(db);
    let clock = new Date('2030-01-08T23:30:00Z');
    let prereq = node(B9);
    let count = 1;
    const cards: { id: string; args: StartBatchCard }[] = [];
    const notes: string[] = [];
    const starts: string[] = [];
    const supervisor = new QueueSupervisor({
      db,
      settings: () => ({ queues: count }),
      nodes: async () => [node(A1, { dependsOn: [B9] }), prereq],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async (action) => {
        cards.push({ id: `ap-${cards.length + 1}`, args: action.args as unknown as StartBatchCard });
        return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'invented' };
      },
      startStep: async (p) => {
        starts.push(p.step);
        return { state: 'running', jobId: 'job-1' };
      },
      notify: (message) => notes.push(message),
      quiet: (at) => at.getUTCHours() >= 23 || at.getUTCHours() < 8,
      now: () => clock,
    });
    queues.freeze(1, [A1], clock);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0]!.args as unknown as Record<string, unknown>,
      'ap-1',
    );
    await supervisor.tick();
    const status = () => supervisor.status()[0]!;
    assert.match(status().held!, /beta:F-009-T01/);
    assert.equal(status().state, 'paused');
    // F-276-T08: the queue's history names who paused it; NERV's own hold is never the owner's pause.
    const said = () => ({
      ...db.prepare('SELECT state, reason_en, reason_it FROM queue_state_changes ORDER BY id DESC LIMIT 1').get(),
    });
    assert.deepEqual(said(), {
      state: 'paused',
      reason_en: 'paused by NERV: waits on beta:F-009-T01',
      reason_it: 'in pausa da NERV: aspetta beta:F-009-T01',
    });
    assert.deepEqual(notes, [], 'quiet hours hold the notice');
    clock = new Date('2030-01-09T01:00:00Z');
    await supervisor.tick();
    assert.equal(supervisor.health()[0]!.state, 'waiting', 'a hold under 2 hours is waiting, not stuck, not working');
    assert.equal(supervisor.health()[0]!.noEnd, null, 'B-505-T02: a hold within its limit is no Stuck one');
    clock = new Date('2030-01-09T08:05:00Z');
    await supervisor.tick();
    assert.equal(notes.length, 1, 'said at the first pass after quiet hours');
    assert.match(notes[0]!, /^Q-01 .*beta:F-009-T01/);
    assert.equal(status().state, 'stuck', 'a hold past 2 hours is stuck');
    const h = supervisor.health()[0]!;
    assert.equal(h.state, 'idle');
    assert.deepEqual(h.causes, ['prerequisite']);
    assert.match(h.wait!, /beta:F-009-T01/);
    assert.equal(h.since, '2030-01-08T23:30:00.000Z', 'since the hold began');
    assert.equal(h.noEnd, 'stuck', 'B-505-T02: nothing says when it ends');
    await supervisor.tick();
    assert.equal(notes.length, 1, 'once per hold spell');
    prereq = node(B9, { state: 'done' });
    await supervisor.tick();
    assert.deepEqual(starts, [A1], 'the cause cleared: the queue starts its step');
    assert.equal(supervisor.health()[0]!.state, 'working', 'working while its job runs');
    assert.equal(status().held, null);
    assert.equal(supervisor.health()[0]!.noEnd, null);
    count = 0;
    await supervisor.tick();
    assert.equal(supervisor.health()[0]!.noEnd, 'drain', 'B-505-T02: above the count, its running job is its last');
  });
});
