// F-185-T11: a queue takes no new step while the step's repository has more than 10 open PRs (a setting), resumes by
// itself at 10 or fewer, and waits, saying why, when the count cannot be read. Invented repositories and steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OPEN_PR_LIMIT, nextInQueue, prWait } from '../src/queues.ts';
import { QueueStore, batchPrWait, queueBatchText, type QueueBatch } from '../src/queue-store.ts';
import { OpenPrCounts, branchPrs, countOpenPrs } from '../src/open-prs.ts';
import type { OpenPrCount } from '../src/queues.ts';
import { makeServer } from '../src/server.ts';
import { readConfig } from '../src/config.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (id: string, repo: string): WorkGraphNode =>
  ({
    id: `${repo}:${id}`,
    repo,
    kind: 'step',
    state: 'available',
    dependsOn: [],
    category: 'code',
    placement: 1,
  }) as unknown as WorkGraphNode;

test('F-185-T11: above the limit the queue waits and takes nothing; at the limit it resumes', () => {
  assert.equal(OPEN_PR_LIMIT, 10);
  const nodes = [node('A1', 'alpha'), node('B1', 'beta')];
  const batches = new Map([[1, ['alpha:A1', 'beta:B1']]]);
  const busy = nextInQueue(1, nodes, { batches, openPrs: new Map([['alpha', { open: 11 }]]) });
  assert.deepEqual(busy, {
    step: null,
    waiting: [],
    done: false,
    prWait: { repo: 'alpha', open: 11, limit: 10 },
    skipped: [],
  });
  const caught = nextInQueue(1, nodes, { batches, openPrs: new Map([['alpha', { open: 10 }]]) });
  assert.equal(caught.step, 'alpha:A1');
  assert.equal(caught.prWait, undefined);
  const lower = nextInQueue(1, nodes, {
    batches,
    openPrs: new Map([['alpha', { open: 4 }]]),
    prLimit: 3,
  });
  assert.equal(lower.prWait?.limit, 3, 'the limit is a setting');
});

test('F-185-T11: a count that cannot be read makes the queue wait and say why', () => {
  assert.deepEqual(prWait('alpha', { open: null, why: 'gh is not installed' }), {
    repo: 'alpha',
    open: null,
    limit: 10,
    why: 'gh is not installed',
  });
  const nodes = [node('A1', 'alpha')];
  const next = nextInQueue(1, nodes, { batches: new Map([[1, ['alpha:A1']]]), openPrs: new Map() });
  assert.equal(next.step, null);
  assert.equal(next.prWait?.open, null);
});

test('F-185-T11: nerv queue names the wait and the count, and resumes', () => {
  const q = new QueueStore(new DatabaseSync(':memory:'));
  const b = q.freeze(1, ['alpha:F-001-T01', 'beta:F-002-T01'], new Date('2030-01-07T09:00:00Z'));
  const asked: string[] = [];
  const count = (repo: string) => (asked.push(repo), { open: 12 });
  const wait = batchPrWait(b, count, 10);
  assert.deepEqual(asked, ['alpha', 'beta'], 'F-185-T42: it waits only when the other repository is full too');
  assert.match(
    queueBatchText(b, 1, wait),
    /Waiting: merging catches up\. alpha has 12 ready PRs \(limit 10\): the queue takes no new step and resumes at 10 or fewer\./,
  );
  assert.equal(
    batchPrWait(b, () => ({ open: 10 }), 10),
    null,
  );
  assert.match(
    queueBatchText(
      b,
      1,
      batchPrWait(b, () => ({ open: null, why: 'gh failed' }), 10),
    ),
    /Waiting: the open PRs of alpha cannot be counted \(gh failed\): the queue takes no new step until they can\./,
  );
  q.progress(1, 'alpha:F-001-T01', { state: 'done' });
  q.progress(1, 'beta:F-002-T01', { state: 'done' });
  assert.equal(batchPrWait(q.current(1), count, 10), null, 'a finished batch counts nothing');
});

test('F-185-T11: the GitHub CLI count of open PRs, and a plain reason when it fails', () => {
  const calls: string[][] = [];
  const ok = countOpenPrs('alpha', (args) => (calls.push(args), JSON.stringify([{ number: 1 }, { number: 2 }])));
  assert.deepEqual(ok, { open: 2 });
  assert.deepEqual(calls[0]!.slice(0, 5), ['pr', 'list', '--repo', 'voidbrain/alpha', '--state']);
  const missing = countOpenPrs('alpha', () => {
    throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
  });
  assert.deepEqual(missing, { open: null, why: 'the GitHub CLI (gh) is not installed' });
  assert.equal(countOpenPrs('alpha', () => 'not json').open, null);
  assert.equal(countOpenPrs('alpha', () => '{"number":1}').open, null);
});

test('F-185-T11: the open PR limit is a checked setting', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pr-limit-'));
  const base = { port: 4317, language: 'en', timeZone: 'Europe/Rome' };
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify(base));
    assert.equal(readConfig(home).queueOpenPrLimit, undefined);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, queueOpenPrLimit: 20 }));
    assert.equal(readConfig(home).queueOpenPrLimit, 20);
    for (const bad of [0, 1001, 2.5, '10', null]) {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, queueOpenPrLimit: bad }));
      assert.throws(() => readConfig(home), /The open PR limit is a whole number from 1 to 1000/);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-185-T11 across the join: nerv queue --json carries the wait when gh cannot count', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pr-limit-cli-'));
  const cli = (...a: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...a],
        // An unreachable GitHub host: gh refuses at once, without the network.
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9', GH_HOST: 'nerv-test.invalid', GH_TOKEN: '' } },
        (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );
  try {
    assert.equal((await cli('queue', '3', 'freeze', 'alpha:F-001-T01')).status, 0);
    const shown = JSON.parse((await cli('queue', '3', '--json')).stdout) as { prWait: { repo: string; open: null } };
    assert.equal(shown.prWait.repo, 'alpha');
    assert.equal(shown.prWait.open, null);
    assert.match((await cli('queue', '3')).stdout, /Waiting: the open PRs of alpha cannot be counted/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// F-185-T12: the river and the Timeline read the wait from GET /api/live-index/queue-batches; the count comes from a
// cache refreshed in the background, so a page read never waits on gh.
test('F-185-T12: open PR counts are cached and refreshed in the background, never awaited by a read', async () => {
  let now = 0;
  const calls: string[] = [];
  let answer: OpenPrCount = { open: 12 };
  const counts = new OpenPrCounts(
    async (repo) => {
      calls.push(repo);
      return answer;
    },
    60_000,
    () => now,
  );
  assert.equal(counts.get('alpha'), undefined, 'not counted yet: no wait is said');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(counts.get('alpha'), { open: 12 });
  assert.deepEqual(calls, ['alpha'], 'a fresh count is not asked again');
  answer = { open: null, why: 'gh failed: offline' };
  now = 60_001;
  assert.deepEqual(counts.get('alpha'), { open: 12 }, 'the last count until the new one comes');
  counts.get('alpha');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['alpha', 'alpha'], 'one refresh at a time');
  assert.deepEqual(counts.get('alpha'), { open: null, why: 'gh failed: offline' });
  const failing = new OpenPrCounts(async () => {
    throw new Error('boom');
  });
  failing.get('beta');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(failing.get('beta'), { open: null, why: 'boom' });
});

test('F-185-T12 across the join: GET /api/live-index/queue-batches carries each batch prWait', async () => {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  q.freeze(1, ['alpha:S1'], new Date('2030-01-07T09:00:00Z'));
  q.freeze(2, ['beta:S2'], new Date('2030-01-07T09:00:00Z'));
  const waits: Record<string, OpenPrCount> = { alpha: { open: 23 }, beta: { open: 3 } };
  const store = {
    queueBatches: () => q.served(),
    queuePrWait: (b: QueueBatch) => batchPrWait(b, (repo) => waits[repo]!, 10),
  };
  const token = 'q'.repeat(32);
  const server = makeServer(store as never, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  try {
    const port = (server.address() as import('node:net').AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/api/live-index/queue-batches`, {
      headers: { authorization: 'Bearer ' + token },
    });
    const { batches } = (await r.json()) as { batches: { queue: number; prWait: unknown }[] };
    assert.deepEqual(
      batches.map((b) => [b.queue, b.prWait]),
      [
        [1, { repo: 'alpha', open: 23, limit: 10 }],
        [2, null],
      ],
    );
  } finally {
    await new Promise((done) => server.close(() => done(undefined)));
  }
});

test('B-441-T11: branchPrs asks gh for the open and merged PRs of one head branch, the merged one first; a gh failure rejects', async () => {
  const asked: string[][] = [];
  const found = await branchPrs('alpha', 'coding/job-1', async (args) => {
    asked.push(args);
    return JSON.stringify([
      { number: 14, state: 'CLOSED', isCrossRepository: false },
      { number: 13, state: 'OPEN', isCrossRepository: false },
      { number: 12, state: 'MERGED', isCrossRepository: false },
      { number: 'x', state: 'OPEN' },
    ]);
  });
  assert.deepEqual(found, [12, 13]);
  assert.deepEqual(asked, [
    [
      ...['pr', 'list', '--repo', 'voidbrain/alpha', '--head', 'coding/job-1', '--state', 'all'],
      ...['--json', 'number,state,isCrossRepository'],
    ],
  ]);
  await assert.rejects(
    branchPrs('alpha', 'coding/job-1', () => Promise.reject(new Error('offline'))),
    /offline/,
  );
});

test("F-185-T67: only the repository's own pull requests count, each named as such", async () => {
  const found = await branchPrs('alpha', 'coding/job-1', async () =>
    JSON.stringify([
      { number: 11, state: 'MERGED', isCrossRepository: true },
      { number: 12, state: 'OPEN', isCrossRepository: false },
      { number: 13, state: 'OPEN' },
      { number: 14, state: 'MERGED', isCrossRepository: null },
    ]),
  );
  assert.deepEqual(found, [12]);
});

test('B-441-T17: branchPrs reads bad JSON from gh as no PRs and logs it once', async () => {
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    assert.deepEqual(await branchPrs('alpha', 'coding/job-1', async () => 'not json'), []);
    assert.deepEqual(await branchPrs('alpha', 'coding/job-2', async () => '{"number":1}'), []);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
});
