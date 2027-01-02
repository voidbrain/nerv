import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import type { StoreApi } from '../src/runtime-api.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { MAX_WAITS, PR_WAIT_PATH, waitForPrEvent } from '../src/pr-wait.ts';
import { MERGE_CHECK_PATH } from '../src/review-gate.ts';
import type { PrSnapshot } from '../src/pr-threads.ts';

// F-173-T07: tools/merge-when-green.mjs (Harness `landing.waitService`) POSTs { repo, prs, timeoutSeconds } to a local
// endpoint and reads again once it answers. NERV answers when one of those PRs gets an event on its thread, or at the
// timeout; the lander holds no token, so the route takes none but only from the machine itself.

const TOKEN = 's'.repeat(32);
const open: PrSnapshot = { state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [] };

async function setup(silentMs?: number) {
  const store = new Store(':memory:');
  // The service's Runtime sends prWatch to the nervous process, which leases on the store's threads (rpc 'prs.watch').
  const server = makeServer(
    Object.assign(store, {
      prWatch: (repo: string, prs: number[], ttlMs: number) => store.prThreads.leasePrs({ repo, prs, ttlMs }),
    }),
    TOKEN,
  );
  if (silentMs) server.timeout = silentMs;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const ask = (body: unknown, headers: Record<string, string> = {}, path = PR_WAIT_PATH) =>
    fetch(origin + path, {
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

test('B-653: a wait outlives the time after which the server closes a silent connection', async () => {
  const t = await setup(300);
  try {
    const res = await t.ask({ repo: 'example/sample', prs: [7], timeoutSeconds: 1 });
    assert.deepEqual(await res.json(), { woken: false });
  } finally {
    await t.close();
  }
});

test('B-653: so does the question what may merge, while NERV reads GitHub for it', async () => {
  const t = await setup(300);
  try {
    Object.assign(t.store, {
      mayMerge: async (_repo: string, prs: { pr: number; head: string }[]) => {
        // As slow as a wait of one second, which is longer than the server's 300 ms.
        await t.ask({ repo: 'example/sample', prs: [7], timeoutSeconds: 1 });
        return prs.map((p) => ({ ...p, why: null }));
      },
    });
    const head = 'a'.repeat(40);
    const res = await t.ask({ repo: 'voidbrain/sample', prs: [{ pr: 7, head }] }, {}, MERGE_CHECK_PATH);
    assert.deepEqual(await res.json(), { prs: [{ pr: 7, head, ok: true, why: null }] });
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
    // A page on any origin can send text/plain without a preflight, and this server grants no preflight.
    const page = await t.ask({ repo: 'example/sample', prs: [7], timeoutSeconds: 1 }, { 'content-type': 'text/plain' });
    assert.equal(page.status, 415);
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

test('F-173-T07: only a repository NERV works in may be watched; for another the lander polls', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pr-wait-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ codingRepos: [{ id: 'alpha', localPath: '/invented/alpha', defaultBranch: 'main' }] }),
  );
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  const asked: unknown[] = [];
  runtime.nervous.call = async (_method: string, p?: unknown) => (asked.push(p), '0');
  try {
    for (const repo of ['someone/alpha', 'voidbrain/other'])
      await assert.rejects(runtime.prWatch(repo, [7], 1000), /not one of codingRepos/);
    assert.deepEqual(asked, []);
    assert.equal(await runtime.prWatch('voidbrain/alpha', [7], 1000), '0');
  } finally {
    await runtime.close?.();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-173-T07: a few waits at once; one more is refused, and a lander that left frees its place', async () => {
  let asked = 0;
  const store = { prWatch: () => String((asked++, 0)) } as unknown as StoreApi;
  const ask = (gone: () => boolean, timeoutSeconds = 600) =>
    waitForPrEvent(store, { repo: 'example/sample', prs: [7], timeoutSeconds }, gone);
  let left = false;
  const waits = Array.from({ length: MAX_WAITS }, () => ask(() => left));
  assert.equal((await ask(() => false, 1)).status, 429);
  left = true;
  await Promise.all(waits);
  const before = asked;
  // Longer than the wait's own pause between two looks (CHECK_MS, 2 s).
  await new Promise((done) => setTimeout(done, 2_500));
  assert.equal(asked, before, 'nothing of the waits that left goes on');
  assert.equal((await ask(() => false, 1)).status, 200);
});
