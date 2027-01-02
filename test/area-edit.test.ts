// F-164-T27: rename, add and remove areas and move a step to another area from the Workshop, through the coordinator's
// area-edit job (coordinator:F-035-T07) behind the Orange card: one PR per repository the edit touches. Unit tests for
// the request check, and the join across the HTTP calls, the job, the gate and the PRs, with a fake solution of two
// repositories. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { parseAreaEditRequest } from '../src/area-edit.ts';
import { proposeAreaEditFromOrigin } from '../src/solution-order-job.ts';
import { reorderOutcome } from '../src/solution-order.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { makeFakeSolution, remoteHasBranch, writeSolutionHome } from './fixtures/solution-order.ts';

describe('F-164-T27 an area edit is checked before it is proposed or sent', () => {
  it('takes rename, add, remove and move-step with their fields', () => {
    const ok = [
      { repo: 'alpha', op: { kind: 'rename', area: 'core', title: 'Core work' } },
      { repo: 'alpha', op: { kind: 'rename', area: 'core', to: 'engine' } },
      { repo: 'alpha', op: { kind: 'add', area: 'ops', title: 'Ops', solutionAfter: 'alpha:core' } },
      { repo: 'alpha', op: { kind: 'remove', area: 'docs', moveTo: 'core' } },
      { repo: 'alpha', op: { kind: 'move-step', step: 'F-001-T01', from: 'core', to: 'docs' } },
    ];
    for (const input of ok) assert.deepEqual(parseAreaEditRequest(input), input);
  });

  it('refuses an unknown edit, a malformed id, step or title, a missing field and unknown keys', () => {
    const bad = [
      { repo: 'alpha', op: { kind: 'merge', area: 'core' } },
      { repo: 'Alpha', op: { kind: 'remove', area: 'core' } },
      { repo: 'alpha', op: { kind: 'remove', area: 'Core Work' } },
      { repo: 'alpha', op: { kind: 'rename', area: 'core' } },
      { repo: 'alpha', op: { kind: 'add', area: 'ops' } },
      { repo: 'alpha', op: { kind: 'add', area: 'ops', title: ' ' } },
      { repo: 'alpha', op: { kind: 'move-step', step: 'nope', from: 'core', to: 'docs' } },
      { repo: 'alpha', op: { kind: 'move-step', step: 'F-001-T01', from: 'core' } },
      { repo: 'alpha', op: { kind: 'remove', area: 'core', extra: 1 } },
      { repo: 'alpha', op: { kind: 'remove', area: 'core' }, extra: 1 },
    ];
    for (const input of bad) assert.throws(() => parseAreaEditRequest(input), Error, JSON.stringify(input));
  });
});

describe('F-164-T27 the join: HTTP -> area-edit job -> Orange gate -> one PR per repository', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  async function setup() {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    // The repository a PR opens in, from the worktree's origin (the temporary path does not name it).
    store.codingPrOpener = ({ worktreePath, body }) => {
      assert.match(body, /\nNo repair: \S+ \S+/);
      const origin = execFileSync('git', ['-C', worktreePath, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
      return `https://github.com/example/${origin.trim().endsWith('alpha.git') ? 'alpha' : 'solution'}/pull/3`;
    };
    Object.assign(store, {
      proposeAreaEdit: (input: unknown) =>
        proposeAreaEditFromOrigin({ checkout: fake.coordinator.dir, ...parseAreaEditRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'e'.repeat(32);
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
    const approve = async (act: { data: Record<string, unknown> }) =>
      (await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' })).data.result as {
        prUrl: string;
        prUrls: string[];
        branch: string;
      };
    return { fake, store, call, close, approve };
  }

  it('proposes an edit, names the repositories it touches, and passes the job refusal on', async () => {
    const { call, close } = await setup();
    try {
      const retitle = await call('POST', '/api/live-index/areas/propose', {
        repo: 'alpha',
        op: { kind: 'rename', area: 'core', title: 'Core work' },
      });
      assert.deepEqual(retitle.data, { ok: true, title: 'Retitle area alpha:core', repos: ['alpha'] });
      const rename = await call('POST', '/api/live-index/areas/propose', {
        repo: 'alpha',
        op: { kind: 'rename', area: 'core', to: 'engine' },
      });
      assert.deepEqual(rename.data, {
        ok: true,
        title: 'Rename area alpha:core → alpha:engine',
        repos: ['alpha', 'solution'],
      });
      const stranded = await call('POST', '/api/live-index/areas/propose', {
        repo: 'alpha',
        op: { kind: 'remove', area: 'core' },
      });
      assert.deepEqual(stranded.data, {
        ok: false,
        message: 'core still holds open steps: F-001-T01; move them to another area',
      });
      assert.equal(
        (await call('POST', '/api/live-index/areas/propose', { repo: 'alpha', op: { kind: 'x' } })).status,
        400,
      );
    } finally {
      await close();
    }
  });

  it('opens one PR in each repository only after the owner approves the Orange card', async () => {
    const { fake, store, call, close, approve } = await setup();
    try {
      const act = await call('POST', '/api/actions', {
        request: 'Rename area alpha:core → alpha:engine',
        tool: 'solution.area_edit_pr',
        args: { repo: 'alpha', op: { kind: 'rename', area: 'core', to: 'engine' } },
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      const heads = (remote: string) =>
        execFileSync('git', ['ls-remote', '--heads', remote], { encoding: 'utf8' }).trim().split('\n').length;
      assert.deepEqual([heads(fake.alpha.remote), heads(fake.coordinator.remote)], [1, 1]);

      const result = await approve(act);
      assert.deepEqual(result.prUrls, [
        'https://github.com/example/alpha/pull/3',
        'https://github.com/example/solution/pull/3',
      ]);
      assert.equal(result.prUrl, 'https://github.com/example/alpha/pull/3');
      assert.equal(remoteHasBranch(fake.alpha.remote, result.branch), true);
      assert.equal(remoteHasBranch(fake.coordinator.remote, result.branch), true);
      const shown = execFileSync('git', ['-C', fake.alpha.remote, 'show', `${result.branch}:docs/areas.json`], {
        encoding: 'utf8',
      });
      assert.match(shown, /"id": "engine"/);
      // The working copies are never touched; the temporary worktrees are gone.
      assert.match(readFileSync(join(fake.alpha.dir, 'docs/areas.json'), 'utf8'), /"id": "core"/);
      for (const dir of [fake.alpha.dir, fake.coordinator.dir])
        assert.equal(
          execFileSync('git', ['-C', dir, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length,
          1,
        );

      const events = (await call('GET', `/api/sorties/${String(act.data.sortieId)}/events`)).data as unknown as {
        kind: string;
        actionId: string | null;
        payload: unknown;
      }[];
      assert.deepEqual(reorderOutcome(events, String(act.data.actionId), String(act.data.approvalId)), {
        state: 'done',
        prUrl: 'https://github.com/example/alpha/pull/3',
      });
      assert.equal(store.ledger.pendingApprovals().length, 0);
    } finally {
      await close();
    }
  });

  it('moves a step to another area with one PR in its own repository', async () => {
    const { fake, call, close, approve } = await setup();
    try {
      const act = await call('POST', '/api/actions', {
        request: 'Move alpha:F-001-T01 from area core to docs',
        tool: 'solution.area_edit_pr',
        args: { repo: 'alpha', op: { kind: 'move-step', step: 'F-001-T01', from: 'core', to: 'docs' } },
        stage: 'production',
      });
      const result = await approve(act);
      assert.deepEqual(result.prUrls, ['https://github.com/example/alpha/pull/3']);
      const step = execFileSync(
        'git',
        ['-C', fake.alpha.remote, 'show', `${result.branch}:docs/work/tasks/F-001-T01.json`],
        { encoding: 'utf8' },
      );
      assert.deepEqual(JSON.parse(step).areas, ['docs']);
      assert.equal(remoteHasBranch(fake.coordinator.remote, result.branch), false);
    } finally {
      await close();
    }
  });
});
