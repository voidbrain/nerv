// F-191-T05: a PR's state for the PR buttons, from `gh pr view --json` (docs/design/F-191-T02.md, build part 1): the
// pure parser as a table, the reader's repository checks and its 30 s cache, and GET /api/github/pr across the server.
// Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrState, PrStateReader, PR_VIEW_FIELDS } from '../src/pr-state.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

const HEAD = 'a'.repeat(40);
const ok = (name: string) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS' });
const view = (over: Record<string, unknown> = {}) => ({
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: HEAD,
  statusCheckRollup: [ok('check'), ok('browser')],
  ...over,
});

describe('parsePrState (F-191-T05)', () => {
  const table: [string, Record<string, unknown>, string, string][] = [
    ['green', {}, 'green', 'passed'],
    [
      'pending',
      { statusCheckRollup: [ok('check'), { __typename: 'CheckRun', name: 'browser', status: 'IN_PROGRESS' }] },
      'pending',
      'pending',
    ],
    [
      'a pending status context',
      { statusCheckRollup: [{ __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' }] },
      'pending',
      'pending',
    ],
    ['no checks yet', { statusCheckRollup: [] }, 'pending', 'none'],
    [
      'failed',
      {
        mergeStateStatus: 'UNSTABLE',
        statusCheckRollup: [ok('check'), { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }],
      },
      'failed',
      'failed',
    ],
    [
      'an errored status context',
      { statusCheckRollup: [{ __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR' }] },
      'failed',
      'failed',
    ],
    ['conflict', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, 'conflict', 'passed'],
    ['behind', { mergeStateStatus: 'BEHIND' }, 'behind', 'passed'],
    ['draft', { isDraft: true, mergeStateStatus: 'DRAFT' }, 'draft', 'passed'],
    ['fork', { isCrossRepository: true }, 'fork', 'passed'],
    ['merged', { state: 'MERGED' }, 'merged', 'passed'],
    ['closed', { state: 'CLOSED', mergeable: 'UNKNOWN' }, 'closed', 'passed'],
  ];
  for (const [name, over, status, checks] of table)
    it(`reads ${name} as ${status}`, () => {
      const pr = parsePrState('alpha', 12, view(over));
      assert.equal(pr.status, status);
      assert.equal(pr.checks, checks);
      assert.equal(pr.head, HEAD);
      assert.equal(pr.repo, 'alpha');
      assert.equal(pr.pr, 12);
    });

  it('names the failed checks and keeps the raw fields the buttons need', () => {
    const pr = parsePrState(
      'alpha',
      12,
      view({
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        statusCheckRollup: [
          { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
          { name: 'browser', status: 'COMPLETED', conclusion: 'TIMED_OUT' },
          { name: 'skipped', status: 'COMPLETED', conclusion: 'SKIPPED' },
        ],
      }),
    );
    assert.deepEqual(pr.failed, ['lint', 'browser']);
    assert.equal(pr.state, 'open');
    assert.equal(pr.mergeable, 'conflicting');
    assert.equal(pr.mergeState, 'dirty');
    assert.equal(pr.draft, false);
    assert.equal(pr.fork, false);
    // A conflict beats a failed check: Send to an agent comes before Rerun.
    assert.equal(pr.status, 'conflict');
  });

  it('refuses an answer that is not a PR view', () => {
    for (const bad of [null, [], 'x', view({ headRefOid: 'nothex' }), view({ state: 'WEIRD' })])
      assert.throws(() => parsePrState('alpha', 1, bad), /not a pull request/);
  });
});

describe('PrStateReader (F-191-T05)', () => {
  const setup = (answer: () => string = () => JSON.stringify(view())) => {
    const calls: string[][] = [];
    let now = 1_000_000;
    const reader = new PrStateReader(
      (args) => {
        calls.push(args);
        return answer();
      },
      () => now,
    );
    const where = { allowlist: () => ['alpha', 'beta'], solution: async () => ['alpha', 'gamma'] };
    return { reader, calls, where, tick: (ms: number) => (now += ms) };
  };

  it('reads gh pr view on the repository and caches the answer for 30 s', async () => {
    const { reader, calls, where, tick } = setup();
    const first = await reader.read('alpha', 12, where);
    assert.equal(first.state, 'ready');
    assert.deepEqual(calls, [['pr', 'view', '12', '--repo', 'voidbrain/alpha', '--json', PR_VIEW_FIELDS]]);
    assert.equal(
      PR_VIEW_FIELDS,
      'state,isDraft,isCrossRepository,mergeable,mergeStateStatus,headRefOid,statusCheckRollup,baseRefName,headRefName,headRepositoryOwner,reviewDecision',
    );
    tick(29_000);
    await reader.read('alpha', 12, where);
    assert.equal(calls.length, 1);
    tick(2_000);
    await reader.read('alpha', 12, where);
    assert.equal(calls.length, 2);
  });

  it('refuses a repository outside the coding allowlist or outside the solution, before gh runs', async () => {
    const { reader, calls, where } = setup();
    await assert.rejects(reader.read('gamma', 1, where), /coding allowlist/);
    await assert.rejects(reader.read('beta', 1, where), /not a repository of the solution/);
    assert.equal(calls.length, 0);
  });

  it('says why when the solution cannot be read or gh fails, and caches no failure', async () => {
    const { reader, calls, where } = setup(() => {
      throw Object.assign(new Error('boom'), { stderr: 'HTTP 502: Bad Gateway\nmore' });
    });
    const down = await reader.read('alpha', 1, {
      ...where,
      solution: async () => {
        throw new Error('the index is offline');
      },
    });
    assert.deepEqual(down, {
      state: 'failed',
      reason: "The solution's repositories cannot be read: the index is offline",
    });
    const failed = await reader.read('alpha', 1, where);
    assert.deepEqual(failed, { state: 'failed', reason: 'gh failed: HTTP 502: Bad Gateway' });
    await reader.read('alpha', 1, where);
    assert.equal(calls.length, 2);
  });

  it('says when gh is not installed', async () => {
    const { reader, where } = setup(() => {
      throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    });
    assert.deepEqual(await reader.read('alpha', 1, where), {
      state: 'failed',
      reason: 'the GitHub CLI (gh) is not installed',
    });
  });
});

describe('GET /api/github/pr (F-191-T05)', () => {
  it('answers the PR state through the reader, and refuses a bad query or repository', async () => {
    const calls: string[][] = [];
    const reader = new PrStateReader((args) => {
      calls.push(args);
      return JSON.stringify(view({ mergeStateStatus: 'BEHIND' }));
    });
    const where = { allowlist: () => ['alpha'], solution: async () => ['alpha'] };
    const store = Object.assign(new Store(':memory:'), {
      githubPr: (repo: string, pr: number) => reader.read(repo, pr, where),
    });
    const token = 'p'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string, auth = true) => {
      const res = await fetch(`${origin}/api/github/pr${query}`, {
        headers: auth ? { authorization: 'Bearer ' + token } : {},
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      const r = await get('?repo=alpha&pr=7');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      assert.equal((r.data.pr as { status: string }).status, 'behind');
      assert.equal((r.data.pr as { head: string }).head, HEAD);
      assert.equal((await get('?repo=alpha&pr=7', false)).status, 401);
      for (const q of [
        '?repo=alpha',
        '?repo=alpha&pr=0',
        '?repo=alpha&pr=1.5',
        '?repo=Alpha&pr=1',
        '?repo=alpha&pr=1&x=1',
      ])
        assert.equal((await get(q)).status, 400, q);
      const refused = await get('?repo=beta&pr=7');
      assert.equal(refused.status, 400);
      assert.match(String(refused.data.error), /coding allowlist/);
      assert.equal(calls.length, 1);
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      store.close();
    }
  });
});
