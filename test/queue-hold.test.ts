// B-441-T04: a queue whose every open step waits on another repository's work, a failing check or an owner decision
// is paused by NERV with that reason, and resumes by itself when the cause clears; the owner's Pause or Stop stays.
// Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { heldText, nervHold } from '../src/queue-hold.ts';
import { queueHealth, shouldWork, trackIdle, type QueueIdleStatus } from '../src/queue-idle.ts';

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
    assert.deepEqual(hold, ['bricks:F-9-T01', 'nerv:F-1-T00 #42', 'nerv:F-1-T09']);
    assert.equal(heldText(hold!, 'en'), 'paused by NERV: waits on bricks:F-9-T01, nerv:F-1-T00 #42, nerv:F-1-T09');
    assert.match(heldText(hold!, 'it'), /^in pausa da NERV: aspetta bricks:F-9-T01/);
  });

  it('the owner block a prerequisite reaches is named', () => {
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', { block: { kind: 'owner', id: 'nerv:F-1-T08' } }),
    ];
    assert.deepEqual(nervHold(['nerv:F-1-T01'], nodes), ['nerv:F-1-T08']);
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
      causes: [],
    };
    assert.equal(shouldWork(held, 1), false);
    const since = trackIdle(new Map([[1, '2030-01-01T00:00:00.000Z']]), [held], 1, new Date('2030-01-01T01:00:00Z'));
    assert.equal(queueHealth([held], since, new Date('2030-01-01T01:00:00Z'), 'en')[0]!.state, 'working');
    assert.equal(shouldWork({ ...held, held: null }, 1), true);
    assert.equal(shouldWork({ ...held, held: null, control: 'paused' }, 1), false);
  });
});
