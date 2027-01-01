// F-150-T01: the solution order the live index card reorders, sent by the coordinator's reorder job (decision b):
// unit tests for the shared reading/validation and the job/PR logic, and the join across the card's HTTP calls
// (read order -> propose -> gated action -> approval -> PR link in the events) with a fake coordinator checkout.
// Neutral invented data.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  isStaleOrderMessage,
  orderDepsFromGraph,
  parseReorderRequest,
  readOrderProposeAnswer,
  readLiveIndexOrderAnswer,
  reorderOutcome,
  STALE_ORDER_MESSAGE,
  type SolutionOrderView,
} from '../src/solution-order.ts';
import {
  openReorderPr,
  proposeFromOrigin,
  proposeSolutionOrder,
  validateSolutionConfig,
} from '../src/solution-order-job.ts';
import { explainActionFailure, type ActionFailure } from '../src/action-failure.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import {
  advanceRemoteOrder,
  fakeLiveIndexOrder,
  makeFakeCoordinator,
  makeFakeSolution,
  ORDER_TEXT,
  orderJson,
  remoteHasBranch,
  writeSolutionHome,
} from './fixtures/solution-order.ts';

const BASE = 'a'.repeat(64);
const REFS = ['alpha:F-001', 'beta:F-002', 'alpha:F-003'];
const MOVED = ['beta:F-002', 'alpha:F-001', 'alpha:F-003'];

describe('F-150 solution config and request validation', () => {
  it('accepts an absolute checkout path and refuses anything else', () => {
    assert.deepEqual(validateSolutionConfig({ checkout: '/tmp/coordinator' }), { checkout: '/tmp/coordinator' });
    for (const bad of [null, {}, { checkout: 'relative/path' }, { checkout: 3 }, { checkout: '/a', extra: 1 }]) {
      assert.throws(() => validateSolutionConfig(bad), /solution/);
    }
  });

  it('parses a reorder request and refuses invalid refs, base, deps and keys', () => {
    assert.deepEqual(parseReorderRequest({ refs: REFS, base: BASE, deps: { 'alpha:F-003': ['alpha:F-001'] } }), {
      refs: REFS,
      base: BASE,
      deps: { 'alpha:F-003': ['alpha:F-001'] },
    });
    assert.deepEqual(parseReorderRequest({ refs: REFS, base: BASE }), { refs: REFS, base: BASE, deps: {} });
    const bad = [
      {},
      { refs: [], base: BASE },
      { refs: 'alpha:F-001', base: BASE },
      { refs: ['alpha:F-001', 'alpha:F-001'], base: BASE },
      { refs: ['not a ref'], base: BASE },
      { refs: REFS, base: 'xyz' },
      { refs: REFS, base: BASE, deps: { 'alpha:F-003': 'alpha:F-001' } },
      { refs: REFS, base: BASE, deps: { 'alpha:F-003': [42] } },
      { refs: REFS, base: BASE, extra: true },
      { refs: Array.from({ length: 201 }, (_, i) => `alpha:F-${String(i).padStart(3, '0')}`), base: BASE },
    ];
    for (const value of bad) assert.throws(() => parseReorderRequest(value), Error);
  });
});

describe('F-150 job answers are read only in the contract shape', () => {
  it('reads the live index order answer with refs and base, and refuses malformed ones (F-164-T15)', () => {
    const item = (ref: string, note = '') => ({ rank: 1, ref, note, known: true });
    assert.deepEqual(readLiveIndexOrderAnswer({ items: [item('alpha:F-001', 'n')], base: BASE, problem: null }), {
      refs: [{ ref: 'alpha:F-001', note: 'n' }],
      base: BASE,
    });
    assert.deepEqual(readLiveIndexOrderAnswer({ items: [{ ref: 'alpha:F-001' }], base: BASE }), {
      refs: [{ ref: 'alpha:F-001', note: '' }],
      base: BASE,
    });
    assert.throws(() => readLiveIndexOrderAnswer({ items: [], base: null, problem: 'order: bad' }), /order: bad/);
    assert.throws(
      () => readLiveIndexOrderAnswer({ items: [], base: null, problem: null }),
      /update the coordinator index/,
    );
    for (const bad of [null, {}, { items: 'x', base: BASE }, { items: [{ ref: 'nope' }], base: BASE }]) {
      assert.throws(() => readLiveIndexOrderAnswer(bad), Error);
    }
  });

  it('reads a propose answer, ok or refusal, and refuses garbage', () => {
    const ok = { ok: true, content: 'c', title: 't', moves: [{ ref: 'alpha:F-001', from: 1, to: 2 }], base: BASE };
    assert.deepEqual(readOrderProposeAnswer(ok), ok);
    assert.deepEqual(readOrderProposeAnswer({ ok: true, content: 'c', title: null, moves: [], base: BASE }), {
      ok: true,
      content: 'c',
      title: null,
      moves: [],
      base: BASE,
    });
    assert.deepEqual(readOrderProposeAnswer({ ok: false, message: 'no' }), { ok: false, message: 'no' });
    for (const bad of [null, {}, { ok: true }, { ok: false }, { ok: 'yes' }]) {
      assert.throws(() => readOrderProposeAnswer(bad), Error);
    }
  });

  it('knows the stale-list message of the coordinator contract', () => {
    assert.equal(isStaleOrderMessage(STALE_ORDER_MESSAGE), true);
    assert.equal(isStaleOrderMessage('unknown item alpha:F-999 in the proposed order'), false);
  });
});

describe('F-150 dependency edges from the work graph', () => {
  it('maps dependsOn to {ref: [prereqs]} for the refs in the order only', () => {
    const nodes = [
      { id: 'alpha:F-001', dependsOn: ['beta:F-002', 'gamma:F-009'] },
      { id: 'beta:F-002', dependsOn: [] },
      { id: 'alpha:F-003', dependsOn: ['alpha:F-001'] },
      { id: 'gamma:F-009', dependsOn: ['alpha:F-003'] },
    ];
    assert.deepEqual(orderDepsFromGraph(nodes, ['alpha:F-003', 'alpha:F-001']), {
      'alpha:F-003': ['alpha:F-001'],
    });
    assert.deepEqual(orderDepsFromGraph(nodes, []), {});
    assert.deepEqual(orderDepsFromGraph([], REFS), {});
  });
});

describe('F-150 the outcome the card polls from the sortie events', () => {
  const ev = (kind: string, actionId: string | null, payload: unknown) => ({ kind, actionId, payload });
  it('stays waiting without a terminal event for its action', () => {
    assert.deepEqual(reorderOutcome([ev('ballot', 'a1', {})], 'a1', 'c1'), { state: 'waiting' });
    assert.deepEqual(
      reorderOutcome([ev('action.done', 'other', { result: { prUrl: 'https://x.invalid/1' } })], 'a1', 'c1'),
      {
        state: 'waiting',
      },
    );
  });
  it('reads the PR link from action.done', () => {
    assert.deepEqual(
      reorderOutcome(
        [ev('action.done', 'a1', { tool: 'solution.reorder_pr', result: { prUrl: 'https://github.com/x/y/pull/1' } })],
        'a1',
        'c1',
      ),
      { state: 'done', prUrl: 'https://github.com/x/y/pull/1' },
    );
    assert.equal(reorderOutcome([ev('action.done', 'a1', { result: {} })], 'a1', 'c1').state, 'failed');
  });
  it('reads a failure, marking the stale-list message', () => {
    assert.deepEqual(reorderOutcome([ev('action.failed', 'a1', { error: STALE_ORDER_MESSAGE })], 'a1', 'c1'), {
      state: 'failed',
      message: STALE_ORDER_MESSAGE,
      stale: true,
      failure: explainActionFailure(STALE_ORDER_MESSAGE), // B-193: the owner's plain-words explanation
    });
    assert.deepEqual(reorderOutcome([ev('action.failed', 'a1', { error: 'unknown item' })], 'a1', 'c1'), {
      state: 'failed',
      message: 'unknown item',
      stale: false,
      failure: explainActionFailure('unknown item'),
    });
  });
  it('reads a rejected or expired card', () => {
    assert.deepEqual(reorderOutcome([ev('approval.reject', null, { approvalId: 'c1' })], 'a1', 'c1'), {
      state: 'rejected',
    });
    assert.deepEqual(reorderOutcome([ev('approval.expired', null, { approvalId: 'c1' })], 'a1', 'c1'), {
      state: 'expired',
    });
    assert.deepEqual(reorderOutcome([ev('approval.reject', null, { approvalId: 'other' })], 'a1', 'c1'), {
      state: 'waiting',
    });
  });
});

describe('F-150 reading and proposing through the coordinator job', () => {
  it('proposes with the refs, deps and base in files the job reads', () => {
    let captured: { refs: unknown; deps: unknown; args: string[] } | null = null;
    const answer = proposeSolutionOrder({
      checkout: '/tmp/coordinator',
      refs: MOVED,
      base: BASE,
      deps: { 'alpha:F-003': ['alpha:F-001'] },
      run: (args) => {
        const refsFile = args[args.indexOf('--refs-file') + 1]!;
        const depsFile = args[args.indexOf('--deps-file') + 1]!;
        captured = {
          refs: JSON.parse(readFileSync(refsFile, 'utf8')),
          deps: JSON.parse(readFileSync(depsFile, 'utf8')),
          args,
        };
        return JSON.stringify({ ok: true, content: 'next', title: 'Reorder', moves: [], base: BASE });
      },
    });
    assert.equal(answer.ok, true);
    assert.deepEqual(captured!.refs, MOVED);
    assert.deepEqual(captured!.deps, { 'alpha:F-003': ['alpha:F-001'] });
    assert.equal(captured!.args[0], 'propose');
    assert.equal(captured!.args[captured!.args.indexOf('--base') + 1], BASE);
  });

  it('marks the stale refusal and keeps other refusals as they are', () => {
    const stale = proposeSolutionOrder({
      checkout: '/tmp/coordinator',
      refs: MOVED,
      base: BASE,
      deps: {},
      run: () => JSON.stringify({ ok: false, message: STALE_ORDER_MESSAGE }),
    });
    assert.deepEqual(stale, { ok: false, message: STALE_ORDER_MESSAGE, stale: true });
    const unknown = proposeSolutionOrder({
      checkout: '/tmp/coordinator',
      refs: MOVED,
      base: BASE,
      deps: {},
      run: () => JSON.stringify({ ok: false, message: 'unknown item alpha:F-999 in the proposed order' }),
    });
    assert.deepEqual(unknown, {
      ok: false,
      message: 'unknown item alpha:F-999 in the proposed order',
      stale: false,
    });
  });
});

describe('F-150 openReorderPr: a temp worktree, a PR, and nothing left behind', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });
  const proposeRun = (content: string) => () =>
    JSON.stringify({
      ok: true,
      content,
      title: 'Reorder solution order: beta:F-002 2→1',
      moves: [{ ref: 'beta:F-002', from: 2, to: 1 }],
      base: BASE,
    });

  it('commits the proposed content in a temp worktree, pushes, opens the PR and removes the worktree', () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const nextContent = orderJson([
      { ref: 'beta:F-002' },
      { ref: 'alpha:F-001', note: 'first note' },
      { ref: 'alpha:F-003', note: 'third note' },
    ]);
    const result = openReorderPr({
      checkout: fake.checkout,
      refs: MOVED,
      base: BASE,
      deps: {},
      run: proposeRun(nextContent),
      opener: ({ branch, baseBranch, title, body }) => {
        // Harness 18.6.0: a pull request that is no change of records only says what it is, or check:pr-record refuses it.
        assert.match(body, /\nNo repair: \S+ \S+/);
        assert.match(branch, /^reorder\//);
        assert.equal(baseBranch, 'main');
        assert.match(title, /Reorder solution order/);
        return 'https://github.com/example/solution/pull/7';
      },
    });
    assert.equal(result.prUrl, 'https://github.com/example/solution/pull/7');
    assert.equal(remoteHasBranch(fake.remote, result.branch), true);
    // The primary checkout is untouched and the temporary worktree and branch are gone.
    assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
    const worktrees = execFileSync('git', ['-C', fake.checkout, 'worktree', 'list'], { encoding: 'utf8' });
    assert.equal(worktrees.trim().split('\n').length, 1);
    const branches = execFileSync('git', ['-C', fake.checkout, 'branch', '--list', 'reorder/*'], { encoding: 'utf8' });
    assert.equal(branches.trim(), '');
    // The pushed branch carries exactly the proposed content (the local branch is gone; the remote ref remains).
    const pushed = execFileSync(
      'git',
      ['-C', fake.checkout, 'show', `origin/${result.branch}:docs/solution-order.json`],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(pushed, nextContent);
  });

  it('F-164-T16: reads and writes docs/solution-order.json when the manifest names no order file, notes kept', () => {
    const fake = makeFakeCoordinator({ named: false });
    roots.push(fake.root);
    const result = openReorderPr({
      checkout: fake.checkout,
      refs: MOVED,
      base: createHash('sha256').update(ORDER_TEXT).digest('hex'),
      deps: {},
      opener: () => 'https://github.com/example/solution/pull/9',
    });
    const pushed = execFileSync(
      'git',
      ['-C', fake.checkout, 'show', `origin/${result.branch}:docs/solution-order.json`],
      {
        encoding: 'utf8',
      },
    );
    assert.deepEqual(JSON.parse(pushed).items, [
      { ref: 'beta:F-002' },
      { ref: 'alpha:F-001', note: 'first note' },
      { ref: 'alpha:F-003', note: 'third note' },
    ]);
  });

  it('checks the proposal against origin as it is now, not the checkout (F-164-T15)', () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const moved = advanceRemoteOrder(fake);
    const seen: string[] = [];
    const run = (args: string[]) => {
      const dir = args[args.indexOf('--checkout') + 1]!;
      // A Windows worktree checks out CRLF; the job parses items, so only the line endings may differ.
      seen.push(readFileSync(join(dir, 'docs/solution-order.json'), 'utf8').replace(/\r\n/g, '\n'));
      return JSON.stringify({ ok: false, message: STALE_ORDER_MESSAGE });
    };
    // The live index served the old order; origin moved meanwhile: both paths refuse it as stale.
    assert.deepEqual(proposeFromOrigin({ checkout: fake.checkout, refs: MOVED, base: BASE, deps: {}, run }), {
      ok: false,
      message: STALE_ORDER_MESSAGE,
      stale: true,
    });
    assert.throws(
      () =>
        openReorderPr({
          checkout: fake.checkout,
          refs: MOVED,
          base: BASE,
          deps: {},
          run,
          opener: () => {
            throw new Error('must not open a PR');
          },
        }),
      /order changed since the card loaded/,
    );
    assert.deepEqual(seen, [moved, moved]);
    // The checkout's own copy is untouched and still the old one.
    assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
  });

  it('refuses a stale base or a no-op before any git write', () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    assert.throws(
      () =>
        openReorderPr({
          checkout: fake.checkout,
          refs: MOVED,
          base: BASE,
          deps: {},
          run: () => JSON.stringify({ ok: false, message: STALE_ORDER_MESSAGE }),
          opener: () => {
            throw new Error('must not open a PR');
          },
        }),
      /order changed since the card loaded/,
    );
    assert.throws(
      () =>
        openReorderPr({
          checkout: fake.checkout,
          refs: REFS,
          base: BASE,
          deps: {},
          run: () => JSON.stringify({ ok: true, content: ORDER_TEXT, title: null, moves: [], base: BASE }),
          opener: () => {
            throw new Error('must not open a PR');
          },
        }),
      /nothing to reorder/,
    );
    const branches = execFileSync('git', ['-C', fake.checkout, 'branch', '--list', 'reorder/*'], { encoding: 'utf8' });
    assert.equal(branches.trim(), '');
    assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
  });
});

describe('F-150 the join: card HTTP calls -> reorder job -> Orange gate -> PR link', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  async function setup() {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.checkout);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/solution/pull/7';
    Object.assign(store, {
      liveIndexOrder: () => fakeLiveIndexOrder(fake.checkout),
      proposeOrder: (input: unknown) => {
        const { refs, base, deps } = parseReorderRequest(input);
        return proposeFromOrigin({ checkout: fake.checkout, refs, base, deps });
      },
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    const close = async () => {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    };
    return { fake, store, call, close };
  }

  it('reads the order, proposes success, stale base and unknown reference through the fake coordinator', async () => {
    const { fake, call, close } = await setup();
    try {
      const read = await call('GET', '/api/live-index/order');
      assert.equal(read.status, 200);
      const view = read.data as unknown as SolutionOrderView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;
      assert.deepEqual(
        view.refs.map((r) => r.ref),
        REFS,
      );
      assert.match(view.base, /^[a-f0-9]{64}$/);

      const ok = await call('POST', '/api/live-index/order/propose', { refs: MOVED, base: view.base, deps: {} });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.ok, true);
      assert.match(String(ok.data.title), /beta:F-002 2→1/);
      assert.equal(JSON.parse(String(ok.data.content)).items[0].ref, 'beta:F-002');

      const stale = await call('POST', '/api/live-index/order/propose', {
        refs: MOVED,
        base: 'b'.repeat(64),
        deps: {},
      });
      assert.equal(stale.status, 200);
      assert.equal(stale.data.ok, false);
      assert.equal(stale.data.stale, true);

      const unknown = await call('POST', '/api/live-index/order/propose', {
        refs: ['alpha:F-999', ...REFS.slice(1)],
        base: view.base,
        deps: {},
      });
      assert.equal(unknown.data.ok, false);
      assert.match(String(unknown.data.message), /unknown item alpha:F-999/);

      const flip = await call('POST', '/api/live-index/order/propose', {
        refs: ['alpha:F-003', 'beta:F-002', 'alpha:F-001'],
        base: view.base,
        deps: { 'alpha:F-003': ['alpha:F-001'] },
      });
      assert.equal(flip.data.ok, false);
      assert.match(String(flip.data.message), /alpha:F-003 depends on alpha:F-001/);

      const bad = await call('POST', '/api/live-index/order/propose', { refs: 'nope', base: view.base });
      assert.equal(bad.status, 400);
      assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
    } finally {
      await close();
    }
  });

  it('opens the PR only after the owner approves the Orange card, and the card can poll the link', async () => {
    const { fake, store, call, close } = await setup();
    try {
      const read = await call('GET', '/api/live-index/order');
      const view = read.data as unknown as SolutionOrderView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;
      const act = await call('POST', '/api/actions', {
        request: 'Reorder the solution order',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
        stage: 'production',
      });
      assert.equal(act.status, 200);
      assert.equal(act.data.outcome, 'approval');
      assert.equal(act.data.pattern, 'orange');
      const approvalId = String(act.data.approvalId);
      const sortieId = String(act.data.sortieId);
      const actionId = String(act.data.actionId);
      assert.ok(approvalId);
      // Nothing pushed while the card waits.
      const before = execFileSync('git', ['ls-remote', '--heads', fake.remote], { encoding: 'utf8' });
      assert.equal(before.trim().split('\n').length, 1);

      const waiting = await call('GET', `/api/sorties/${sortieId}/events`);
      const events = waiting.data as unknown as { kind: string; actionId: string | null; payload: unknown }[];
      assert.deepEqual(reorderOutcome(events, actionId, approvalId), { state: 'waiting' });

      const decided = await call('POST', `/api/approvals/${approvalId}`, { decision: 'approve' });
      assert.equal(decided.status, 200);
      assert.equal((decided.data.result as { prUrl: string }).prUrl, 'https://github.com/example/solution/pull/7');
      const branch = (decided.data.result as { branch: string }).branch;
      assert.equal(remoteHasBranch(fake.remote, branch), true);
      assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
      const worktrees = execFileSync('git', ['-C', fake.checkout, 'worktree', 'list'], { encoding: 'utf8' });
      assert.equal(worktrees.trim().split('\n').length, 1);

      const afterEvents = await call('GET', `/api/sorties/${sortieId}/events`);
      const outcome = reorderOutcome(
        afterEvents.data as unknown as { kind: string; actionId: string | null; payload: unknown }[],
        actionId,
        approvalId,
      );
      assert.deepEqual(outcome, { state: 'done', prUrl: 'https://github.com/example/solution/pull/7' });
      assert.equal(store.ledger.pendingApprovals().length, 0);
    } finally {
      await close();
    }
  });

  it('B-193: a reorder refused at push tells the owner it failed, why in plain words and what to do, on the card and the Order tab', async () => {
    const { fake, call, close } = await setup();
    try {
      const hook = join(fake.checkout, '.git', 'hooks', 'pre-push');
      writeFileSync(hook, '#!/bin/sh\necho "pre-push: line 3: exec: node: not found" >&2\nexit 127\n');
      chmodSync(hook, 0o755);
      const read = await call('GET', '/api/live-index/order');
      const view = read.data as unknown as SolutionOrderView;
      if (view.state !== 'ready') throw new Error('order not ready');
      const act = await call('POST', '/api/actions', {
        request: 'Reorder the solution order',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
        stage: 'production',
      });
      const approvalId = String(act.data.approvalId);
      const decided = await call('POST', `/api/approvals/${approvalId}`, { decision: 'approve' });
      // The card: the decision reply carries the plain-words failure in both languages.
      const failure = decided.data.failure as ActionFailure;
      assert.ok(failure, 'the decision reply explains the failure');
      // The Order tab: the polled outcome carries the same explanation.
      const events = await call('GET', `/api/sorties/${String(act.data.sortieId)}/events`);
      const outcome = reorderOutcome(
        events.data as unknown as { kind: string; actionId: string | null; payload: unknown }[],
        String(act.data.actionId),
        approvalId,
      );
      assert.equal(outcome.state, 'failed');
      if (outcome.state !== 'failed') return;
      assert.deepEqual(outcome.failure, failure);
      for (const lang of ['en', 'it'] as const) {
        const text = failure[lang].reason + ' ' + failure[lang].next;
        assert.doesNotMatch(text, /Command failed|pre-push|\b[A-Z]-\d+/);
        assert.ok(failure[lang].reason.length > 10 && failure[lang].next.length > 10);
      }
      assert.match(failure.en.reason, /Node/);
      assert.match(failure.it.reason, /Node/);
    } finally {
      await close();
    }
  });

  it('a rejected card never pushes, and a base that changed after approval fails stale without a push', async () => {
    const { fake, call, close } = await setup();
    try {
      const read = await call('GET', '/api/live-index/order');
      const view = read.data as unknown as SolutionOrderView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;

      const rejected = await call('POST', '/api/actions', {
        request: 'Reorder (rejected)',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
      });
      await call('POST', `/api/approvals/${String(rejected.data.approvalId)}`, { decision: 'reject' });
      const heads = execFileSync('git', ['ls-remote', '--heads', fake.remote], { encoding: 'utf8' });
      assert.equal(heads.trim().split('\n').length, 1);

      const stale = await call('POST', '/api/actions', {
        request: 'Reorder (stale at run)',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
      });
      // The order changes on origin after the card loaded it, before the owner approves (F-164-T15: judged
      // against origin, no longer against the checkout's working file).
      advanceRemoteOrder(fake);
      const decided = await call('POST', `/api/approvals/${String(stale.data.approvalId)}`, { decision: 'approve' });
      assert.equal(decided.data.decision, 'approve');
      assert.match(String(decided.data.error), /order changed since the card loaded/);
      const headsAfter = execFileSync('git', ['ls-remote', '--heads', fake.remote], { encoding: 'utf8' });
      assert.equal(headsAfter.trim().split('\n').length, 1);
      const events = await call('GET', `/api/sorties/${String(stale.data.sortieId)}/events`);
      const outcome = reorderOutcome(
        events.data as unknown as { kind: string; actionId: string | null; payload: unknown }[],
        String(stale.data.actionId),
        String(stale.data.approvalId),
      );
      assert.equal(outcome.state, 'failed');
      assert.equal(outcome.state === 'failed' && outcome.stale, true);
    } finally {
      await close();
    }
  });

  it('without the solution_order read grant the order is not set up and says how (F-164-T15)', async () => {
    const store = new Store(':memory:');
    Object.assign(store, {
      liveIndexOrder: () => ({ state: 'not-set-up', commands: ['nerv tools grant coordinator/solution_order'] }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const res = await fetch(origin + '/api/live-index/order', { headers: { authorization: 'Bearer ' + token } });
      assert.deepEqual(await res.json(), {
        state: 'not-set-up',
        commands: ['nerv tools grant coordinator/solution_order'],
      });
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

describe('B-197-T02 records ranked with "Add to the end" go to the coordinator job as added', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });
  const ADDED = [...REFS, 'alpha:F-009'];

  it('parses added refs placed in the order and refuses added refs that are malformed, repeated or not placed', () => {
    assert.deepEqual(parseReorderRequest({ refs: ADDED, base: BASE, added: ['alpha:F-009'] }), {
      refs: ADDED,
      base: BASE,
      deps: {},
      added: ['alpha:F-009'],
    });
    for (const added of ['alpha:F-009', ['nope'], ['alpha:F-009', 'alpha:F-009'], ['beta:F-077']])
      assert.throws(() => parseReorderRequest({ refs: ADDED, base: BASE, added }), Error);
  });

  it('reads a move of a new record (from: null) and refuses other non-integer froms', () => {
    const answer = {
      ok: true,
      content: 'c',
      title: 't',
      moves: [{ ref: 'alpha:F-009', from: null, to: 4 }],
      base: BASE,
    };
    assert.deepEqual(readOrderProposeAnswer(answer), answer);
    assert.throws(
      () => readOrderProposeAnswer({ ...answer, moves: [{ ref: 'alpha:F-009', from: 'new', to: 4 }] }),
      Error,
    );
  });

  it('passes --added to the job only when records are added', () => {
    const seen: string[][] = [];
    const run = (args: string[]) => {
      seen.push(args);
      return JSON.stringify({ ok: true, content: 'next', title: 'Reorder', moves: [], base: BASE });
    };
    proposeSolutionOrder({
      checkout: '/tmp/coordinator',
      refs: ADDED,
      base: BASE,
      deps: {},
      added: ['alpha:F-009'],
      run,
    });
    proposeSolutionOrder({ checkout: '/tmp/coordinator', refs: MOVED, base: BASE, deps: {}, run });
    assert.equal(seen[0]![seen[0]!.indexOf('--added') + 1], 'alpha:F-009');
    assert.equal(seen[1]!.includes('--added'), false);
  });

  it('the join: a new record proposed over HTTP and opened as a PR through the fake coordinator, after approval', async () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.checkout);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/solution/pull/8';
    Object.assign(store, {
      liveIndexOrder: () => fakeLiveIndexOrder(fake.checkout),
      proposeOrder: (input: unknown) => proposeFromOrigin({ checkout: fake.checkout, ...parseReorderRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      const view = (await call('GET', '/api/live-index/order')).data as unknown as SolutionOrderView;
      if (view.state !== 'ready') throw new Error('order not ready');
      const without = await call('POST', '/api/live-index/order/propose', { refs: ADDED, base: view.base, deps: {} });
      assert.match(String(without.data.message), /unknown item alpha:F-009/);
      const args = { refs: ADDED, base: view.base, deps: {}, added: ['alpha:F-009'] };
      const proposed = await call('POST', '/api/live-index/order/propose', args);
      assert.equal(proposed.data.ok, true);
      assert.match(String(proposed.data.title), /add alpha:F-009 at 4/);
      const act = await call('POST', '/api/actions', {
        request: String(proposed.data.title),
        tool: 'solution.reorder_pr',
        args,
        stage: 'production',
      });
      assert.equal(act.data.outcome, 'approval');
      const decided = await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' });
      const result = decided.data.result as { prUrl: string; branch: string; moves: unknown };
      assert.equal(result.prUrl, 'https://github.com/example/solution/pull/8');
      assert.deepEqual(result.moves, [{ ref: 'alpha:F-009', from: null, to: 4 }]);
      const pushed = execFileSync(
        'git',
        ['-C', fake.checkout, 'show', `origin/${result.branch}:docs/solution-order.json`],
        {
          encoding: 'utf8',
        },
      );
      assert.equal(JSON.parse(pushed).items[3].ref, 'alpha:F-009');
      assert.equal(readFileSync(fake.orderFile, 'utf8'), ORDER_TEXT);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

describe('F-185-T03 the join: HTTP -> Orange card -> runner job -> one PR per repository', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });
  const setUp = () => {
    const fake = makeFakeSolution({ beta: true });
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    const opened: { title: string; body: string }[] = [];
    store.codingPrOpener = ({ title, body }) => {
      opened.push({ title, body });
      return `https://github.com/example/pr/${opened.length}`;
    };
    const ask = (runners: unknown[]) =>
      store.runAction(store.ledger.openSortie('owner', 'runner', 'trusted'), {
        tool: 'solution.runner_pr',
        args: { runners },
        stage: 'production',
      }) as {
        outcome: string;
        approvalId?: string;
      };
    const show = (remote: string, branch: string, id: string) =>
      JSON.parse(
        execFileSync('git', ['-C', remote, 'show', `${branch}:docs/work/tasks/${id}.json`], { encoding: 'utf8' }),
      ) as Record<string, unknown>;
    return { fake, store, opened, ask, show };
  };

  it('waits for the card, then opens one PR per repository from temporary worktrees, never the working copy', async () => {
    const { fake, store, opened, show } = setUp();
    Object.assign(store, {
      act: (action: OwnerAction) => {
        const id = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(id, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (path: string, body: unknown) =>
      (await (
        await fetch(origin + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json()) as Record<string, unknown>;
    const branchOf = (dir: string) =>
      execFileSync('git', ['-C', dir, 'branch', '--show-current'], { encoding: 'utf8' });
    try {
      const act = await call('/api/actions', {
        request: 'docs(F-001-T01, F-002-T01): runner from the NERV Workshop',
        tool: 'solution.runner_pr',
        args: {
          runners: [
            { ref: 'alpha:F-001-T01', runner: 'codex', evidence: 'coding pack: coder:30b 0.90, 2026-12-10' },
            { ref: 'beta:F-002-T01', runner: 'claude' },
          ],
        },
        stage: 'production',
      });
      assert.deepEqual([act.outcome, act.pattern], ['approval', 'orange']);
      assert.equal(opened.length, 0, 'nothing is pushed before the owner approves');
      const result = (await call(`/api/approvals/${String(act.approvalId)}`, { decision: 'approve' })).result as {
        prUrls: string[];
        branch: string;
      };
      assert.deepEqual(result.prUrls, ['https://github.com/example/pr/1', 'https://github.com/example/pr/2']);
      assert.match(result.branch, /^runner\/\d+$/);
      assert.equal(show(fake.alpha.remote, result.branch, 'F-001-T01').runner, 'codex');
      assert.equal(show(fake.beta!.remote, result.branch, 'F-002-T01').runner, 'claude');
      assert.deepEqual(
        opened.map((o) => o.title),
        ['docs(F-001-T01): runner from the NERV Workshop', 'docs(F-002-T01): runner from the NERV Workshop'],
      );
      assert.match(opened[0]!.body, /alpha:F-001-T01: no runner -> codex \(coding pack: coder:30b 0\.90, 2026-12-10\)/);
      assert.match(opened[1]!.body, /beta:F-002-T01: agent -> claude/);
      // The primary checkouts keep their branch and files; the temporary worktrees are gone; the coordinator is untouched.
      for (const dir of [fake.alpha.dir, fake.beta!.dir]) {
        assert.equal(branchOf(dir).trim(), 'main');
        assert.equal(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }), '');
        assert.equal(
          execFileSync('git', ['-C', dir, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length,
          1,
        );
      }
      assert.doesNotMatch(readFileSync(join(fake.alpha.dir, 'docs/work/tasks/F-001-T01.json'), 'utf8'), /runner/);
      assert.equal(remoteHasBranch(fake.coordinator.remote, result.branch), false);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });

  it('refuses a closed step, an unchanged runner and an owner step before any PR', () => {
    const { store, opened, ask } = setUp();
    try {
      for (const [runners, why] of [
        [
          [
            { ref: 'alpha:F-001-T01', runner: 'codex' },
            { ref: 'beta:F-002-T02', runner: 'codex' },
          ],
          /closed steps keep/,
        ],
        [
          [
            { ref: 'alpha:F-001-T01', runner: 'codex' },
            { ref: 'beta:F-002-T03', runner: 'claude' },
          ],
          /by hand/,
        ],
        [[{ ref: 'alpha:F-001-T01', runner: null }], /already without a runner/],
        [[{ ref: 'beta:F-009-T01', runner: 'codex' }], /beta has no step F-009-T01 on main/],
      ] as const) {
        const out = store.decide(String(ask([...runners]).approvalId), 'approve') as { error?: string };
        assert.match(String(out.error), why);
      }
      assert.equal(opened.length, 0);
    } finally {
      store.close();
    }
  });

  it('a failure in the second repository names the PR already opened', () => {
    const { store, ask } = setUp();
    store.codingPrOpener = ({ title }) => {
      if (title.includes('F-002')) throw new Error('gh is down');
      return 'https://github.com/example/pr/1';
    };
    try {
      const act = ask([
        { ref: 'alpha:F-001-T01', runner: 'codex' },
        { ref: 'beta:F-002-T01', runner: 'codex' },
      ]);
      const out = store.decide(String(act.approvalId), 'approve') as { error?: string };
      assert.match(String(out.error), /gh is down \(beta\)\. Already opened: https:\/\/github\.com\/example\/pr\/1\./);
    } finally {
      store.close();
    }
  });
});
