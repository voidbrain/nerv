// B-436-T02: the nervous process runs `gh` and `git` without blocking its event loop. A PR poll and a queue start's
// `git fetch` that wait on the network (here a local server that accepts and never answers) must leave every other RPC
// answering at once; a blocked loop held them past the 5 s RPC timer and filled the process queue. Invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { batchBrief } from '../src/batch-brief.ts';
import { databasePath } from '../src/config.ts';
import { PrPoller, PrThreads } from '../src/pr-threads.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const tempDir = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  roots.push(d);
  return d;
};

/** A server that accepts and never answers; each connection is closed after `holdMs`. */
async function stallingServer(holdMs: number): Promise<{ server: Server; port: number; connected: Promise<void> }> {
  const sockets: Socket[] = [];
  let seen: () => void = () => {};
  const connected = new Promise<void>((done) => (seen = done));
  const server = createServer((socket) => {
    sockets.push(socket);
    seen();
    setTimeout(() => socket.destroy(), holdMs).unref();
  });
  server.on('close', () => sockets.forEach((s) => s.destroy()));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { server, port: address.port, connected };
}

const within = (what: string, p: Promise<unknown>, ms: number) =>
  Promise.race([
    p,
    new Promise((_, fail) => setTimeout(() => fail(new Error(`${what} did not happen within ${ms} ms`)), ms).unref()),
  ]);

function gitRepo(path: string) {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  writeFileSync(join(path, 'a.txt'), '1\n');
  execFileSync('git', ['-C', path, 'add', '.']);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
}

const hasGh = (() => {
  try {
    execFileSync('gh', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('B-436-T02 gh and git never block the nervous event loop', { skip: process.platform === 'win32' }, () => {
  it('the PR poller’s gh call leaves the event loop free', { skip: !hasGh && 'gh is not installed' }, async () => {
    const { server, port, connected } = await stallingServer(3000);
    // gh runs as in the service, from a checkout of its own, its API calls through the stalling server as a proxy.
    const checkout = join(tempDir('nerv-b436-gh-'), 'checkout');
    gitRepo(checkout);
    const saved = { cwd: process.cwd(), env: { ...process.env } };
    const proxy = `http://127.0.0.1:${port}`;
    Object.assign(process.env, {
      HTTPS_PROXY: proxy,
      https_proxy: proxy,
      NO_PROXY: '',
      no_proxy: '',
      GH_TOKEN: 'invented-token',
      GH_CONFIG_DIR: join(checkout, '..', 'gh-config'),
    });
    delete process.env.GH_HOST;
    process.chdir(checkout);
    const store = new Store(join(checkout, '..', 'nerv.db'));
    try {
      const threads = new PrThreads(store.db);
      threads.watch('https://github.com/example/sample/pull/7');
      const poller = new PrPoller(threads);
      const t0 = Date.now();
      const tick = poller.tick();
      await new Promise((r) => setTimeout(r, 50));
      const waited = Date.now() - t0;
      await within('the gh call reaching the stalling server', connected, 5000);
      assert.ok(waited < 1000, `a timer waited ${waited} ms while gh ran`);
      await tick;
    } finally {
      process.chdir(saved.cwd);
      process.env = saved.env;
      store.close();
      server.close();
    }
  });

  it('the PR poller skips a tick while the previous one runs', async () => {
    const store = new Store(join(tempDir('nerv-b436-overlap-'), 'nerv.db'));
    try {
      const threads = new PrThreads(store.db);
      // B-653: only a PR somebody waits for is read again before ten minutes are over.
      threads.leasePrs({ repo: 'example/sample', prs: [8], ttlMs: 60_000 });
      let calls = 0;
      let release: () => void = () => {};
      const gate = new Promise<void>((done) => (release = done));
      const poller = new PrPoller(threads, async () => {
        calls++;
        await gate;
        return JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [] });
      });
      const first = poller.tick();
      await poller.tick();
      assert.equal(calls, 1, 'the second tick did not poll while the first ran');
      release();
      await first;
      await poller.tick();
      assert.equal(calls, 2, 'a tick after the first ended polls again');
    } finally {
      store.close();
    }
  });

  it('a stop while a tick runs sets no new timer: no poll after the store closes', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const store = new Store(join(tempDir('nerv-b436-stop-'), 'nerv.db'));
    try {
      const threads = new PrThreads(store.db);
      threads.watch('https://github.com/example/sample/pull/9');
      let calls = 0;
      let release: () => void = () => {};
      const gate = new Promise<void>((done) => (release = done));
      const poller = new PrPoller(threads, async () => {
        calls++;
        await gate;
        return JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [] });
      });
      poller.start();
      t.mock.timers.tick(600_000);
      assert.equal(calls, 1, 'the first tick polls');
      poller.stop();
      release();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      t.mock.timers.tick(600_000);
      assert.equal(calls, 1, 'no tick after stop');
    } finally {
      store.close();
    }
  });

  it(
    'the join: a queue start whose git fetch waits on the network while approvals.pending answers',
    { timeout: 60_000 },
    async () => {
      const { server, port, connected } = await stallingServer(4000);
      const home = tempDir('nerv-b436-queue-');
      const repo = join(home, 'repos', 'alpha');
      gitRepo(repo);
      execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', `http://127.0.0.1:${port}/alpha.git`]);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'Europe/Rome',
          codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
        }),
      );
      // The service on that database, then an approved queue.start_batch card as queue-start-step.test.ts makes it
      // (a nervous start interrupts the grants it finds, so the card is approved after it).
      const runtime = new Runtime(databasePath(home), undefined, home, { codingAgentLog: join(home, 'agents.log') });
      try {
        await runtime.ready();
        const A1 = 'alpha:F-001-T01';
        const store = new Store(databasePath(home), undefined, { home });
        store.forecastSettings().save({ queues: 1 });
        const q = store.queues();
        const b = q.freeze(1, [A1]);
        const card: StartBatchCard = {
          queue: 1,
          batch: b.batch,
          frozen: b.frozen,
          template: QUEUE_PROMPT,
          brief: batchBrief(b),
          steps: [{ step: A1, repo: 'alpha', runner: 'claude', model: 'default' }],
        };
        const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
        const sortieId = store.ledger.openSortie('owner', 'Queue A, batch 1', 'trusted');
        const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
        q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
        assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);
        store.close();

        const started = runtime.nervous
          .call('queue.startStep', { queue: 1, batch: b.batch, step: A1, approval: res.approvalId! })
          .then(
            (reply) => reply as { state: string },
            (e: unknown) => ({ state: `refused: ${String(e)}` }),
          );
        await within('the queue start’s git fetch reaching the stalling server', connected, 10_000);
        const t0 = Date.now();
        await runtime.approvals(5);
        const waited = Date.now() - t0;
        assert.ok(waited < 1000, `approvals.pending answered after ${waited} ms while git fetch ran`);
        assert.equal((await started).state, 'running');
      } finally {
        await runtime.close();
        server.close();
      }
    },
  );
});
