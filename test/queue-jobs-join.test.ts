// F-185-T04 the join (docs/design/F-185-T04.md, part a): a settings save on /api/live-index/forecast-settings gives one
// card on /api/approvals; approving it starts a fake agent in the nervous process, through the store's runner hook
// (never a real agent), on the step's worktree with the card's prompt; its end is written by the nervous process and the
// next step follows. F-185-T34 (owner 2026-12-17, "queue request, not per job"): that card is now the queue's
// queue.allow card; the batch's queue.start_batch card is made and approved by its grant over the nervous RPC
// queue.coverBatch, never pending. Real Runtime, server, tools process and a fake live index. Invented steps only.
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
        // B-500: the disk guard (B-440-T01) reads a fixed free space, not the machine's: under 20 GB it holds the card.
        freeGB: () => 100,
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
      type Card = { id: string; card: { tool: string; args: Record<string, unknown> } };
      const pendingCards = async () => (await call('GET', '/api/approvals?limit=5')) as Card[];
      try {
        await runtime.ready();
        await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
        runtime.startQueueSupervisor(300);
        await call('PUT', '/api/live-index/forecast-settings', { queues: 1 });
        const cards = await until('the queue card', async () => {
          const list = await pendingCards();
          return list.length ? list : undefined;
        });
        await new Promise((r) => setTimeout(r, 1000));
        assert.deepEqual(
          (await pendingCards()).map((c) => c.card.tool),
          ['queue.allow'],
          'one queue card, no batch card',
        );
        // B-447-T05 (owner B-447-T04 "1 B"): a run with no end time and no step limit gets an end 12 hours on.
        // B-444-T07: the card also names the grant it was made for, so an approval can only match its own grant.
        const { until: end, grant, ...args } = cards[0]!.card.args;
        assert.deepEqual(args, { queue: 1, runner: 'claude', model: 'default' });
        const grantsDb = new DatabaseSync(databasePath(home));
        assert.equal(grant, new QueueStore(grantsDb).grants.standing(1)?.id, "the card names queue 1's grant");
        grantsDb.close();
        assert.ok(Math.abs(Date.parse(String(end)) - Date.now() - 12 * 3_600_000) < 60_000, 'the default end, 12 h on');
        // Review of #1888: like a lane, the queue card turns on only by a tap in Telegram (F-223-T09); the API may
        // only reject it.
        const refused = await fetch(
          `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/approvals/${cards[0]!.id}`,
          {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify({ decision: 'approve' }),
          },
        );
        assert.notEqual(refused.status, 200, 'the API cannot approve a queue card');
        const decided = (await runtime.decide(cards[0]!.id, 'approve', 'telegram')) as { error?: string };
        assert.equal(decided.error, undefined);
        // The batch's start card, made and approved by the queue grant in the nervous process: never pending.
        const started = await until('the start card approved by the grant', () => {
          const db = new DatabaseSync(databasePath(home));
          try {
            return db
              .prepare(
                "SELECT x.args, a.decision, a.source FROM actions x JOIN approvals a ON a.action_id = x.id WHERE x.tool = 'queue.start_batch'",
              )
              .get() as { args: string; decision: string; source: string } | undefined;
          } finally {
            db.close();
          }
        });
        assert.equal(started.decision, 'approve');
        assert.match(started.source, /^grant:[0-9a-f-]{36}$/);
        assert.deepEqual(await pendingCards(), [], 'no batch card reached the owner');
        const card = JSON.parse(started.args) as StartBatchCard;
        // F-185-T30: the card shows the batch's brief once (src/batch-brief.ts); every agent is told it.
        assert.match(String(card.brief), /^Q-01, batch 1: read this brief before step 1\.\n/);
        assert.match(String(card.brief), /1\. alpha:F-001-T01\n2\. alpha:F-001-T02\n/);
        assert.match(String(card.brief), /coding\/<job>/, 'B-467-T06: the job is told its own branch');
        assert.doesNotMatch(String(card.brief), /queue\/q1-b1/);
        assert.deepEqual(
          card.steps.map((s) => [s.step, s.runner]),
          [
            [A1, 'claude'],
            [A2, 'claude'],
          ],
        );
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
        // The second job's end is written before the runtime closes, so no end lands on a closed database.
        await until('the second job ends', () => {
          const d = new DatabaseSync(databasePath(home));
          try {
            const r = d.prepare('SELECT state FROM queue_jobs WHERE step = ?').get(A2) as { state: string };
            return r.state === 'running' ? undefined : r.state;
          } finally {
            d.close();
          }
        });
      } finally {
        await new Promise<void>((done) => api.close(() => done()));
        await runtime.close();
        await new Promise<void>((done) => index.close(() => done()));
      }
    });
  },
);
