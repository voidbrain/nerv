// F-260-T01: a queue starts no new step while more than 40 check jobs wait on GitHub (a setting), counted once for all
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
import { QueueStore, VERIFY_BRIEF } from '../src/queue-store.ts';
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
  checkSuites: {
    nodes: queued.map((totalCount) => ({ createdAt: '2030-01-08T08:20:00Z', checkRuns: { totalCount } })),
  },
});
/** The GraphQL answer: each repository's open PR heads and its newest main commits, with their queued check runs. */
const answer = (
  repos: Record<string, { prs?: unknown[]; main?: unknown[]; next?: string } | null>,
  errors?: unknown[],
) =>
  JSON.stringify({
    data: Object.fromEntries(
      Object.values(repos).map((r, i) => [
        `r${i}`,
        r && {
          pullRequests: {
            pageInfo: { hasNextPage: !!r.next, endCursor: r.next ?? null },
            nodes: (r.prs ?? []).map((c) => ({ commits: { nodes: [{ commit: c }] } })),
          },
          defaultBranchRef: { target: { history: { nodes: r.main ?? [] } } },
        },
      ]),
    ),
    ...(errors ? { errors } : {}),
  });
const waiting = (n: number) => answer({ alpha: { prs: [commit('a', n)] }, beta: {} });
const settled = () => new Promise<void>((done) => setImmediate(done));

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
    assert.equal((await reader.read(['alpha', 'beta'])).count, 10);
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
    for (let i = 0; i < 15; i++, now += 10_000) assert.equal((await reader.read(['alpha', 'beta'])).count, 1);
    now = 3 * 60_000;
    assert.equal((await reader.read(['alpha', 'beta'])).count, 2);
  });

  it('a repository GitHub does not know counts none; any other error is an unread count', async () => {
    const fails = (stdout: string) => async () => {
      throw Object.assign(new Error('Command failed: gh api graphql'), { stdout, stderr: 'gh: invented' });
    };
    const known = answer({ alpha: { prs: [commit('a', 7)] }, beta: null }, [{ type: 'NOT_FOUND' }]);
    assert.equal((await new WaitingChecks(fails(known)).read(['alpha', 'beta'])).count, 7);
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
    assert.equal((await reader.read(['alpha', 'beta'])).count, 63);
    down = true;
    now = 9 * 60_000;
    assert.equal((await reader.read(['alpha', 'beta'])).count, 63);
    now = 13 * 60_000;
    await assert.rejects(reader.read(['alpha', 'beta']), /invented outage/);
  });

  const FIVE = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
  /** The repositories one call names, and its answer: `count` checks waiting in each. */
  const named = (args: string[]) => [...args.join(' ').matchAll(/name:"([a-z]+)"/g)].map((m) => m[1]!);
  const each = (args: string[], count: (repo: string) => number) =>
    answer(Object.fromEntries(named(args).map((r) => [r, { prs: [commit(r, count(r))] }])));

  it('asks in calls of two repositories, all in the one shared read', async () => {
    const calls: string[][] = [];
    const reader = new WaitingChecks(async (args) => {
      calls.push(named(args));
      return each(args, () => 10);
    });
    assert.equal((await reader.read(FIVE)).count, 50);
    assert.equal((await reader.read(FIVE)).count, 50);
    assert.deepEqual(calls, [['alpha', 'beta'], ['gamma', 'delta'], ['epsilon']]);
  });

  it('a failed part keeps its last good count for 10 minutes, then the read names what it does not count', async () => {
    let now = 0;
    let down = false;
    const reader = new WaitingChecks(
      async (args) => {
        // GitHub answers part of the data beside this error: it is no count.
        if (down && named(args).includes('gamma'))
          throw Object.assign(new Error('failed'), {
            stdout: answer({ gamma: { prs: [commit('gamma', 1)] }, delta: null }, [
              { type: 'RESOURCE_LIMITS_EXCEEDED' },
            ]),
            stderr: 'gh: Resource limits for this query exceeded.',
          });
        return each(args, () => (down ? 1 : 10));
      },
      () => now,
    );
    assert.equal((await reader.read(FIVE)).count, 50);
    down = true;
    now = 9 * 60_000;
    assert.deepEqual(await reader.read(FIVE), { count: 23, oldest: Date.parse('2030-01-08T08:20:00Z'), unread: [] });
    now = 12 * 60_000;
    const later = await reader.read(FIVE);
    assert.equal(later.count, 3);
    assert.deepEqual(later.unread, ['gamma', 'delta']);
  });

  it('reads the open PRs beyond the first page', async () => {
    const calls: string[] = [];
    const reader = new WaitingChecks(async (args) => {
      calls.push(args.join(' '));
      return calls.length === 1
        ? answer({ alpha: { prs: [commit('a', 3)], next: 'invented-cursor' }, beta: { prs: [commit('b', 1)] } })
        : answer({ alpha: { prs: [commit('c', 5)] } });
    });
    assert.equal((await reader.read(['alpha', 'beta'])).count, 9);
    assert.equal(calls.length, 2);
    assert.match(calls[1]!, /after:"invented-cursor"/);
    assert.doesNotMatch(calls[1]!, /"beta"/);
  });
});

/** Two queues with an approved batch each, over the real store; `gh` answers the count the test sets. */
async function queues(
  options: {
    limit?: number;
    language?: 'en' | 'it';
    start?: number;
    first?: string[];
    briefs?: Record<string, string>;
  } = {},
) {
  const db = new DatabaseSync(':memory:');
  const store = new QueueStore(db);
  const at = { now: Date.parse('2030-01-08T09:00:00Z') };
  const github: { count: number | null; calls: number; partial?: boolean; renews?: number | null } = {
    count: options.start ?? 0,
    calls: 0,
  };
  const newReader = () =>
    new WaitingChecks(
      async () => {
        github.calls++;
        if (github.renews !== undefined)
          throw Object.assign(new Error('gh'), { stderr: 'gh: API rate limit already exceeded for user ID 1.' });
        if (github.count === null) throw new Error('invented outage');
        return waiting(github.count);
      },
      () => at.now,
      async () => github.renews ?? null,
    );
  let reader = newReader();
  const cards: StartBatchCard[] = [];
  const approved = new Set<string>();
  const started: string[] = [];
  const notes: string[] = [];
  const log: string[] = [];
  const quiet = { on: false };
  const levels: string[] = [];
  /** B-544-T01: the next write of a notice waits for `next` (it rejects: the inbox did not take it). */
  const inbox: { writes: number; next?: () => Promise<void> } = { writes: 0 };
  const nodes = [...(options.first ?? [A]), B].map(node);
  const deps = {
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
    notify: async (m: string, level: string) => {
      inbox.writes++;
      const write = inbox.next;
      inbox.next = undefined;
      if (write) await write();
      notes.push(m);
      levels.push(level);
    },
    log: (m: string) => log.push(m),
    quiet: () => quiet.on,
    timeZone: () => 'UTC',
    now: () => new Date(at.now),
    waitingChecks: async (repos: readonly string[]) =>
      github.partial ? { count: 1, oldest: null, unread: ['beta'] } : reader.read(repos),
    ...(options.limit !== undefined ? { waitingChecksLimit: options.limit } : {}),
  } as unknown as QueueSupervisorDeps;
  let supervisor = new QueueSupervisor(deps);
  /** NERV stops and starts again on the same database: nothing in memory is left. */
  const restart = () => {
    reader = newReader();
    supervisor = new QueueSupervisor(deps);
  };
  store.freeze(1, options.first ?? [A], new Date(at.now), { briefs: options.briefs ?? {} });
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
  return {
    get supervisor() {
      return supervisor;
    },
    store,
    github,
    started,
    notes,
    levels,
    inbox,
    log,
    nodes,
    tick,
    health,
    at,
    quiet,
    restart,
  };
}

const words = {
  rvHealthWorking: 'working',
  rvHealthWaiting: 'waiting',
  rvHealthWaitingSince: 'waiting since {time}',
  rvHealthIdle: 'stuck since {time}',
  rvHealthPaused: 'paused',
  rvHealthStopped: 'stopped',
  rvHealthOwner: 'needs you',
  rvHealthOwnerSince: 'needs you since {time}',
  rvHealthOwnerDay: 'needs you since {day}',
  rvHealthWaitingDay: 'waiting since {day}',
  rvHealthIdleDay: 'stuck since {day}',
};

describe('F-260-T01 the queues wait while GitHub is busy', () => {
  it('above 40 nothing starts and every queue says why on the River, from one read', async () => {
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

  it('at 40 the queues start', async () => {
    const h = await queues({ start: 40 });
    await h.tick();
    assert.deepEqual(h.started, [A, B]);
  });

  it('once held, the queues start again at 30, not as soon as the count is back at the limit', async () => {
    const h = await queues({ start: 41 });
    await h.tick();
    for (const count of [40, 31]) {
      h.github.count = count;
      await h.tick(3);
      assert.deepEqual(h.started, [], `${count} waiting`);
    }
    h.github.count = 30;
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

  it('is no alarm: hours later no queue is idle', async () => {
    const h = await queues({ start: 63 });
    for (let i = 0; i < 40; i++) await h.tick(5);
    assert.deepEqual(h.started, []);
    assert.ok(h.health().every((q) => q.state === 'waiting'));
  });

  it('after 60 minutes of one hold an info notice is written, after 2 hours one important notice, never more', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    for (let i = 0; i < 11; i++) await h.tick(5);
    assert.deepEqual(h.notes, [], '55 minutes');
    for (let i = 0; i < 12; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info'], '1 h 55 min: one for both queues');
    assert.match(h.notes[0]!, /since .*09:00.*63 checks.*oldest.*08:20/);
    // F-249-T02: as NERV's own hold of a queue (QUEUE_HOLD_STUCK_MS), work standing still for 2 hours is important.
    for (let i = 0; i < 100; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info', 'important'], 'one for both queues, never again in this hold');
    assert.match(h.notes[1]!, /since .*09:00.*GitHub is busy.*63 checks.*start again by themselves/);
  });

  it('B-544-T01: a notice the inbox could not take is written at the next pass, once', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    for (let i = 0; i < 11; i++) await h.tick(5);
    assert.equal(h.inbox.writes, 0, '55 minutes');
    h.inbox.next = () => Promise.reject(new Error('inbox is down'));
    await h.tick(5);
    await settled();
    assert.equal(h.inbox.writes, 1, 'at 60 minutes the write was tried');
    assert.deepEqual(h.notes, [], 'the inbox did not take it');
    let fail: (e: Error) => void = () => {};
    h.inbox.next = () => new Promise<void>((_, reject) => (fail = reject));
    await h.tick(5);
    assert.equal(h.inbox.writes, 2, 'the next pass writes it');
    await h.tick(5);
    assert.equal(h.inbox.writes, 2, 'a write still going is not sent again');
    fail(new Error('inbox is down'));
    await settled();
    await h.tick(5);
    assert.equal(h.inbox.writes, 3, 'it failed again: the next pass writes it');
    assert.deepEqual(h.levels, ['info']);
    for (let i = 0; i < 6; i++) await h.tick(5);
    assert.equal(h.inbox.writes, 3, 'written: no later pass repeats it');
    assert.deepEqual(h.levels, ['info']);
  });

  it('a new hold is said again, after its own 60 minutes', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    for (let i = 0; i < 13; i++) await h.tick(5);
    assert.equal(h.notes.length, 1);
    // No queue waits for 15 minutes (the owner paused both): the next hold needs its own 60 minutes.
    h.github.count = 10;
    await h.supervisor.control(1, 'pause');
    await h.supervisor.control(2, 'pause');
    await h.tick(15);
    h.github.count = 63;
    await h.supervisor.control(1, 'resume');
    await h.supervisor.control(2, 'resume'); // Its pass is the new hold's first.
    for (let i = 0; i < 11; i++) await h.tick(5);
    assert.equal(h.notes.length, 1);
    await h.tick(5);
    assert.equal(h.notes.length, 2);
  });

  it('quiet hours hold the notice; it is said after them if the hold goes on', async () => {
    const h = await queues({ start: 63, language: 'it' });
    h.quiet.on = true;
    await h.tick();
    for (let i = 0; i < 20; i++) await h.tick(5);
    assert.deepEqual(h.notes, []);
    h.quiet.on = false;
    await h.tick(5);
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /63 controlli/);
  });

  it('a hold already over 2 hours when quiet hours end is said once, as important', async () => {
    const h = await queues({ start: 63, language: 'it' });
    h.quiet.on = true;
    await h.tick();
    for (let i = 0; i < 30; i++) await h.tick(5);
    h.quiet.on = false;
    for (let i = 0; i < 5; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['important']);
    assert.match(h.notes[0]!, /GitHub è occupato.*63 controlli.*ripartono da sole/);
  });

  it('F-260-T03: at night, over 2 hours is said when a night queue should be working; the 1 hour info stays held', async () => {
    for (const covered of [true, false]) {
      const h = await queues({ start: 63 });
      h.quiet.on = true;
      // Queue 1 has an approved batch: its night is now, or began and ended before now.
      const clock = (hours: number) => {
        const d = new Date(h.at.now + hours * 3_600_000);
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      };
      h.store.setNight(1, {
        runner: 'claude',
        model: 'default',
        ...(covered ? { from: clock(-1), to: clock(8) } : { from: clock(-9), to: clock(-1) }),
      });
      await h.tick();
      for (let i = 0; i < 23; i++) await h.tick(5);
      assert.deepEqual(h.levels, [], '1 h 55 min: the info waits for quiet hours to end');
      for (let i = 0; i < 20; i++) await h.tick(5);
      assert.deepEqual(h.levels, covered ? ['important'] : [], `a night queue in its hours: ${covered}`);
      h.quiet.on = false;
      await h.tick(5);
      assert.deepEqual(h.levels, ['important'], 'once in the hold, never again in the morning');
    }
  });

  it('F-260-T03: a night queue with no confirmed batch covers nothing', async () => {
    const h = await queues({ start: 63 });
    h.quiet.on = true;
    h.store.setNight(3, { runner: 'claude', model: 'default', from: '00:00', to: '23:59' });
    await h.tick();
    for (let i = 0; i < 40; i++) await h.tick(5);
    assert.deepEqual(h.levels, []);
  });

  it('F-260-T03: a restart of NERV carries the hold on: said once, with its true start', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    for (let i = 0; i < 13; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info']);
    h.restart();
    for (let i = 0; i < 12; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info', 'important'], '2 h 5 min, half of it before the restart');
    assert.match(h.notes[1]!, /since .*09:00/);
    h.restart();
    for (let i = 0; i < 40; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info', 'important'], 'never again in this hold');
  });

  it('F-260-T03: a hold that ended while NERV was off is not carried on', async () => {
    // Off for longer than a hold may go unseen; or back at once, with GitHub free at the first pass.
    for (const off of [30, 1]) {
      const h = await queues({ start: 63 });
      await h.tick();
      for (let i = 0; i < 13; i++) await h.tick(5);
      assert.deepEqual(h.levels, ['info']);
      h.restart();
      if (off === 1) {
        h.github.count = 10;
        await h.tick(off);
        assert.deepEqual(h.started, [A, B], 'the first pass sees GitHub free and starts both');
        // Both wait to start again, at a GitHub that is busy again: a new hold.
        for (const job of ['job-1', 'job-2'])
          h.store.grants.endJob(job, 'failed', 'claude exit 1: Claude AI usage limit reached', new Date(h.at.now), {
            cause: 'quota',
            resetAt: new Date(h.at.now + 60_000).toISOString(),
          });
        h.github.count = 63;
        await h.tick(3);
      } else await h.tick(off);
      for (let i = 0; i < 11; i++) await h.tick(5);
      assert.deepEqual(h.levels, ['info'], `${off} min off: the new hold needs its own 60 minutes`);
      await h.tick(5);
      assert.deepEqual(h.levels, ['info', 'info']);
    }
  });

  it('F-260-T03: a count that misses a repository after a restart does not end the hold', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    for (let i = 0; i < 24; i++) await h.tick(5);
    assert.deepEqual(h.levels, ['info', 'important']);
    h.restart();
    h.github.partial = true;
    await h.tick(1);
    assert.deepEqual(h.started, [A, B], 'the low count lets both start');
    for (const job of ['job-1', 'job-2'])
      h.store.grants.endJob(job, 'failed', 'claude exit 1: Claude AI usage limit reached', new Date(h.at.now), {
        cause: 'quota',
        resetAt: new Date(h.at.now + 60_000).toISOString(),
      });
    h.github.partial = false;
    for (let i = 0; i < 40; i++) await h.tick(3);
    assert.deepEqual(h.levels, ['info', 'important'], 'the same hold: never said again');
  });

  it('silences its own late notices, never those of a queue that is not held', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    await h.tick(20);
    const night = (queue: number) => ({ queue, from: '07:00', to: '15:00', batch: { steps: [A] } });
    const scan = (rows: ReturnType<typeof h.health>, settings: object) =>
      scanStalls({
        now: new Date(h.at.now),
        timeZone: 'UTC',
        nodes: h.nodes,
        jobs: [],
        queueAgents: [],
        green: new Map(),
        landers: new Set(),
        landCards: new Set(),
        settings: settings as never,
        health: [],
        queues: rows,
      });
    const keys = (s: ReturnType<typeof scan>) => s.stalls.map((x) => x.key);
    const nights = { nights: [night(1), night(3)] };
    const day = '2030-01-08';
    assert.deepEqual(keys(scan([], nights)), [`night:1:${day}`, `night:3:${day}`], 'without the hold both are late');
    const held = scan(h.health(), nights);
    assert.deepEqual(keys(held), [`night:3:${day}`]);
    for (const key of ['idle', 'night:1:', 'idle:queue:1'])
      assert.ok(held.unread.includes(key), `${key} is left as it was: no "moves again" line`);
    assert.ok(!held.unread.includes('night:') && !held.unread.includes('night:3:'));
    // A queue set for a time is none of the queues the supervisor holds.
    const start = h.at.now - 2 * 3_600_000;
    assert.deepEqual(keys(scan(h.health(), { runs: [{ start }] })), [`queue:${start}`]);
    // The ready work held queues leave is no stall.
    assert.deepEqual(keys(scan(h.health(), {})), []);
  });

  it('a verify step that ends in a records-only PR starts; one that may still write code waits', async () => {
    const h = await queues({ start: 63, briefs: { [A]: `${VERIFY_BRIEF} #7 merged; confirm it` } });
    await h.tick();
    assert.deepEqual(h.started, [A]);
    const code = await queues({ start: 63, briefs: { [A]: 'verify and close: #7 names it; do whatever is not' } });
    await code.tick();
    assert.deepEqual(code.started, []);
  });

  it("a retry after a usage limit waits, a verify step's too", async () => {
    const h = await queues({ start: 0, briefs: { [A]: `${VERIFY_BRIEF} #7 merged; confirm it` } });
    await h.tick();
    assert.deepEqual(h.started, [A, B]);
    const at = (minutes: number) => new Date(h.at.now + minutes * 60_000);
    h.store.grants.endJob('job-1', 'failed', 'claude exit 1: Claude AI usage limit reached', at(0), {
      cause: 'quota',
      resetAt: at(5).toISOString(),
    });
    h.github.count = 63;
    await h.tick(6);
    assert.equal(h.started.length, 2);
    assert.match(queueHealthWait(h.health()[0]!)!, /^GitHub is busy: 63/);
    h.github.count = 0;
    await h.tick(3);
    assert.deepEqual(h.started, [A, B, A]);
  });

  it('a verify step behind a coding step is picked while GitHub is busy', async () => {
    const C = 'alpha:F-003-T01';
    const h = await queues({ start: 63, first: [A, C], briefs: { [C]: `${VERIFY_BRIEF} #8 merged; confirm it` } });
    await h.tick();
    assert.deepEqual(h.started, [C]);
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

  it("B-516-T16: while GitHub's request limit is used up the last count holds until GitHub can be read, and the line says so", async () => {
    for (const [language, line] of [
      ['en', /^GitHub is busy: 63 checks waiting, counted at 0?9:00; GitHub answers again at 0?9:55 · /],
      [
        'it',
        /^GitHub è occupato: 63 controlli in attesa, contati alle 0?9:00; GitHub risponde di nuovo alle 0?9:55 · /,
      ],
    ] as const) {
      const h = await queues({ start: 63, language });
      await h.tick();
      h.github.renews = Date.parse('2030-01-08T09:55:00Z');
      await h.tick(5);
      await h.tick(45);
      assert.deepEqual(h.started, []);
      assert.match(queueHealthWait(h.health()[0]!)!, line);
      h.github.renews = undefined;
      h.github.count = 3;
      await h.tick(6);
      assert.deepEqual(h.started, [A, B]);
    }
    const h = await queues({ start: 63 });
    await h.tick();
    h.github.renews = null;
    await h.tick(20);
    assert.match(
      queueHealthWait(h.health()[0]!)!,
      /63 checks waiting, counted at 0?9:00; GitHub's request limit is used up · /,
    );
  });

  it('B-516-T16: an outage while the request limit is used up lets no queue go before the limit renews', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    h.github.renews = Date.parse('2030-01-08T09:40:00Z');
    await h.tick(30);
    h.github.renews = undefined;
    h.github.count = null;
    await h.tick(5);
    assert.deepEqual(h.started, []);
    assert.match(queueHealthWait(h.health()[0]!)!, /counted at 0?9:00; GitHub answers again at 0?9:40/);
    await h.tick(6);
    assert.deepEqual(h.started, [A, B], 'past the renewal an outage is an outage');
    const unsaid = await queues({ start: 63 });
    await unsaid.tick();
    unsaid.github.renews = null;
    await unsaid.tick(5);
    unsaid.github.renews = undefined;
    unsaid.github.count = null;
    await unsaid.tick(50);
    assert.deepEqual(unsaid.started, []);
    await unsaid.tick(11);
    assert.deepEqual(unsaid.started, [A, B], 'an hour at most when GitHub did not say');
  });

  it('B-516-T16: the notice of a long hold says when the count is an old one', async () => {
    const h = await queues({ start: 63 });
    await h.tick();
    h.github.renews = Date.parse('2030-01-08T10:30:00Z');
    for (let i = 0; i < 13; i++) await h.tick(5);
    assert.match(h.notes[0]!, /63 checks .*counted .*09:00.*request limit.*10:30/);
    assert.doesNotMatch(h.notes[0]!, /look at the runners/);
  });

  it('the limit is a setting', async () => {
    const h = await queues({ start: 41, limit: 100 });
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
