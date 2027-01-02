// F-164-T26: drag to reorder the solution in the Workshop. Now pins and each area's positions
// (docs/solution-positions.json, coordinator:F-035-T06) and the area order (docs/solution-areas.json,
// coordinator:F-035-T08) are drafted in NERV's SQLite and committed as one reviewed PR through the coordinator's
// reorder job, behind the Orange card, as the order is. Unit tests for the shared drag rules and contract readers,
// and the join across the card's HTTP calls, the job and the gate, with the fake coordinator. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import {
  isStalePositionsMessage,
  laneOf,
  NOW_DIVIDER,
  orderAfterPositions,
  parsePositionsRequest,
  positionsAfterLane,
  positionsAfterPark,
  positionsAfterPrioritise,
  positionsAfterQueue,
  type Positions,
  type PositionsView,
} from '../src/workshop-positions.ts';
import { PositionsDraftStore } from '../src/order-draft.ts';
import { reorderOutcome } from '../src/solution-order.ts';
import { proposePositionsFromOrigin, showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { DatabaseSync } from 'node:sqlite';
import { AREAS_TEXT, makeFakeCoordinator, remoteHasBranch, writeSolutionHome } from './fixtures/solution-order.ts';

const BASE = 'a'.repeat(64);
const node = (id: string, area: string, state = 'available') => ({ id, repo: id.split(':')[0]!, area, state });

describe('F-164-T26 the drag rules: one lane, Now above the divider, the picked area below', () => {
  const positions: Positions = {
    now: ['alpha:F-001-T03'],
    areas: { 'alpha:core': ['alpha:F-001-T02', 'alpha:F-001-T03', 'alpha:F-001-T01'] },
  };
  const nodes = [
    node('alpha:F-001-T01', 'core'),
    node('alpha:F-001-T02', 'core'),
    node('alpha:F-001-T03', 'core'),
    node('alpha:F-002-T01', 'core'),
    node('alpha:F-003-T01', 'core', 'done'),
    node('alpha:F-004-T01', 'docs'),
  ];

  it('lists the Now pins, the divider, then the open unpinned steps of the area: positioned first, the rest by ID', () => {
    assert.deepEqual(laneOf(positions, nodes, 'alpha:core'), [
      'alpha:F-001-T03',
      NOW_DIVIDER,
      'alpha:F-001-T02',
      'alpha:F-001-T01',
      'alpha:F-002-T01',
    ]);
    assert.deepEqual(laneOf(positions, nodes, ''), ['alpha:F-001-T03', NOW_DIVIDER]);
  });

  it('a drag within the area sets its positions and keeps a pinned step at its old place', () => {
    const next = positionsAfterLane(positions, 'alpha:core', [
      'alpha:F-001-T03',
      NOW_DIVIDER,
      'alpha:F-002-T01',
      'alpha:F-001-T01',
      'alpha:F-001-T02',
    ]);
    assert.deepEqual(next, {
      now: ['alpha:F-001-T03'],
      areas: { 'alpha:core': ['alpha:F-002-T01', 'alpha:F-001-T03', 'alpha:F-001-T01', 'alpha:F-001-T02'] },
    });
  });

  it('a drag above the divider pins the step in Now and keeps its home position', () => {
    const next = positionsAfterLane(positions, 'alpha:core', [
      'alpha:F-001-T03',
      'alpha:F-001-T01',
      NOW_DIVIDER,
      'alpha:F-001-T02',
      'alpha:F-002-T01',
    ]);
    assert.deepEqual(next.now, ['alpha:F-001-T03', 'alpha:F-001-T01']);
    assert.deepEqual(next.areas['alpha:core'], [
      'alpha:F-001-T02',
      'alpha:F-001-T03',
      'alpha:F-001-T01',
      'alpha:F-002-T01',
    ]);
  });

  it('out of Now with no area picked returns the step to its old place', () => {
    const next = positionsAfterLane(positions, '', [NOW_DIVIDER, 'alpha:F-001-T03']);
    assert.deepEqual(next, { now: [], areas: positions.areas });
  });

  it('out of Now into the picked area places it where it was dropped', () => {
    const next = positionsAfterLane(positions, 'alpha:core', [
      NOW_DIVIDER,
      'alpha:F-001-T02',
      'alpha:F-001-T01',
      'alpha:F-001-T03',
      'alpha:F-002-T01',
    ]);
    assert.deepEqual(next, {
      now: [],
      areas: { 'alpha:core': ['alpha:F-001-T02', 'alpha:F-001-T01', 'alpha:F-001-T03', 'alpha:F-002-T01'] },
    });
  });
});

describe('F-164-T26 the request is checked before it is drafted or sent', () => {
  it('takes positions with their base, the area order with its base, or both', () => {
    const positions = { now: ['alpha:F-001'], areas: { 'alpha:core': ['alpha:F-001-T01'] } };
    assert.deepEqual(parsePositionsRequest({ positions, positionsBase: BASE }), { positions, positionsBase: BASE });
    assert.deepEqual(parsePositionsRequest({ areaOrder: ['alpha:core', 'beta:core'], areasBase: BASE }), {
      areaOrder: ['alpha:core', 'beta:core'],
      areasBase: BASE,
    });
  });

  it('refuses nothing to send, a part without its base, malformed refs, a pin twice and unknown keys', () => {
    const bad = [
      {},
      { positions: { now: [], areas: {} } },
      { areaOrder: ['alpha:core'] },
      { positions: { now: ['nope'], areas: {} }, positionsBase: BASE },
      { positions: { now: ['alpha:F-001', 'alpha:F-001'], areas: {} }, positionsBase: BASE },
      { positions: { now: [], areas: { 'Alpha Core': [] } }, positionsBase: BASE },
      { areaOrder: ['alpha:core', 'alpha:core'], areasBase: BASE },
      { areaOrder: ['alpha:core'], areasBase: 'short' },
      { areaOrder: ['alpha:core'], areasBase: BASE, extra: 1 },
    ];
    for (const input of bad) assert.throws(() => parsePositionsRequest(input), Error, JSON.stringify(input));
  });

  it('knows the two stale refusals of the coordinator contract', () => {
    assert.equal(
      isStalePositionsMessage('the positions changed since the card loaded it; reload them and try again'),
      true,
    );
    assert.equal(
      isStalePositionsMessage('the area order changed since the card loaded it; reload it and try again'),
      true,
    );
    assert.equal(isStalePositionsMessage('unknown area x:y in the proposed order'), false);
  });
});

describe('F-164-T26 the positions draft in SQLite', () => {
  it('saves, reads and drops one draft, and refuses an invalid one', () => {
    const db = new DatabaseSync(':memory:');
    const drafts = new PositionsDraftStore(db);
    assert.equal(drafts.get(), null);
    const saved = drafts.save(
      { areaOrder: ['beta:core', 'alpha:core'], areasBase: BASE },
      new Date('2026-12-04T10:00:00Z'),
    );
    assert.deepEqual(saved, {
      request: { areaOrder: ['beta:core', 'alpha:core'], areasBase: BASE },
      updated: '2026-12-04T10:00:00.000Z',
    });
    assert.deepEqual(drafts.get(), saved);
    assert.throws(() => drafts.save({ areaOrder: ['beta:core'] }));
    drafts.drop();
    assert.equal(drafts.get(), null);
    db.close();
  });
});

describe('F-164-T26 the join: card HTTP calls -> reorder job -> Orange gate -> one PR', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  async function setup() {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.checkout);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = ({ body }) => {
      assert.match(body, /\nNo repair: \S+ \S+/);
      return 'https://github.com/example/solution/pull/8';
    };
    Object.assign(store, {
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input: unknown) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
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

  it('reads the positions and area order, drafts a change, proposes it and refuses a stale base', async () => {
    const { call, close } = await setup();
    try {
      const read = await call('GET', '/api/live-index/positions');
      const view = read.data as unknown as PositionsView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;
      assert.deepEqual(view.positions, { now: [], areas: {}, queues: [], parked: [] });
      assert.deepEqual(view.areaOrder, ['alpha:core', 'beta:core', 'alpha:docs']);

      const request = {
        positions: { now: ['alpha:F-001-T01'], areas: { 'alpha:core': ['alpha:F-001-T02'] } },
        positionsBase: view.positionsBase,
        areaOrder: ['beta:core', 'alpha:core', 'alpha:docs'],
        areasBase: view.areasBase,
      };
      const drafted = await call('PUT', '/api/live-index/positions/draft', request);
      assert.deepEqual((drafted.data.draft as { request: unknown }).request, request);
      assert.deepEqual(
        ((await call('GET', '/api/live-index/positions/draft')).data.draft as { request: unknown }).request,
        request,
      );

      const ok = await call('POST', '/api/live-index/positions/propose', request);
      assert.deepEqual(ok.data, {
        ok: true,
        title: 'Reorder solution positions and Now pins; Reorder solution areas: beta:core 2→1, alpha:core 1→2',
      });
      const stale = await call('POST', '/api/live-index/positions/propose', { ...request, areasBase: 'b'.repeat(64) });
      assert.deepEqual([stale.data.ok, stale.data.stale], [false, true]);
      const unknown = await call('POST', '/api/live-index/positions/propose', {
        positions: { now: [], areas: { 'gamma:x': [] } },
        positionsBase: view.positionsBase,
      });
      assert.deepEqual(unknown.data, {
        ok: false,
        message: 'gamma:x is not in docs/solution-areas.json',
        stale: false,
      });
      assert.equal((await call('POST', '/api/live-index/positions/propose', { areaOrder: 'x' })).status, 400);

      await call('DELETE', '/api/live-index/positions/draft');
      assert.equal((await call('GET', '/api/live-index/positions/draft')).data.draft, null);
    } finally {
      await close();
    }
  });

  it('opens one PR with both files only after the owner approves the Orange card', async () => {
    const { fake, store, call, close } = await setup();
    try {
      const view = (await call('GET', '/api/live-index/positions')).data as unknown as PositionsView;
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') return;
      const act = await call('POST', '/api/actions', {
        request: 'Reorder solution positions and Now pins',
        tool: 'solution.positions_pr',
        args: {
          positions: { now: ['alpha:F-001-T01'], areas: {} },
          positionsBase: view.positionsBase,
          areaOrder: ['alpha:docs', 'alpha:core', 'beta:core'],
          areasBase: view.areasBase,
        },
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      assert.equal(
        execFileSync('git', ['ls-remote', '--heads', fake.remote], { encoding: 'utf8' }).trim().split('\n').length,
        1,
      );

      const decided = await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' });
      const result = decided.data.result as { prUrl: string; branch: string };
      assert.equal(result.prUrl, 'https://github.com/example/solution/pull/8');
      assert.equal(remoteHasBranch(fake.remote, result.branch), true);
      const files = execFileSync('git', ['-C', fake.remote, 'show', '--name-only', '--format=', result.branch], {
        encoding: 'utf8',
      });
      assert.deepEqual(files.trim().split('\n').sort(), ['docs/solution-areas.json', 'docs/solution-positions.json']);
      assert.equal(readFileSync(fake.areasFile, 'utf8'), AREAS_TEXT);
      const worktrees = execFileSync('git', ['-C', fake.checkout, 'worktree', 'list'], { encoding: 'utf8' });
      assert.equal(worktrees.trim().split('\n').length, 1);

      const events = (await call('GET', `/api/sorties/${String(act.data.sortieId)}/events`)).data as unknown as {
        kind: string;
        actionId: string | null;
        payload: unknown;
      }[];
      assert.deepEqual(reorderOutcome(events, String(act.data.actionId), String(act.data.approvalId)), {
        state: 'done',
        prUrl: 'https://github.com/example/solution/pull/8',
      });
      assert.equal(store.ledger.pendingApprovals().length, 0);
    } finally {
      await close();
    }
  });

  it('F-185-T02: a draft with queues and parked reaches the positions file of the one PR', async () => {
    const { fake, call, close } = await setup();
    try {
      const view = (await call('GET', '/api/live-index/positions')).data as unknown as PositionsView;
      if (view.state !== 'ready') return assert.fail(JSON.stringify(view));
      const positions = { now: [], areas: {}, queues: [['alpha:F-001-T01']], parked: ['alpha:F-001-T02'] };
      const request = { positions, positionsBase: view.positionsBase };
      const drafted = await call('PUT', '/api/live-index/positions/draft', request);
      assert.deepEqual((drafted.data.draft as { request: unknown }).request, request);
      const act = await call('POST', '/api/actions', {
        request: 'Reorder solution positions and Now pins',
        tool: 'solution.positions_pr',
        args: request,
        stage: 'production',
      });
      const decided = await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' });
      const { branch } = decided.data.result as { branch: string };
      const file = execFileSync('git', ['-C', fake.remote, 'show', `${branch}:docs/solution-positions.json`], {
        encoding: 'utf8',
      });
      assert.deepEqual(JSON.parse(file), positions);
    } finally {
      await close();
    }
  });

  it('refuses a commit that changes nothing, before any push', async () => {
    const { fake, call, close } = await setup();
    try {
      const view = (await call('GET', '/api/live-index/positions')).data as unknown as PositionsView;
      if (view.state !== 'ready') throw new Error('not ready');
      const same = await call('POST', '/api/live-index/positions/propose', {
        areaOrder: view.areaOrder,
        areasBase: view.areasBase,
        positions: view.positions,
        positionsBase: view.positionsBase,
      });
      assert.deepEqual(same.data, {
        ok: false,
        message: 'nothing to change: the positions and area order are as on main',
        stale: false,
      });
      assert.equal(
        execFileSync('git', ['ls-remote', '--heads', fake.remote], { encoding: 'utf8' }).trim().split('\n').length,
        1,
      );
    } finally {
      await close();
    }
  });
});

// F-185-T02: queue membership and Parked live in the Coordinator's docs/solution-positions.json beside now and areas
// (owner choice A, 2026-12-08; coordinator:F-040-T03): a ref is in one queue or parked, never both.
describe('F-185-T02 queues and parked in the positions file', () => {
  const base: Positions = {
    now: ['alpha:F-001-T01'],
    areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'] },
    queues: [['alpha:F-001-T02'], ['alpha:F-001-T03']],
    parked: [],
  };

  it('the request takes queues and parked, and refuses a ref in two queues or both queued and parked', () => {
    const positions = { now: [], areas: {}, queues: [['alpha:F-001-T01'], []], parked: ['alpha:F-002'] };
    assert.deepEqual(parsePositionsRequest({ positions, positionsBase: BASE }), { positions, positionsBase: BASE });
    const bad = [
      { now: [], areas: {}, queues: ['alpha:F-001'] },
      { now: [], areas: {}, queues: [['alpha:F-001'], ['alpha:F-001']] },
      { now: [], areas: {}, queues: [['alpha:F-001']], parked: ['alpha:F-001'] },
      { now: [], areas: {}, parked: ['nope'] },
    ];
    for (const p of bad)
      assert.throws(() => parsePositionsRequest({ positions: p, positionsBase: BASE }), Error, JSON.stringify(p));
  });

  it('Add to new queue and Move to queue N keep a step in one queue; an emptied queue goes', () => {
    assert.deepEqual(positionsAfterQueue(base, 'alpha:F-001-T01', 2).queues, [
      ['alpha:F-001-T02'],
      ['alpha:F-001-T03'],
      ['alpha:F-001-T01'],
    ]);
    assert.deepEqual(positionsAfterQueue(base, 'alpha:F-001-T02', 1).queues, [['alpha:F-001-T03', 'alpha:F-001-T02']]);
    const fromParked = positionsAfterQueue({ ...base, parked: ['alpha:F-009'] }, 'alpha:F-009', 0);
    assert.deepEqual(
      [fromParked.queues, fromParked.parked],
      [[['alpha:F-001-T02', 'alpha:F-009'], ['alpha:F-001-T03']], []],
    );
    assert.deepEqual(positionsAfterQueue({ now: [], areas: {} }, 'alpha:F-001', 0).queues, [['alpha:F-001']]);
  });

  it('Park takes the step out of every queue, Now and its area; Unpark returns it not ranked', () => {
    const parked = positionsAfterPark(base, 'alpha:F-001-T02', true);
    assert.deepEqual(parked, {
      now: ['alpha:F-001-T01'],
      areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T03'] },
      queues: [['alpha:F-001-T03']],
      parked: ['alpha:F-001-T02'],
    });
    assert.deepEqual(positionsAfterPark(base, 'alpha:F-001-T01', true).now, []);
    assert.deepEqual(positionsAfterPark(parked, 'alpha:F-001-T02', false), { ...parked, parked: [] });
  });

  it('a lane drag keeps the queues and parked; Prioritise passes over a parked step', () => {
    const withParked = { ...base, parked: ['alpha:F-001-T04'] };
    const after = positionsAfterLane(withParked, 'alpha:core', [NOW_DIVIDER, 'alpha:F-001-T02', 'alpha:F-001-T03']);
    assert.deepEqual([after.queues, after.parked], [withParked.queues, withParked.parked]);
    const nodes = [
      { ...node('alpha:F-001-T04', 'core'), dependsOn: [] },
      { ...node('alpha:F-001-T05', 'core'), dependsOn: ['alpha:F-001-T04'] },
    ];
    const r = positionsAfterPrioritise(withParked, nodes, ['alpha:F-001-T05', 'alpha:F-001-T04']);
    assert.deepEqual([r.positions.now, r.added], [['alpha:F-001-T05', 'alpha:F-001-T01'], []]);
  });
});

describe('F-170-T32 a draft area order moves its areas in the order the views and the forecast read', () => {
  const nodes = [
    node('alpha:F-001-T01', 'core'),
    node('alpha:F-001-T02', 'core'),
    node('alpha:F-002-T01', 'docs'),
    node('alpha:F-002-T02', 'docs'),
    node('alpha:F-003-T01', 'web'),
  ];
  const order = ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-002-T01', 'alpha:F-002-T02', 'alpha:F-003-T01'];

  it('the Now pins first, then area by area in the draft area order, each area in its own order', () => {
    const positions: Positions = { now: ['alpha:F-001-T02'], areas: { 'alpha:docs': ['alpha:F-002-T02'] } };
    assert.deepEqual(orderAfterPositions(order, nodes, positions, ['alpha:docs', 'alpha:core', 'alpha:web']), [
      'alpha:F-001-T02',
      'alpha:F-002-T02',
      'alpha:F-002-T01',
      'alpha:F-001-T01',
      'alpha:F-003-T01',
    ]);
  });

  it('an area missing from the area order keeps its place after the ordered ones; no area order changes nothing', () => {
    const positions: Positions = { now: [], areas: {} };
    assert.deepEqual(orderAfterPositions(order, nodes, positions, ['alpha:web', 'alpha:core']), [
      'alpha:F-003-T01',
      'alpha:F-001-T01',
      'alpha:F-001-T02',
      'alpha:F-002-T01',
      'alpha:F-002-T02',
    ]);
    assert.deepEqual(orderAfterPositions(order, nodes, positions), order);
  });
});
