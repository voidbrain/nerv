// B-536 (review of #2335): an approval is recorded, then its action runs. When NERV stops in between, the grant is still
// unused, and any later answer to the card ran it, a Reject too. Real Store on a throwaway database; the stop is the
// ledger's decision alone, then the store opened again. Invented reminders and queue only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { CodingJobs } from '../src/coding-job-runner.ts';
import { defaultPolicy } from '../src/policy.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

const policy = { ...defaultPolicy, blue: ['reminders.add'] };
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b536-'));
  const open = () => new Store(join(dir, 'nerv.db'), { policy, source: 'test' });
  let store = open();
  cleanups.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = (tool: string, args: Record<string, unknown>) => {
    const sortie = store.ledger.openSortie(OWNER_SOURCE, 'Invented request', 'trusted');
    const { actionId, approvalId, reason } = store.runAction(sortie, { tool, args, stage: 'production' });
    assert.ok(approvalId, reason);
    return { id: approvalId, sortie, actionId };
  };
  return {
    get store() {
      return store;
    },
    ask,
    reminder: () => ask('reminders.add', { title: 'Water the plants', due: '2099-01-01T09:00:00Z' }),
    pump() {
      store.ledger.setExternal([{ name: 'hub.run_pump', effect: 'physical', eva: 'eva-01' }]);
      return ask('hub.run_pump', { pumpId: 'p1' });
    },
    /** NERV records the approval and stops before it runs the action; then it starts again. */
    approveAndStop(id: string) {
      store.ledger.decide(id, 'approve', 'telegram');
      store.close();
      store = open();
    },
    card: (id: string) => ({ ...store.db.prepare('SELECT decision, source FROM approvals WHERE id=?').get(id) }),
    kinds: (sortie: string) => store.events(sortie).map((e) => e.kind),
  };
}

describe('B-536 an approval recorded before a stop and never run', () => {
  it('a Reject runs nothing, and neither does any later answer', () => {
    const h = setup();
    const { id, sortie } = h.reminder();
    h.approveAndStop(id);
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'reject' });
    assert.equal(h.store.list().length, 0, 'the reminder was not made');
    assert.deepEqual(h.card(id), { decision: 'reject', source: 'telegram' });
    assert.equal(h.store.sortie(sortie)?.status, 'failed', 'the request ends as not done');
    assert.deepEqual(h.store.decide(id, 'approve', 'telegram'), { decision: 'reject' });
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'reject' });
    assert.equal(h.store.list().length, 0);
    const kinds = h.kinds(sortie);
    assert.ok(kinds.includes('approval.approve') && kinds.includes('approval.reject'), 'the ledger keeps both answers');
    assert.ok(!kinds.includes('grant.used'));
  });

  it('a Reject of a queue card leaves its queue without an approval', () => {
    const h = setup();
    h.store.forecastSettings().save({ queues: 1 });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const grants = () => h.store.queues().grants;
    const grant = grants().proposeStanding(1, { runner: 'claude', model: 'default', until, steps: null })!;
    const { id } = h.ask('queue.allow', { queue: 1, runner: 'claude', model: 'default', until, grant: grant.id });
    h.approveAndStop(id);
    h.store.decide(id, 'reject', 'telegram');
    assert.equal(grants().standingById(grant.id)!.state, 'proposed');
  });

  it('a Reject of a package card ends the request and says so, once', () => {
    const h = setup();
    const pkg = { runId: 'job-invented', name: 'tiny-date', version: '1.2.3' };
    const { id } = h.ask('coding.install_package', pkg);
    h.approveAndStop(id);
    const told: unknown[] = [];
    h.store.codingJobs = { refusePackage: (card: unknown) => told.push(card) } as unknown as CodingJobs;
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'reject' });
    h.store.decide(id, 'reject', 'telegram');
    assert.deepEqual(told, [pkg]);
  });

  it('a Reject after the 60 seconds is recorded too, with no error', () => {
    const h = setup();
    const { id } = h.reminder();
    h.approveAndStop(id);
    h.store.db.prepare("UPDATE grants SET expires='2020-01-01T00:00:00.000Z'").run();
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'reject' });
    assert.equal(h.store.list().length, 0);
  });

  it('a start runs nothing by itself; the same Approve again runs the action once', () => {
    const h = setup();
    const { id } = h.reminder();
    h.approveAndStop(id);
    h.store.recoverQueues();
    h.store.expire();
    assert.equal(h.store.list().length, 0, 'nothing ran at the start');
    assert.equal(h.store.decide(id, 'approve', 'telegram').decision, 'approve');
    h.store.decide(id, 'approve', 'telegram');
    assert.equal(h.store.list().length, 1);
  });

  it('a Reject after the action ran changes nothing', () => {
    const h = setup();
    const { id } = h.reminder();
    h.store.decide(id, 'approve', 'telegram');
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'approve' });
    assert.deepEqual(h.card(id), { decision: 'approve', source: 'telegram' });
    assert.equal(h.store.list().length, 1);
  });

  // Review of #2397: an outside (MCP) tool has no executor here; the resumed request makes the call with the grant.
  it('a Reject of an outside tool’s approval withdraws it: the call is never authorised', () => {
    const h = setup();
    const { id, sortie, actionId } = h.pump();
    h.approveAndStop(id);
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'reject' });
    assert.deepEqual(h.card(id), { decision: 'reject', source: 'telegram' });
    assert.throws(() => h.store.authorizeApproved(sortie, actionId), /No approved MCP action/);
    assert.deepEqual(h.store.decide(id, 'approve', 'telegram'), { decision: 'reject' });
    assert.throws(() => h.store.authorizeApproved(sortie, actionId), /No approved MCP action/);
  });

  it('an outside tool whose call was already authorised keeps its first answer', () => {
    const h = setup();
    const { id, sortie, actionId } = h.pump();
    h.store.decide(id, 'approve', 'telegram');
    h.store.authorizeApproved(sortie, actionId);
    assert.deepEqual(h.store.decide(id, 'reject', 'telegram'), { decision: 'approve' });
    assert.deepEqual(h.card(id), { decision: 'approve', source: 'telegram' });
  });
});
