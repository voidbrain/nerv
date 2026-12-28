// B-516-T16: when GitHub's hourly limit is short, Health says it in plain words and when it renews, through a real
// server; the queues' background counts keep their last answer meanwhile. Invented data; no gh runs.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { WaitingChecks } from '../src/github-busy.ts';
import { GithubLimit, githubLimit } from '../src/github-limit.ts';
import { healthRows } from '../src/health-view.ts';
import { OpenPrCounts } from '../src/open-prs.ts';
import { defaultPolicy } from '../src/policy.ts';
import { RuntimeRoutes } from '../src/runtime-routes.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const row = (doctor: unknown, language: 'en' | 'it') =>
  healthRows(doctor, null, language).find((r) => r.key === 'github');

it('Health has the line only while the limit is short', () => {
  const doctor = { github: { remaining: 40, resetAt: new Date(2030, 0, 8, 9, 44).getTime() } };
  const en = row(doctor, 'en')!;
  assert.equal(en.tone, 'warn');
  assert.match(en.text, /^nearly used up · 40 requests left, renews at 0?9:44/);
  assert.match(en.hint!, /pull requests .*wait/i);
  const it = row(doctor, 'it')!;
  assert.match(it.text, /^quasi esaurito · 40 richieste rimaste, si rinnova alle 0?9:44/);
  assert.notEqual(it.hint, en.hint);
  assert.equal(row({ github: null }, 'en'), undefined);
  assert.equal(row({}, 'it'), undefined);
});

it('GET /api/doctor carries it from the service to the page', async () => {
  const reset = Math.floor(Date.now() / 1000) + 60;
  githubLimit.note(`HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 40\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n{}`);
  const child = { child: { pid: 1, connected: true }, call: async () => ({}) };
  const routes = new RuntimeRoutes({
    nervous: child,
    brain: child,
    scheduledHealth: async () => ({ degraded: [] }),
    remoteEndpointDegraded: () => [],
    channelState: () => ({}),
    channelFreshMs: () => 90_000,
    mcpHealth: async () => [],
  } as never);
  const store = new Store(':memory:', { policy: defaultPolicy, source: 'test' });
  const token = 'q'.repeat(32);
  const server = makeServer(Object.assign(store, { doctor: () => routes.doctor() }) as never, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as { port: number };
    const r = await fetch(`http://127.0.0.1:${port}/api/doctor`, { headers: { authorization: `Bearer ${token}` } });
    const line = row(await r.json(), 'en');
    assert.equal(line?.tone, 'warn');
    assert.match(line!.text, /40 requests left/);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
  }
});

it('a guarded reader does not run gh while the limit is short, and the count it has stays', async () => {
  const clock = { now: Date.parse('2030-01-08T09:00:00Z') };
  const limit = new GithubLimit(
    async () => '',
    () => clock.now,
  );
  let asked = 0;
  const empty = {
    pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    defaultBranchRef: null,
  };
  const checks = new WaitingChecks(
    limit.guard(async () => (asked++, JSON.stringify({ data: { r0: empty } }))),
    () => clock.now,
  );
  const first = await checks.read(['alpha']);
  assert.equal(asked, 1);
  const reset = (clock.now + 30 * 60_000) / 1000;
  limit.note(`HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 3\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n{}`);
  clock.now += 4 * 60_000;
  assert.deepEqual(await checks.read(['alpha']), first);
  assert.equal(asked, 1);
});

it('a read of the waiting checks of 12 repositories costs at most 12 points', async () => {
  // GitHub's price: the connections a question may open, over 100, at least 1. Measured 2026-12-28: 5 a question before.
  let points = 0;
  const empty = {
    pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    defaultBranchRef: null,
  };
  const checks = new WaitingChecks(async (args) => {
    const query = args.find((a) => a.startsWith('query='))!;
    const size = (name: string) => Number(new RegExp(`${name}\\([^)]*first:(\\d+)`).exec(query)![1]);
    const [prs, history, suites] = [size('pullRequests'), size('history'), size('checkSuites')];
    const repos = query.match(/repository\(/g)!.length;
    points += Math.max(1, Math.round((repos * (2 + prs * (2 + suites) + history * (1 + suites))) / 100));
    return JSON.stringify({ data: { r0: empty, r1: empty } });
  });
  await checks.read(Array.from({ length: 12 }, (_, i) => `alpha-${i}`));
  assert.ok(points <= 12, `${points} points`);
});

it('the count of open PRs on the page stays as it was while the limit is short', async () => {
  let now = 0;
  let room = true;
  let asked = 0;
  const counts = new OpenPrCounts(
    async () => ({ open: ++asked }),
    60_000,
    () => now,
    async () => room,
  );
  const settled = () => new Promise((done) => setTimeout(done, 5));
  counts.get('alpha');
  await settled();
  assert.deepEqual(counts.get('alpha'), { open: 1 });
  room = false;
  now += 61_000;
  counts.get('alpha');
  await settled();
  assert.deepEqual([counts.get('alpha'), asked], [{ open: 1 }, 1]);
  room = true;
  now += 61_000;
  counts.get('alpha');
  await settled();
  assert.deepEqual(counts.get('alpha'), { open: 2 });
});
