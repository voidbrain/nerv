import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { PR_WAIT_PATH } from '../src/pr-wait.ts';
import type { PrSnapshot } from '../src/pr-threads.ts';

// F-173-T07: tools/merge-when-green.mjs (Harness `landing.waitService`) POSTs { repo, prs, timeoutSeconds } to a local
// endpoint and reads again once it answers. NERV answers when one of those PRs gets an event on its thread, or at the
// timeout; the lander holds no token, so the route takes none but only from the machine itself.

const TOKEN = 's'.repeat(32);
const open: PrSnapshot = { state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [] };

async function setup() {
  const store = new Store(':memory:');
  // The service's Runtime sends prWatch to the nervous process, which leases on the store's threads (rpc 'prs.watch').
  const server = makeServer(
    Object.assign(store, {
      prWatch: (repo: string, prs: number[], ttlMs: number) => store.prThreads.leasePrs({ repo, prs, ttlMs }),
    }),
    TOKEN,
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const ask = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + PR_WAIT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  return {
    store,
    ask,
    async close() {
      await new Promise<void>((done) => server.close(() => done()));
      store.close();
    },
  };
}

test('F-173-T07: the wait answers as soon as one of its PRs gets an event, with no token', async () => {
  const t = await setup();
  try {
    const started = Date.now();
    const answer = t.ask({ repo: 'example/sample', prs: [7, 8], timeoutSeconds: 20 });
    setTimeout(() => t.store.prThreads.record('example/sample#8', open), 300);
    const res = await answer;
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { woken: true });
    assert.ok(Date.now() - started < 10_000, 'woken by the event, not by the timeout');
  } finally {
    await t.close();
  }
});

test('F-173-T07: with no event the wait answers at its timeout', async () => {
  const t = await setup();
  try {
    t.store.prThreads.watch('https://github.com/example/sample/pull/7');
    const res = await t.ask({ repo: 'example/sample', prs: [7], timeoutSeconds: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { woken: false });
  } finally {
    await t.close();
  }
});

test('F-173-T07: a wait keeps the PR poller on its short interval, and opens the thread of a PR NERV did not open', async () => {
  const t = await setup();
  try {
    assert.equal(t.store.prThreads.waiting(), false);
    await t.ask({ repo: 'example/sample', prs: [9], timeoutSeconds: 1 });
    assert.deepEqual(t.store.prThreads.open(), ['example/sample#9']);
    assert.equal(t.store.prThreads.waiting(), true);
  } finally {
    await t.close();
  }
});

test('F-173-T07: invalid asks and forwarded requests are refused', async () => {
  const t = await setup();
  try {
    for (const bad of [
      { repo: null, prs: [7], timeoutSeconds: 5 },
      { repo: 'not a repo', prs: [7], timeoutSeconds: 5 },
      { repo: 'example/sample', prs: [], timeoutSeconds: 5 },
      { repo: 'example/sample', prs: ['x'], timeoutSeconds: 5 },
      { repo: 'example/sample', prs: [7], timeoutSeconds: 0 },
      { repo: 'example/sample', prs: [7], timeoutSeconds: 5, extra: 1 },
    ])
      assert.equal((await t.ask(bad)).status, 400, JSON.stringify(bad));
    // Behind `tailscale serve` every client is 127.0.0.1: a forwarded request is not the machine itself.
    const forwarded = await t.ask(
      { repo: 'example/sample', prs: [7], timeoutSeconds: 1 },
      { 'x-forwarded-for': '100.64.0.2' },
    );
    assert.equal(forwarded.status, 403);
    assert.deepEqual(t.store.prThreads.open(), []);
  } finally {
    await t.close();
  }
});

test('F-173-T07: NERV turns the lander onto its own endpoint', () => {
  const harness = JSON.parse(readFileSync(new URL('../.harness.json', import.meta.url), 'utf8')) as {
    landing?: { waitService?: string };
  };
  const url = new URL(harness.landing?.waitService ?? 'http://invalid');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, PR_WAIT_PATH);
});
