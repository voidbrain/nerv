// B-444-T07 (from the #2036 and #2083 reviews): a queue.allow or queue.allow_night card is bound to its grant when it is
// made, so an approval in the gap before the supervisor writes the card id can only match its own card, and a stale
// card with the same terms (a night's shared 'until' included) cannot bind a newer grant. Pending queue cards whose
// grant is gone are cancelled. Fake clock, fake ledger rows, a real queue store. Invented queue and steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveQueueAllow, approveQueueNight } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

const A1 = 'alpha:F-001-T01';
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: id.split(':')[0]!,
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;

function harness() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE actions(id TEXT PRIMARY KEY, sortie_id TEXT, tool TEXT NOT NULL, args TEXT NOT NULL, ballot TEXT, created TEXT);' +
      'CREATE TABLE approvals(id TEXT PRIMARY KEY, action_id TEXT, card TEXT, expires TEXT NOT NULL, decision TEXT, decided TEXT, source TEXT);',
  );
  const queues = new QueueStore(db);
  const clock = new Date('2030-01-08T09:00:00.000Z');
  const acts: { id: string; tool: string; args: Record<string, unknown> }[] = [];
  const cancelled: string[] = [];
  const deps: QueueSupervisorDeps = {
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [node(A1)],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (id) =>
      (db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async (action) => {
      const id = `card-${acts.length + 1}`;
      acts.push({ id, tool: action.tool, args: action.args });
      db.prepare('INSERT INTO actions(id, tool, args, created) VALUES(?, ?, ?, ?)').run(
        `act-${id}`,
        action.tool,
        JSON.stringify(action.args),
        clock.toISOString(),
      );
      db.prepare('INSERT INTO approvals(id, action_id, expires) VALUES(?, ?, ?)').run(
        id,
        `act-${id}`,
        new Date(clock.getTime() + 3_600_000).toISOString(),
      );
      return { approvalId: id, outcome: 'approval', reason: 'Blue' };
    },
    startStep: async () => ({ state: 'failed', reason: 'not used' }),
    coverBatch: async () => ({ approvalId: 'unused' }),
    cancelCard: async (id: string) => {
      cancelled.push(id);
      db.prepare("UPDATE approvals SET decision = 'reject' WHERE id = ?").run(id);
    },
    quietStart: () => new Date(clock.getTime() - 3_600_000),
    quietEnd: () => null,
    now: () => clock,
  };
  return { db, queues, clock, acts, cancelled, deps, supervisor: new QueueSupervisor(deps) };
}

const card = { queue: 1, runner: 'claude', model: 'default' };

describe('B-444-T07 the card carries its grant, so an approval can only match its own card', () => {
  it('queue.allow: a stale card with the same terms cannot bind a newer grant', () => {
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    const stores = { grants: queues.grants, queues, count: 1 };
    const old = queues.grants.proposeStanding(1, { runner: 'claude', model: 'default', until: null, steps: null })!;
    queues.grants.endStanding(1, 'Pause');
    const fresh = queues.grants.proposeStanding(1, { runner: 'claude', model: 'default', until: null, steps: null })!;
    // The new grant has no card id yet; the old card (made for `old`) is approved in the gap.
    assert.throws(
      () => approveQueueAllow(stores, { ...card, grant: old.id }, 'old-card'),
      /not the card Q-01 waits for/,
    );
    assert.equal(queues.grants.standingById(fresh.id)!.state, 'proposed');
    assert.equal(queues.grants.standingById(fresh.id)!.approval, null);
    // Its own card, made with its grant, is approved and binds.
    assert.deepEqual(approveQueueAllow(stores, { ...card, grant: fresh.id }, 'new-card'), {
      queue: 1,
      approved: true,
      until: null,
    });
    assert.equal(queues.grants.standingById(fresh.id)!.approval, 'new-card');
  });

  it('queue.allow_night: a stale night card with the same until cannot bind a newer grant', () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    const stores = { grants: queues.grants, queues, count: 1 };
    const terms = { runner: 'claude' as const, model: 'default', until, steps: null };
    const old = queues.grants.proposeStanding(1, terms)!;
    queues.grants.endStanding(1, 'Pause');
    const fresh = queues.grants.proposeStanding(1, terms)!;
    const night = (grant: string) => ({ queues: [{ ...card, until, grant }] });
    assert.throws(() => approveQueueNight(stores, night(old.id), 'old-card'), /not the card any queue waits for/);
    assert.equal(queues.grants.standingById(fresh.id)!.state, 'proposed');
    assert.deepEqual(approveQueueNight(stores, night(fresh.id), 'new-card'), { queues: [1], approved: true });
    assert.equal(queues.grants.standingById(fresh.id)!.approval, 'new-card');
  });

  it('the supervisor makes its queue.allow card with the grant it claimed', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.acts.length, 1);
    assert.equal(h.acts[0]!.tool, 'queue.allow');
    assert.equal(h.acts[0]!.args.grant, h.queues.grants.standing(1)!.id);
  });

  it('the supervisor makes its night card with each queue’s grant', async () => {
    const h = harness();
    h.deps.quietEnd = () => new Date(h.clock.getTime() + 5 * 3_600_000);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const night = h.acts.find((a) => a.tool === 'queue.allow_night')!;
    assert.ok(night, 'a night card was made');
    assert.deepEqual(
      (night.args.queues as { grant: string }[]).map((q) => q.grant),
      [h.queues.grants.standing(1)!.id],
    );
  });
});

describe('B-444-T07 pending queue cards left without a grant are cancelled', () => {
  it('a waiting card of a live proposed grant is left alone', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.deepEqual(h.cancelled, []);
  });

  it('a queue.allow card whose grant ended (Pause, Stop) is cancelled, once', async () => {
    const h = harness();
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.queues.grants.endStanding(1, 'paused');
    await h.supervisor.tick();
    await h.supervisor.tick();
    assert.deepEqual(h.cancelled, ['card-1']);
  });

  it('a night card whose every grant is gone is cancelled; one with a grant left is not', async () => {
    const h = harness();
    h.deps.quietEnd = () => new Date(h.clock.getTime() + 5 * 3_600_000);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const night = h.acts.find((a) => a.tool === 'queue.allow_night')!;
    await h.supervisor.tick();
    assert.deepEqual(h.cancelled, [], 'its grant still waits for it');
    h.queues.grants.endStanding(1, 'stopped');
    await h.supervisor.tick();
    assert.deepEqual(h.cancelled, [night.id]);
  });
});

// Review of #2335: a card whose arguments name no grant still bound the queue's newest grant with the same terms. Only
// an admin-token caller can make one: the supervisor's own cards always name their grant.
describe('B-444-T09 a queue card without its grant id approves nothing, through the real Store', () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const terms = { runner: 'claude' as const, model: 'default', until, steps: null };
  for (const [tool, args] of [
    ['queue.allow', { ...card, until }],
    ['queue.allow_night', { queues: [{ ...card, until }] }],
  ] as const)
    it(tool, () => {
      const store = new Store(':memory:');
      try {
        store.forecastSettings().save({ queues: 1 });
        const grants = store.queues().grants;
        grants.proposeStanding(1, terms);
        const sortie = store.ledger.openSortie(OWNER_SOURCE, 'Invented queue card', 'trusted');
        const { approvalId } = store.runAction(sortie, { tool, args, stage: 'production' });
        grants.endStanding(1, 'Pause');
        const fresh = grants.proposeStanding(1, terms)!;
        const decided = store.decide(approvalId!, 'approve', 'telegram');
        assert.equal(grants.standingById(fresh.id)!.state, 'proposed', 'the newer grant is not approved');
        assert.match(decided.error ?? '', /names no queue grant/);
      } finally {
        store.close();
      }
    });
});
