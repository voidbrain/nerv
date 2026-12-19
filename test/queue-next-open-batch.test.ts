// B-441-T09: POST /api/queues/N/next on a batch that is already open answers at once from the store, without reading
// the live index (which can hang for about 30 s while the service itself freezes the batch). Invented data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { ShippedReader } from '../src/shipped-work.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const at = new Date('2030-01-07T09:00:00Z');

describe('B-441-T09 next on an already open batch', () => {
  it('answers "nothing to freeze" without touching the live index', async () => {
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    queues.freeze(1, ['alpha:F-001-T01'], at);
    let reads = 0;
    const toolsProcess = () => {
      reads++;
      // A live index that never answers: the call must not wait on it.
      return { call: () => new Promise(() => {}) } as unknown as ProcessClient;
    };
    const answer = await Promise.race([
      readQueueNext({ toolsProcess }, queues, 1),
      new Promise<'hung'>((done) => setTimeout(() => done('hung'), 1000).unref()),
    ]);
    assert.notEqual(answer, 'hung', 'the route waited on the live index');
    assert.match((answer as { note: string }).note, /batch 1 is open: nothing to freeze/);
    assert.equal(reads, 0);
  });
});

// B-441-T09 review: `queue N close` and `queue N next` both POST /api/queues/N/next while the batch is closed. Through
// the route (makeServer, as serve wires readQueueNext): the two share one freeze, and a freeze slower than the
// deadline answers "still freezing, retry" instead of holding the request until the socket drops.
const T = (n: number) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
const GRAPH = {
  version: 1,
  snapshot: '2030-01-07T09:00:00.000Z',
  nodes: [1, 2, 3].map((n) => ({
    id: T(n),
    repo: 'alpha',
    parent: 'F-001',
    title: `Invented ${T(n)}`,
    state: n === 1 ? 'done' : 'available',
    areas: ['core'],
    remainingHours: 1,
    placement: n,
  })),
  edges: [],
  repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
};

const WORK_GRAPH = {
  name: 'work_graph',
  description: 'Invented work_graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
};

function closedQueue(home: string): Store {
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      tools: {
        mcp: [{ id: 'coordinator', url: 'http://127.0.0.1:9/mcp' }],
        grants: [
          {
            server: 'coordinator',
            tool: 'work_graph',
            effect: 'read',
            eva: '00',
            fingerprint: fingerprint(WORK_GRAPH),
          },
        ],
      },
    }),
  );
  const store = new Store(databasePath(home), undefined, { home });
  const q = store.queues();
  q.freeze(1, [T(1)], at);
  q.progress(1, T(1), { state: 'done', pr: 11 });
  q.sweep(1, 'done', 'records PR 12');
  q.report(1, '## Landed\nInvented PR 11.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nFrozen.\n');
  return store;
}

async function serve(store: Store, toolsProcess: () => ProcessClient, deadlineMs?: number) {
  const home = (store as unknown as { home?: string }).home;
  Object.assign(store, {
    // B-445 review of #2011: a fake reader of merged work, so the route tests make no GitHub calls.
    queueNext: (queue: number) =>
      readQueueNext(
        { home, toolsProcess, deadlineMs, shipped: new ShippedReader(async () => '[]') },
        store.queues(),
        queue,
      ),
  });
  const api = makeServer(store, TOKEN, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
  const port = (api.address() as AddressInfo).port;
  const post = async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/queues/1/next`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN },
    });
    return { status: r.status, body: (await r.json()) as { note?: string; error?: string; batch?: { batch: number } } };
  };
  const close = () =>
    new Promise<void>((done) => {
      api.close(() => done());
      api.closeAllConnections();
    });
  return { post, close };
}

const TOKEN = 'q'.repeat(32);

describe('B-441-T09 the race: close and next both POST /api/queues/N/next on a closed batch', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
  const home = () => {
    const h = mkdtempSync(join(tmpdir(), 'nerv-queue-race-'));
    roots.push(h);
    return h;
  };

  it('two racing calls share one freeze and get the same new batch', async () => {
    const store = closedQueue(home());
    let reads = 0;
    let answer!: () => void;
    const slow = new Promise<void>((done) => (answer = done));
    const toolsProcess = () =>
      ({
        call: async () => {
          reads++;
          await slow;
          return { structured: GRAPH };
        },
      }) as unknown as ProcessClient;
    const api = await serve(store, toolsProcess);
    try {
      const both = Promise.all([api.post(), api.post()]);
      await new Promise((done) => setTimeout(done, 100));
      answer();
      const [a, b] = await both;
      assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.body, b.body]));
      assert.equal(a.body.batch?.batch, 2);
      assert.equal(b.body.batch?.batch, 2);
      assert.equal(reads, 1, 'each call read the live index on its own');
      assert.equal(store.queues().current(1)?.batch, 2);
    } finally {
      await api.close();
      store.close();
    }
  });

  it('a freeze past the deadline answers "still freezing, retry" at once, and the retry joins the same freeze', async () => {
    const store = closedQueue(home());
    let reads = 0;
    const toolsProcess = () =>
      ({
        call: () => {
          reads++;
          return new Promise(() => {});
        },
      }) as unknown as ProcessClient;
    const api = await serve(store, toolsProcess, 200);
    try {
      const started = Date.now();
      const first = await api.post();
      assert.ok(Date.now() - started < 2000, 'the request was not bounded');
      // B-441-T16: a freeze still running is not an error: a non-error status with the note, nothing frozen.
      assert.equal(first.status, 200);
      assert.equal(first.body.error, undefined);
      assert.match(first.body.note ?? '', /still freezing.*retry/i);
      const again = await api.post();
      assert.equal(again.status, 200);
      assert.match(again.body.note ?? '', /still freezing/i);
      assert.equal(reads, 1, 'the retry started a second freeze');
    } finally {
      await api.close();
      store.close();
    }
  });
});

// B-441-T09 review: the CLI's `queue N next` against a service that answers /api/status but drops or empties the
// freeze's reply.
describe('B-441-T09 the CLI when the freeze drops the connection or answers nothing', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function cliAgainst(freeze: (res: import('node:http').ServerResponse) => void) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-cli-'));
    roots.push(home);
    const service = createServer((req, res) => {
      if (req.url === '/api/status') return res.setHeader('content-type', 'application/json').end('{"name":"NERV"}');
      freeze(res);
    });
    await new Promise<void>((done) => service.listen(0, '127.0.0.1', () => done()));
    const port = String((service.address() as AddressInfo).port);
    try {
      return await new Promise<{ status: number; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', 'queue', '1', 'next'],
          {
            env: { ...process.env, NERV_HOME: home, NERV_PORT: port, NERV_TOKEN: TOKEN, GH_HOST: 'nerv-test.invalid' },
          },
          (err, _stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stderr }),
        ),
      );
    } finally {
      await new Promise<void>((done) => {
        service.close(() => done());
        service.closeAllConnections();
      });
    }
  }

  it('a dropped connection while the service answers says the freeze is still running, not "not running"', async () => {
    const r = await cliAgainst((res) => res.socket?.destroy());
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /not running/);
    assert.match(r.stderr, /freeze is still running/);
  });

  it('an empty reply gets a clear message, not a bare parse error', async () => {
    const r = await cliAgainst((res) => res.end());
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /SyntaxError|Unexpected end of JSON/);
    assert.match(r.stderr, /empty reply/);
  });

  // B-441-T16: the route's "still freezing" answer is a note, so the CLI prints it and exits 0.
  it('a still-freezing note exits 0 with a clear line', async () => {
    const note = 'Queue 1 is still freezing its next batch: retry in a minute (queue 1 next).';
    const r = await cliAgainst((res) =>
      res.setHeader('content-type', 'application/json').end(JSON.stringify({ frozen: false, batch: null, note })),
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
  });
});
