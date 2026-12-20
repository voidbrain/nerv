// B-424: a reorder whose actions.act reply is slower than the bus timeout. The Order tab follows the sortie (no
// "timed out after 5000 ms" as the error) and shows its outcome; a known gh/git failure reads as a plain reason on the
// Order tab and in the sorties list, the raw text stays in the sortie's events; the reorder PR always waits for the
// owner's Orange card, whatever the Sync Ratio (docs/decisions/workshop-v2.md). Neutral invented data.
import assert from 'node:assert/strict';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { builtinTools } from '../src/executors.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';
import { RpcFault } from '../src/rpc.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { reorderOutcome } from '../src/solution-order.ts';
import { explainSortie } from '../src/why.ts';
import { fakeLiveIndexOrder, makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const MOVED = ['beta:F-002', 'alpha:F-001', 'alpha:F-003'];
const GH_LOGIN =
  'Command failed: gh pr create --head reorder/1 --base main --title Reorder\nTo get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.';
type Ev = { sequence: number; kind: string; actionId: string | null; payload: unknown };

describe('B-424 the reorder PR waits for the owner at any Sync Ratio', () => {
  it('a Casper approval at Sync Ratio 90 still opens the Orange card', () => {
    const tool = builtinTools.find((t) => t.name === 'solution.reorder_pr');
    const b = ballot(
      { tool: 'solution.reorder_pr', args: {}, stage: 'production', trust: 'trusted', cost: 0 },
      tool,
      defaultPolicy,
      0,
      { seat: 'casper', vote: 'approve', reason: 'Matches.', confidence: 1 },
    );
    assert.equal(b.sync.value, 90);
    assert.equal(b.outcome, 'approval');
  });
});

describe('B-424 a failed action reads as a plain reason', () => {
  it('the sorties list names a known gh failure in plain words, never the command', () => {
    const why = explainSortie({
      status: 'failed',
      actions: 1,
      replied: false,
      last: {
        tool: 'solution.reorder_pr',
        outcome: 'grant',
        reason: 'Sync Ratio 90%.',
        decision: null,
        ran: 'failed',
        error: GH_LOGIN,
      },
    });
    assert.doesNotMatch(why, /Command failed|--head|GH_TOKEN/);
    assert.match(why, /solution\.reorder_pr failed/);
    assert.match(why, /GitHub did not accept NERV’s sign-in/);
  });

  it('an unknown failure keeps its own text', () => {
    const why = explainSortie({
      status: 'failed',
      actions: 1,
      replied: false,
      last: { tool: 'x.y', outcome: 'grant', reason: '', decision: null, ran: 'failed', error: 'disk full' },
    });
    assert.equal(why, 'x.y failed: disk full.');
  });

  it('the Order tab reads the outcome of a sortie whose action it never got an ID for', () => {
    const events: Ev[] = [
      { sequence: 1, kind: 'approval.requested', actionId: 'a1', payload: { approvalId: 'p1' } },
      { sequence: 2, kind: 'action.failed', actionId: 'a1', payload: { error: GH_LOGIN } },
    ];
    const outcome = reorderOutcome(events, null, null);
    assert.equal(outcome.state, 'failed');
    if (outcome.state !== 'failed') return;
    assert.match(outcome.failure!.en.reason, /sign-in/);
    assert.match(outcome.failure!.it.reason, /accesso/);
    assert.deepEqual(
      reorderOutcome([{ kind: 'approval.reject', actionId: null, payload: { approvalId: 'p1' } }], null, null),
      { state: 'rejected' },
    );
  });
});

describe('B-424 review: a followed sortie that ends without the reorder running', () => {
  it('a Casper veto on a slow bus stops the follow with the refusal reason', () => {
    const events = [
      { kind: 'ballot', actionId: 'a1', payload: { outcome: 'reject', reason: 'casper: Not what the owner asked.' } },
      { kind: 'sortie.failed', actionId: null, payload: {} },
    ];
    assert.deepEqual(reorderOutcome(events, null, null), {
      state: 'stopped',
      reason: 'casper: Not what the owner asked.',
    });
  });

  it('a sortie that ended failed with no action outcome stops the follow', () => {
    assert.deepEqual(reorderOutcome([{ kind: 'sortie.failed', actionId: null, payload: {} }], null, null), {
      state: 'stopped',
      reason: null,
    });
  });

  it('a timeout before the action exists (actions.preview) is an error, never "still running"', async () => {
    const fake = makeFakeCoordinator();
    const home = writeSolutionHome(fake.root, fake.checkout);
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const real = runtime.nervous.call.bind(runtime.nervous);
    // The bus timeout on actions.preview, raised as process-client does: a real 1 ms timer lost the race on Windows.
    runtime.nervous.call = (method, params, timeoutMs) =>
      method === 'actions.preview'
        ? Promise.reject(new RpcFault(-32001, 'nervous actions.preview timed out after 1 ms; outcome may be unknown.'))
        : real(method, params, timeoutMs);
    const token = 'p'.repeat(32);
    const server = makeServer(runtime, token);
    try {
      await runtime.ready();
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const view = fakeLiveIndexOrder(fake.checkout);
      if (view.state !== 'ready') throw new Error('order not ready');
      const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/actions`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({
          request: 'Reorder the solution order',
          tool: 'solution.reorder_pr',
          args: { refs: MOVED, base: view.base, deps: {} },
          stage: 'production',
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      assert.notEqual(res.status, 202, JSON.stringify(data));
      assert.notEqual(data.outcome, 'running');
      assert.match(String(data.error), /actions\.preview timed out/);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      await runtime.close();
      rmSync(fake.root, { recursive: true, force: true });
    }
  });
});

describe('B-424 the join: Order tab POST /api/actions -> nervous actions.act slower than the bus -> sortie outcome', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it('answers with the sortie to follow instead of the bus timeout, and the sortie carries the plain outcome', async () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.checkout);
    // The push is refused the way B-192 saw it, so the approved action fails with a known reason.
    const hook = join(fake.checkout, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/bin/sh\necho "pre-push: line 3: exec: node: not found" >&2\nexit 127\n');
    chmodSync(hook, 0o755);
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    // The nervous process answers actions.act after the bus gave up, as on the slow host of 2026-12-15.
    const real = runtime.nervous.call.bind(runtime.nervous);
    // The bus gives up at once, raised as process-client does: a real 1 ms timer lost the race on Windows (windows-1
    // got the action's own reply first); the call itself goes on, as the action does in its sortie.
    runtime.nervous.call = (method, params, timeoutMs) => {
      if (method !== 'actions.act') return real(method, params, timeoutMs);
      real(method, params, timeoutMs).catch(() => undefined);
      return Promise.reject(new RpcFault(-32001, 'nervous actions.act timed out after 1 ms; outcome may be unknown.'));
    };
    const token = 'r'.repeat(32);
    const server = makeServer(runtime, token);
    try {
      await runtime.ready();
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(origin + path, {
          method,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };
      const view = fakeLiveIndexOrder(fake.checkout);
      if (view.state !== 'ready') throw new Error('order not ready');
      const act = await call('POST', '/api/actions', {
        request: 'Reorder the solution order',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
        stage: 'production',
      });
      assert.equal(act.status, 202, JSON.stringify(act.data));
      assert.equal(act.data.outcome, 'running');
      assert.doesNotMatch(JSON.stringify(act.data), /timed out after/);
      const sortieId = String(act.data.sortieId);
      assert.match(sortieId, /^[a-f0-9-]{36}$/);

      const events = async () => (await call('GET', `/api/sorties/${sortieId}/events`)).data as unknown as Ev[];
      const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
        for (let i = 0; i < 200; i++) {
          const v = await read();
          if (v !== undefined) return v;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('timed out waiting');
      };
      const requested = await until(async () => (await events()).find((e) => e.kind === 'approval.requested'));
      assert.deepEqual(reorderOutcome(await events(), null, null), { state: 'waiting' });
      const approvalId = String((requested.payload as { approvalId: string }).approvalId);
      const decided = await call('POST', `/api/approvals/${approvalId}`, { decision: 'approve' });
      assert.equal(decided.status, 200);

      const outcome = await until(async () => {
        const o = reorderOutcome(await events(), null, null);
        return o.state === 'waiting' ? undefined : o;
      });
      assert.equal(outcome.state, 'failed');
      if (outcome.state !== 'failed') return;
      assert.match(outcome.message, /node: not found/, 'the raw text stays in the sortie');
      assert.match(outcome.failure!.en.reason, /Node\.js/);
      assert.match(outcome.failure!.it.reason, /Node\.js/);

      const list = (await call('GET', '/api/sorties')).data as unknown as { id: string; why: string }[];
      const row = list.find((s) => s.id === sortieId);
      assert.ok(row);
      assert.doesNotMatch(row.why, /pre-push|not found/);
      assert.match(row.why, /Node\.js/);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      await runtime.close();
    }
  });
});
