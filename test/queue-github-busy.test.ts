// F-260-T01: a queue starts no new step while more than 20 check jobs wait on GitHub (a setting), counted once for all
// queues across the coding repositories. The joins: the GraphQL answer read by the reader, the supervisor that holds its
// queues on it, and what the River and the stall notices say. Invented repositories and steps only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { WaitingChecks } from '../src/github-busy.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { queueHealthHead, queueHealthWait } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { scanStalls } from '../src/stall-notices.ts';

const A = 'alpha:F-001-T01';
const B = 'beta:F-002-T01';
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: id.split(':')[0],
    stepId: id.split(':')[1],
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'ready',
    agentReady: true,
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
    prs: [],
    claim: null,
  }) as unknown as WorkGraphNode;

const commit = (oid: string, ...queued: number[]) => ({
  oid,
  checkSuites: { nodes: queued.map((totalCount) => ({ checkRuns: { totalCount } })) },
});
/** The GraphQL answer: each repository's open PR heads and its newest main commits, with their queued check runs. */
const answer = (repos: Record<string, { prs?: unknown[]; main?: unknown[] } | null>, errors?: unknown[]) =>
  JSON.stringify({
    data: Object.fromEntries(
      Object.values(repos).map((r, i) => [
        `r${i}`,
        r && {
          pullRequests: { nodes: (r.prs ?? []).map((c) => ({ commits: { nodes: [{ commit: c }] } })) },
          defaultBranchRef: { target: { history: { nodes: r.main ?? [] } } },
        },
      ]),
    ),
    ...(errors ? { errors } : {}),
  });
const waiting = (n: number) => answer({ alpha: { prs: [commit('a', n)] }, beta: {} });

describe('F-260-T01 the reader counts the check jobs that wait', () => {
  it('adds the queued checks of every repository in one call, a commit on a PR and on main once', async () => {
    const calls: string[][] = [];
    const reader = new WaitingChecks(async (args) => {
      calls.push(args);
      return answer({
        alpha: { prs: [commit('a', 3, 2), commit('b', 1)], main: [commit('a', 3, 2)] },
        beta: { main: [commit('c', 4)] },
      });
    });
    assert.equal(await reader.read(['alpha', 'beta']), 10);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.slice(0, 2), ['api', 'graphql']);
    assert.match(calls[0]!.join(' '), /name:"alpha".*name:"beta"/s);
    assert.match(calls[0]!.join(' '), /QUEUED/);
  });

  it('asks again only after 3 minutes, whatever the number of reads', async () => {
    let now = 0;
    let calls = 0;
    const reader = new WaitingChecks(
      async () => {
        calls++;
        return waiting(calls);
      },
      () => now,
    );
    for (let i = 0; i < 15; i++, now += 10_000) assert.equal(await reader.read(['alpha', 'beta']), 1);
    now = 3 * 60_000;
    assert.equal(await reader.read(['alpha', 'beta']), 2);
  });

  it('a repository GitHub does not know counts none; any other error is an unread count', async () => {
    const fails = (stdout: string) => async () => {
      throw Object.assign(new Error('Command failed: gh api graphql'), { stdout, stderr: 'gh: invented' });
    };
    const known = answer({ alpha: { prs: [commit('a', 7)] }, beta: null }, [{ type: 'NOT_FOUND' }]);
    assert.equal(await new WaitingChecks(fails(known)).read(['alpha', 'beta']), 7);
    const limited = answer({ alpha: null, beta: null }, [{ type: 'RATE_LIMITED' }]);
    await assert.rejects(new WaitingChecks(fails(limited)).read(['alpha', 'beta']), /invented/);
  });

  it('keeps the last count for 10 minutes when GitHub stops answering, then it is unread', async () => {
    let now = 0;
    let down = false;
    const reader = new WaitingChecks(
      async () => {
        if (down) throw new Error('invented outage');
        return waiting(63);
      },
      () => now,
    );
    assert.equal(await reader.read(['alpha', 'beta']), 63);
    down = true;
    now = 9 * 60_000;
    assert.equal(await reader.read(['alpha', 'beta']), 63);
    now = 13 * 60_000;
    await assert.rejects(reader.read(['alpha', 'beta']), /invented outage/);
  });
});

/** Two queues with an approved batch each, over the real store; `gh` answers the count the test sets. */
async function queues(options: { limit?: number; language?: 'en' | 'it'; start?: number } = {}) {
  const db = new DatabaseSync(':memory:');
  const store = new QueueStore(db);
  const at = { now: Date.parse('2030-01-08T09:00:00Z') };
  const github: { count: number | null; calls: number } = { count: options.start ?? 0, calls: 0 };
  const reader = new WaitingChecks(
    async () => {
      github.calls++;
      if (github.count === null) throw new Error('invented outage');
      return waiting(github.count);
    },
    () => at.now,
  );
  const cards: StartBatchCard[] = [];
  const approved = new Set<string>();
  const started: string[] = [];
  const notes: string[] = [];
  const log: string[] = [];
  const nodes = [node(A), node(B)];
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 2 }),
    nodes: async () => nodes,
    repos: () => ['alpha', 'beta'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => options.language ?? 'en',
    note: () => undefined,
    approval: (id: string) => ({
      decision: approved.has(id) ? 'approve' : null,
      expires: new Date(at.now + 86_400_000).toISOString(),
    }),
    act: async (action: { args: Record<string, unknown> }) => {
      cards.push(action.args as unknown as StartBatchCard);
      return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'Invented.' };
    },
    startStep: async (p: Parameters<QueueSupervisorDeps['startStep']>[0]) => {
      started.push(p.step);
      const jobId = `job-${started.length}`;
      const round = store.grants.get(p.queue, p.batch)!.round;
      store.grants.setJobId(store.grants.claimJob({ ...p, runner: 'claude', model: 'default', round }), jobId);
      return { state: 'running' as const, jobId };
    },
    notify: (m: string) => notes.push(m),
    log: (m: string) => log.push(m),
    now: () => new Date(at.now),
    waitingChecks: (repos: readonly string[]) => reader.read(repos),
    ...(options.limit !== undefined ? { waitingChecksLimit: options.limit } : {}),
  } as unknown as QueueSupervisorDeps);
  store.freeze(1, [A]);
  store.freeze(2, [B]);
  await supervisor.tick();
  cards.forEach((c, i) => {
    approveStartBatch(
      { grants: store.grants, queues: store, count: 2 },
      c as unknown as Record<string, unknown>,
      `ap-${i + 1}`,
    );
    approved.add(`ap-${i + 1}`);
  });
  const tick = async (minutes = 0) => {
    at.now += minutes * 60_000;
    await supervisor.tick();
  };
  const health = () => supervisor.health(new Date(at.now));
  return { supervisor, store, github, started, notes, log, nodes, tick, health, at };
}

const words = {
  rvHealthWorking: 'working',
  rvHealthWaiting: 'waiting',
  rvHealthWaitingSince: 'waiting since {time}',
  rvHealthIdle: 'stuck since {time}',
  rvHealthPaused: 'paused',
  rvHealthStopped: 'stopped',
};

describe('F-260-T01 the queues wait while GitHub is busy', () => {
  it('above 20 nothing starts and every queue says why on the River, from one read', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    assert.deepEqual(h.started, []);
    assert.equal(h.github.calls, 1, 'one read for both queues');
    for (const q of h.health()) {
      assert.match(queueHealthWait(q)!, /^GitHub is busy: 63 checks waiting · /);
      assert.equal(queueHealthHead(q, words, String), 'waiting');
    }
  });

  it('says it in Italian', async () => {
    const h = await queues({ start: 63, language: 'it' });
    await h.tick();
    assert.match(queueHealthWait(h.health()[0]!)!, /^GitHub è occupato: 63 controlli in attesa · riparte/);
  });

  it('at 20 the queues start', async () => {
    const h = await queues({ start: 20 });
    await h.tick();
    assert.deepEqual(h.started, [A, B]);
  });

  it('once held, the queues start again at 15, not as soon as the count is back at the limit', async () => {
    const h = await queues({ start: 21 });
    await h.tick();
    for (const count of [20, 16]) {
      h.github.count = count;
      await h.tick(3);
      assert.deepEqual(h.started, [], `${count} waiting`);
    }
    h.github.count = 15;
    await h.tick(3);
    assert.deepEqual(h.started, [A, B]);
  });

  it('a running job goes on', async () => {
    const h = await queues({ start: 0 });
    await h.tick();
    h.github.count = 63;
    await h.tick(3);
    assert.ok(h.supervisor.status().every((s) => s.job !== null));
    assert.ok(h.health().every((q) => q.state === 'working'));
  });

  it('is no alarm: hours later no queue is idle, no notice is sent and no stall is found', async () => {
    const h = await queues({ start: 63 });
    for (let i = 0; i < 40; i++) await h.tick(5);
    assert.deepEqual(h.started, []);
    assert.deepEqual(h.notes, []);
    assert.ok(h.health().every((q) => q.state === 'waiting'));
    const scan = (queueRows: ReturnType<typeof h.health>) =>
      scanStalls({
        now: new Date(h.at.now),
        timeZone: 'Europe/Rome',
        nodes: h.nodes,
        jobs: [],
        queueAgents: [],
        green: new Map(),
        landers: new Set(),
        landCards: new Set(),
        settings: { runs: [{ start: h.at.now - 2 * 3_600_000, agents: [] }] } as never,
        health: [],
        queues: queueRows,
      });
    assert.ok(scan([]).stalls.length > 0, 'the same state without the wait is a stall');
    const busy = scan(h.health());
    assert.deepEqual(busy.stalls, []);
    for (const key of ['idle', 'queue:', 'night:', 'idle:queue:1'])
      assert.ok(busy.unread.includes(key), `${key} is left as it was: no "moves again" line`);
  });

  it('a count GitHub never gave holds nothing, and the log says so once', async () => {
    const h = await queues();
    h.github.count = null;
    await h.tick(20);
    assert.deepEqual(h.started, [A, B]);
    assert.equal(h.log.length, 1);
    assert.match(h.log[0]!, /checks waiting on GitHub cannot be read.*invented outage/);
  });

  it('a held queue is let go once the count has been unread for 10 minutes', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    h.github.count = null;
    await h.tick(9);
    assert.deepEqual(h.started, []);
    await h.tick(4);
    assert.deepEqual(h.started, [A, B]);
  });

  it('the limit is a setting', async () => {
    const h = await queues({ start: 21, limit: 100 });
    await h.tick();
    assert.deepEqual(h.started, [A, B]);
  });

  it('0 turns the rule off: GitHub is not asked', async () => {
    const h = await queues({ start: 63, limit: 0 });
    await h.tick();
    assert.deepEqual(h.started, [A, B]);
    assert.equal(h.github.calls, 0);
  });
});

it('F-260-T01: the waiting checks limit is a checked setting', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-busy-limit-'));
  const write = (extra: object) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', ...extra }),
    );
  try {
    write({});
    assert.equal(readConfig(home).queueWaitingChecksLimit, undefined);
    for (const good of [0, 20, 1000]) {
      write({ queueWaitingChecksLimit: good });
      assert.equal(readConfig(home).queueWaitingChecksLimit, good);
    }
    for (const bad of [-1, 1001, 2.5, '20', null]) {
      write({ queueWaitingChecksLimit: bad });
      assert.throws(() => readConfig(home), /The waiting checks limit is a whole number from 0 \(off\) to 1000/);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
