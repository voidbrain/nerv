// F-185-T04 (docs/design/F-185-T04.md, item 6): the queue.start_batch card is re-checked when the owner approves it.
// The card goes through the real gate (Store.runAction, Store.decide); the executor approves only the grant proposed
// with that card, for a queue within the count, its current batch as frozen, with a step still open. Invented steps.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { batchBrief, jobBrief } from '../src/batch-brief.ts';
import { builtinTools } from '../src/executors.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
const stores: Store[] = [];
// Windows cannot remove a folder whose database is still open: close each store first.
after(() => {
  stores.forEach((s) => s.close());
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
});

const STEPS = ['alpha:F-001-T01', 'alpha:F-001-T02'];

function setup(queues = 2, queue = 1) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-queue-start-batch-'));
  roots.push(root);
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  store.forecastSettings().save({ queues });
  const q = store.queues();
  const b = q.freeze(queue, STEPS);
  const card: StartBatchCard = {
    queue,
    batch: b.batch,
    frozen: b.frozen,
    template: QUEUE_PROMPT,
    brief: batchBrief(b),
    steps: STEPS.map((step) => ({ step, repo: 'alpha', runner: 'claude', model: 'default' })),
  };
  /** Proposes the grant, then its card through the gate, as the supervisor does; returns the card's approval id. */
  const propose = () => {
    const grant = q.grants.propose(queue, b.batch, b.frozen, card.steps)!;
    assert.ok(grant, 'the grant is claimed');
    const sortieId = store.ledger.openSortie('owner', `Queue ${queue}, batch ${b.batch}`, 'trusted');
    const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
    assert.equal(res.outcome, 'approval');
    q.grants.setApproval(queue, b.batch, grant.round, res.approvalId!);
    return res.approvalId!;
  };
  return { store, q, b, card, propose };
}

describe('F-185-T04: queue.start_batch is re-checked at approval', () => {
  it('is always the owner’s card, also at Sync Ratio 100', () => {
    const tool = builtinTools.find((t) => t.name === 'queue.start_batch');
    assert.ok(tool?.owner, 'queue.start_batch is an owner tool');
    const b = ballot(
      { tool: 'queue.start_batch', args: {}, trust: 'trusted', stage: 'production', cost: 0 },
      tool,
      { ...defaultPolicy, syncThreshold: 0 },
      0,
      { seat: 'casper', vote: 'approve', reason: 'ok', confidence: 1 },
    );
    assert.equal(b.outcome, 'approval');
    assert.equal(b.pattern, 'blue');
  });

  it('a valid card approves its grant', () => {
    const { store, q, b, propose } = setup();
    const id = propose();
    const decided = store.decide(id, 'approve', 'owner');
    assert.equal(decided.error, undefined);
    assert.equal(q.grants.get(1, b.batch)!.state, 'approved');
    assert.equal(q.grants.get(1, b.batch)!.approval, id);
  });

  it('B-467-T06: a card with the job’s brief is approved, and so is one that waited since before it (above)', () => {
    const { store, q, b, card, propose } = setup();
    card.brief = jobBrief(b);
    assert.equal(store.decide(propose(), 'approve', 'owner').error, undefined);
    assert.equal(q.grants.get(1, 1)!.state, 'approved');
  });

  it('refuses a card whose queue is above the number of queues', () => {
    const { store, q, b, propose } = setup(2, 2);
    const id = propose();
    store.forecastSettings().save({ queues: 1 });
    assert.match(String(store.decide(id, 'approve', 'owner').error), /Q-02 is above the 1 queue/);
    assert.equal(q.grants.get(2, b.batch)!.state, 'proposed');
  });

  it('refuses a card for a batch that is no longer the queue’s current one', () => {
    const { store, q, propose } = setup();
    const id = propose();
    for (const s of STEPS) q.progress(1, s, { state: 'done', pr: 1 });
    q.sweep(1, 'skipped', 'invented: nothing to sweep');
    q.report(1, 'Landed\nFailed\nWaiting on the owner\nNext batch');
    q.freeze(1, ['alpha:F-001-T03']);
    assert.match(String(store.decide(id, 'approve', 'owner').error), /batch 1 is no longer Q-01's current batch/);
  });

  it('refuses a card for a refrozen batch (frozen differs)', () => {
    const { store, q, b, propose } = setup();
    const id = propose();
    store.db.prepare('UPDATE queue_batches SET frozen = ? WHERE queue = 1 AND batch = ?').run('2030-01-01', b.batch);
    assert.match(String(store.decide(id, 'approve', 'owner').error), /refrozen/);
    assert.equal(q.grants.get(1, b.batch)!.state, 'proposed');
  });

  it('refuses a card whose steps are all done', () => {
    const { store, q, propose } = setup();
    const id = propose();
    for (const s of STEPS) q.progress(1, s, { state: 'done', pr: 1 });
    assert.match(String(store.decide(id, 'approve', 'owner').error), /every step of batch 1 is done/);
  });

  it('refuses a stale card after a re-proposal: only the newest card counts', () => {
    const { store, q, b, propose } = setup();
    const old = propose();
    q.grants.refuse(1, b.batch, 'invented: declined');
    const fresh = propose();
    assert.equal(q.grants.get(1, b.batch)!.round, 2);
    assert.match(String(store.decide(old, 'approve', 'owner').error), /not the card Q-01 waits for/);
    assert.equal(q.grants.get(1, b.batch)!.state, 'proposed');
    assert.equal(store.decide(fresh, 'approve', 'owner').error, undefined);
    assert.equal(q.grants.get(1, b.batch)!.state, 'approved');
  });

  it('refuses a card whose steps differ from the grant’s', () => {
    const { store, q, b, card } = setup();
    const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
    const sortieId = store.ledger.openSortie('owner', 'Q-01', 'trusted');
    const changed = { ...card, steps: [{ ...card.steps[0]!, runner: 'codex', model: 'default' }] };
    const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: changed, stage: 'production' });
    q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
    assert.match(String(store.decide(res.approvalId!, 'approve', 'owner').error), /steps differ/);
  });
});
