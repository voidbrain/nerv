import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newestGreenRevision } from '../src/update-green.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const run = (head_sha: string, more: Record<string, unknown> = {}) => ({
  head_sha,
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  head_repository: { full_name: 'voidbrain/nerv' },
  ...more,
});
/** GitHub's two answers: the CI runs of main and the comparison with the installed revision. */
const github = (runs: unknown, compared: unknown = { status: 'ahead' }, status = 200) => {
  const urls: string[] = [];
  return {
    urls,
    fetch: (async (url: string | URL | Request) => {
      urls.push(String(url));
      const body = String(url).includes('/compare/') ? compared : { workflow_runs: runs };
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch,
  };
};

test('B-526: the newest main revision with a green CI run, newer than the installed one', async () => {
  const g = github([run(C), run(B)]);
  assert.deepEqual(await newestGreenRevision(A, g.fetch), { revision: C });
  assert.match(g.urls[0]!, /repos\/voidbrain\/nerv\/actions\/workflows\/ci\.yml\/runs\?.*branch=main/);
  assert.ok(g.urls[1]!.includes(`/compare/${A}...${C}`));
});

test('B-526: a pending or failed run, a pull request, a schedule, another branch or a fork is never green', async () => {
  const bad = [
    run(C, { status: 'in_progress', conclusion: null }),
    run(C, { conclusion: 'failure' }),
    run(C, { conclusion: 'cancelled' }),
    run(C, { event: 'pull_request' }),
    run(C, { event: 'schedule' }),
    run(C, { head_branch: 'other' }),
    run(C, { head_repository: { full_name: 'someone/nerv' } }),
    run('main'),
  ];
  assert.deepEqual(await newestGreenRevision(A, github([...bad, run(B)]).fetch), { revision: B });
  for (const only of [bad, []]) {
    const r = await newestGreenRevision(A, github(only).fetch);
    assert.match('reason' in r ? r.reason : '', /not green/);
  }
});

test('B-526: never an older, equal or diverged revision', async () => {
  for (const status of ['behind', 'identical', 'diverged', undefined]) {
    const r = await newestGreenRevision(A, github([run(C)], { status }).fetch);
    assert.match('reason' in r ? r.reason : '', /not green/, String(status));
  }
});

test('B-526: a CI that cannot be read is a reason, never green', async () => {
  const limited = await newestGreenRevision(A, github([run(C)], undefined, 403).fetch);
  assert.match('reason' in limited ? limited.reason : '', /could not be read \(HTTP 403\)/);
  const offline = await newestGreenRevision(A, (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch);
  assert.match('reason' in offline ? offline.reason : '', /could not be read \(fetch failed\)/);
  const odd = await newestGreenRevision(A, github('nothing').fetch);
  assert.ok('reason' in odd);
});
