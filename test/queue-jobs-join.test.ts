// F-185-T04 the join (docs/design/F-185-T04.md, part a): a settings save on /api/live-index/forecast-settings gives one
// queue.start_batch card on /api/approvals; approving it starts a fake agent in the nervous process, through the store's
// runner hook (never a real agent), on the step's worktree with the card's prompt; its end is written by the nervous
// process and the next step follows. Real Runtime, server, tools process and a fake live index. Invented steps only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import { QueueStore } from '../src/queue-store.ts';
import { stepPrompt, type StartBatchCard } from '../src/queue-start.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';
const step = (id: string, placement: number) => ({
  id,
  repo: 'alpha',
  parent: 'F-001',
  title: `Invented ${id}`,
  state: 'available',
  areas: ['core'],
  remainingHours: 1,
  placement,
});
const GRAPH = {
  version: 1,
  snapshot: '2030-01-08T09:00:00.000Z',
  nodes: [step(A1, 1), step(A2, 2)],
  edges: [],
  repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
};
const tool = (name: string) => ({
  name,
  description: `Invented ${name}.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
});

function fakeIndex(): Promise<Server> {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result: unknown) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: [tool('work_graph')] });
      json({ content: [{ type: 'text', text: JSON.stringify(GRAPH) }], structuredContent: GRAPH });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// codingRepos takes only POSIX absolute paths (src/config.ts), so coding jobs, and these tests, run on macOS and Linux only.
describe(
  'F-185-T04 the join: settings save → card → approve → a fake agent in the nervous process',
  { skip: process.platform === 'win32' },
  () => {
    const roots: string[] = [];
    after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

    it('one card, its approval starts the first step, the job end starts the next', { timeout: 120_000 }, async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-queue-jobs-join-'));
      roots.push(home);
      const repo = join(home, 'repos', 'alpha');
      mkdirSync(repo, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), '1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      const index = await fakeIndex();
      const url = `http://127.0.0.1:${(index.address() as AddressInfo).port}/mcp`;
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'Europe/Rome',
          codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
          tools: {
            mcp: [{ id: 'coordinator', url }],
            grants: [
              {
                server: 'coordinator',
                tool: 'work_graph',
                effect: 'read',
                eva: '00',
                fingerprint: fingerprint(tool('work_graph')),
              },
            ],
          },
        }),
      );
      // Queue 1's batch, frozen as `nerv queue 1 freeze` would.
      const seed = new DatabaseSync(databasePath(home));
      new QueueStore(seed).freeze(1, [A1, A2]);
      seed.close();
      const log = join(home, 'agents.log');
      // The open PR count is faked: the test never runs gh.
      const runtime = new Runtime(databasePath(home), undefined, home, {
        codingAgentLog: log,
        openPrs: () => ({ open: 0 }),
      });
      const token = 'j'.repeat(32);
      const api = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}${path}`, {
          method,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const json = (await r.json()) as unknown;
        assert.equal(r.status, 200, `${method} ${path}: ${JSON.stringify(json)}`);
        return json;
      };
      type Card = { id: string; card: { tool: string; args: StartBatchCard } };
      const startCards = async () =>
        ((await call('GET', '/api/approvals?limit=5')) as Card[]).filter((a) => a.card.tool === 'queue.start_batch');
      try {
        await runtime.ready();
        await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
        runtime.startQueueSupervisor(300);
        await call('PUT', '/api/live-index/forecast-settings', { queues: 1 });
        const cards = await until('the start card', async () => {
          const list = await startCards();
          return list.length ? list : undefined;
        });
        await new Promise((r) => setTimeout(r, 1000));
        assert.equal((await startCards()).length, 1, 'one card per queue per batch');
        const card = cards[0]!.card.args;
        // F-185-T30: the card shows the batch's brief once (src/batch-brief.ts); every agent is told it.
        assert.match(String(card.brief), /^Queue 1, batch 1: read this brief before step 1\.\n/);
        assert.match(String(card.brief), /1\. alpha:F-001-T01\n2\. alpha:F-001-T02\n/);
        assert.deepEqual(
          card.steps.map((s) => [s.step, s.runner]),
          [
            [A1, 'claude'],
            [A2, 'claude'],
          ],
        );
        const decided = (await call('POST', `/api/approvals/${cards[0]!.id}`, { decision: 'approve' })) as {
          error?: string;
        };
        assert.equal(decided.error, undefined);
        const lines = () =>
          existsSync(log)
            ? readFileSync(log, 'utf8')
                .trim()
                .split('\n')
                .map((l) => JSON.parse(l) as { agent: string; worktree: string; prompt: string })
            : [];
        const first = await until('the first fake agent', () => lines()[0]);
        assert.equal(first.agent, 'claude');
        assert.equal(first.prompt, stepPrompt(card, card.steps[0]!));
        assert.ok(first.prompt.endsWith('\n\n' + card.brief), 'the agent reads the batch brief');
        assert.match(first.worktree, /alpha\.worktrees\/job-f-001-t01-/);
        // The fake agent ended at once; the nervous process wrote the end, so a later tick starts the second step.
        const second = await until('the second fake agent', () => lines()[1]);
        assert.equal(second.prompt, stepPrompt(card, card.steps[1]!));
        const db = new DatabaseSync(databasePath(home));
        const jobs = db.prepare('SELECT step, state FROM queue_jobs ORDER BY started').all() as {
          step: string;
          state: string;
        }[];
        db.close();
        assert.deepEqual(
          jobs.map((j) => j.step),
          [A1, A2],
        );
        assert.equal(jobs[0]!.state, 'ended');
      } finally {
        await new Promise<void>((done) => api.close(() => done()));
        await runtime.close();
        await new Promise<void>((done) => index.close(() => done()));
      }
    });
  },
);
