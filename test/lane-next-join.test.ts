import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { tryRunCliCommand, type CliCommandContext } from '../src/cli-commands.ts';
import { Lanes } from '../src/lanes.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { Runtime } from '../src/runtime.ts';
import type { ActReply, OwnerAction } from '../src/runtime-api.ts';
import { makeServer } from '../src/server.ts';

/**
 * F-223-T08 across its joins: `nerv lane propose --next` through the CLI, POST /api/lanes, Runtime.proposeLane and the
 * lane store in the nervous process. Only the live work graph, the running jobs and the gate's card are invented.
 */
const posix = process.platform === 'win32' ? 'codingRepos takes POSIX paths only' : false;
const TOKEN = 't'.repeat(32);
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { stdio: 'pipe' });

const node = (repo: string, stepId: string, placement: number) =>
  ({
    id: `${repo}:${stepId}`,
    repo,
    stepId,
    parent: stepId.slice(0, 5),
    kind: 'step',
    title: `Invented ${stepId}`,
    state: 'available',
    status: 'planned',
    category: 'code',
    agentReady: null,
    ownerKind: null,
    placement,
    claim: null,
    prs: [],
    dependsOn: [],
    remainingHours: 1,
    agentHours: 1,
  }) as unknown as WorkGraphNode;

const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: none';
const STEPS = ['F-001-T01', 'F-001-T02', 'F-001-T03', 'F-001-T04'];
/** The Workshop order: T03, T01, T04, T02; a step of a repository outside codingRepos comes first. */
const NODES = [
  node('outside', 'F-009-T01', 0),
  node('alpha', 'F-001-T03', 1),
  node('alpha', 'F-001-T01', 2),
  node('alpha', 'F-001-T04', 3),
  node('alpha', 'F-001-T02', 4),
];

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-lane-next-'));
  const [origin, seed, local, home] = ['alpha.git', 'seed', 'alpha', 'home'].map((d) => join(root, d)) as [
    string,
    string,
    string,
    string,
  ];
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  mkdirSync(join(seed, 'docs/work/tasks'), { recursive: true });
  for (const step of STEPS)
    writeFileSync(join(seed, `docs/work/tasks/${step}.json`), JSON.stringify({ id: step, title: `Invented ${step}` }));
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'steps');
  git(seed, 'push', '-q', origin, 'main');
  execFileSync('git', ['clone', '-q', origin, local]);
  mkdirSync(home);
  writeFileSync(join(home, 'token'), TOKEN, { mode: 0o600 });
  const database = join(home, 'nerv.sqlite');
  const config = (port: number) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        timeZone: 'UTC',
        port,
        codingRepos: [{ id: 'alpha', localPath: local, defaultBranch: 'main' }],
      }),
    );
  config(9);
  const runtime = new Runtime(database, undefined, home);
  const server = makeServer(runtime, TOKEN);
  const cards: OwnerAction[] = [];
  const world = {
    ready: true,
    nodes: NODES,
    running: [] as string[],
    carded: true,
    /** F-223-T11: the steps an open PR names by its title or branch, as the queue's freeze reads them. */
    openPrs: new Map<string, number>(),
  };
  Object.assign(runtime, {
    openPrSteps: async () => world.openPrs,
    liveIndexGraph: async () =>
      world.ready
        ? { state: 'ready', graph: { nodes: world.nodes } }
        : { state: 'offline', screen: null, reason: 'invented' },
    codingJobList: async () => world.running.map((stepId) => ({ state: 'running', repoId: 'alpha', stepId })),
    act: async (action: OwnerAction) => {
      cards.push(action);
      if (!world.carded) return { outcome: 'reject', reason: 'invented' } as unknown as ActReply;
      return { outcome: 'approval', approvalId: 'invented' } as unknown as ActReply;
    },
  });
  await runtime.ready();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  config(port);
  const post = async (body: object) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/lanes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { error?: string; steps?: string[] } };
  };
  const lanes = () => {
    const db = new DatabaseSync(database, { timeout: 5000 });
    try {
      return new Lanes(db).list().map((l) => l.refs.map((r) => `${r.repo}:${r.step}`));
    } finally {
      db.close();
    }
  };
  const revokeAll = () => {
    const db = new DatabaseSync(database, { timeout: 5000 });
    const all = new Lanes(db);
    for (const lane of all.list()) all.revoke(lane.id);
    db.close();
  };
  const cli = async (...args: string[]) => {
    const said: string[] = [];
    const log = console.log;
    console.log = (line: string) => void said.push(line);
    try {
      await tryRunCliCommand('lane', ['propose', ...args], home, {} as CliCommandContext);
    } finally {
      console.log = log;
    }
    return said.join('\n');
  };
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { runtime, world, cards, post, lanes, revokeAll, cli, close };
}

const next = (count: number) => ({ next: { count, category: 'code' }, model: 'sonnet', capUsd: 1 });

describe('F-223-T08 lane propose --next across its joins', { skip: posix }, () => {
  it('the CLI prints the steps in Workshop order, and the lane and its card hold exactly those', async () => {
    const t = await setup();
    try {
      const said = await t.cli('--next', '2', '--category', 'code', '--model', 'sonnet', '--cap-usd', '1');
      const steps = ['alpha:F-001-T03', 'alpha:F-001-T01'];
      assert.ok(said.startsWith(`Steps frozen in Workshop order:\n${steps.join('\n')}\n`), said);
      assert.deepEqual(t.lanes(), [steps]);
      assert.deepEqual((t.cards[0]!.args as { steps: string[] }).steps, steps);
      // A later order changes nothing in the frozen lane.
      t.world.nodes = [...NODES].reverse().map((n, i) => ({ ...n, placement: i }));
      assert.deepEqual(t.lanes(), [steps]);
    } finally {
      await t.close();
    }
  });

  it('a step a running job, a queue batch or another lane holds is not frozen again', async () => {
    const t = await setup();
    try {
      t.world.running = ['F-001-T03'];
      t.runtime.queues().freeze(1, ['alpha:F-001-T01']);
      // Done in its queue, its PR not open yet: still not free (B-445).
      t.runtime.queues().progress(1, 'alpha:F-001-T01', { state: 'done' });
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T04']);
      assert.deepEqual((await t.post(next(3))).body.steps, ['alpha:F-001-T02']);
      const none = await t.post(next(1));
      assert.equal(none.status, 400);
      assert.match(none.body.error!, /No code step is ready/);
      assert.equal(t.cards.length, 2);
    } finally {
      await t.close();
    }
  });

  it('F-223-T11: a step an open PR names only in its title is not frozen, as a queue freeze leaves it out', async () => {
    const t = await setup();
    try {
      t.world.openPrs = new Map([['alpha:F-001-T03', 5]]);
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T01']);
    } finally {
      await t.close();
    }
  });

  it('a step done in an earlier batch of a queue is held for a week, unless its PR closed unmerged', async () => {
    const t = await setup();
    try {
      const q = t.runtime.queues();
      const batchOf = (steps: string[], pr: number | null, at: Date) => {
        q.freeze(1, steps, at);
        for (const step of steps) q.progress(1, step, { state: 'done', pr }, at);
        q.sweep(1, 'done', 'nothing to close', at);
        q.report(1, REPORT, at);
      };
      const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
      batchOf(['alpha:F-001-T04'], null, daysAgo(8));
      batchOf(['alpha:F-001-T03'], null, daysAgo(1));
      batchOf(['alpha:F-001-T01'], 7, daysAgo(1));
      batchOf(['alpha:F-001-T02'], null, new Date());
      t.world.nodes = NODES.map((n) =>
        n.id === 'alpha:F-001-T01' ? { ...n, prs: [{ number: 7, state: 'closed', ci: null }] } : n,
      );
      assert.deepEqual((await t.post(next(4))).body.steps, ['alpha:F-001-T01', 'alpha:F-001-T04']);
    } finally {
      await t.close();
    }
  });

  it('a skipped step is held while nothing changed for it, and free again after a change', async () => {
    const t = await setup();
    try {
      const q = t.runtime.queues();
      q.freeze(1, ['alpha:F-001-T03']);
      q.progress(1, 'alpha:F-001-T03', { state: 'skipped', note: 'waits for the owner' }, new Date(), NODES);
      q.setControl(1, 'stopped');
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T01']);
      t.world.nodes = NODES.map((n) => (n.id === 'alpha:F-001-T03' ? { ...n, title: 'Answered' } : n));
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T03']);
    } finally {
      await t.close();
    }
  });

  it('a step drafted for a night is held', async () => {
    const t = await setup();
    try {
      const q = t.runtime.queues();
      q.setNight(2, { runner: 'claude', model: null, from: '23:00', to: '06:00' });
      q.addDraft(2, 'alpha:F-001-T03');
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T01']);
    } finally {
      await t.close();
    }
  });

  it('two proposals at the same moment never freeze the same step', async () => {
    const t = await setup();
    try {
      const both = await Promise.all([t.post(next(1)), t.post(next(1))]);
      assert.deepEqual(both.flatMap((r) => r.body.steps ?? []).sort(), ['alpha:F-001-T01', 'alpha:F-001-T03']);
    } finally {
      await t.close();
    }
  });

  it('a lane that got no card or was revoked holds nothing: its steps are proposed again', async () => {
    const t = await setup();
    try {
      t.world.carded = false;
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T03']);
      t.world.carded = true;
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T03']);
      t.revokeAll();
      assert.deepEqual((await t.post(next(1))).body.steps, ['alpha:F-001-T03']);
    } finally {
      await t.close();
    }
  });

  it('a bad count, steps with --next, an unread graph and an unknown repository are refused; no lane is made', async () => {
    const t = await setup();
    try {
      for (const [body, why] of [
        [next(0), /whole number/],
        [next(31), /at most 30|1 to 30/],
        [{ ...next(1), refs: ['alpha:F-001-T01'] }, /refs .*or next/],
        [
          { next: { count: 1, category: 'code', repo: 'outside' }, model: 'sonnet', capUsd: 1 },
          /No code step is ready/,
        ],
      ] as const) {
        const r = await t.post(body);
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.match(r.body.error!, why);
      }
      t.world.ready = false;
      assert.match((await t.post(next(1))).body.error!, /live work graph is not available/);
      assert.deepEqual(t.lanes(), []);
      assert.deepEqual(t.cards, []);
    } finally {
      await t.close();
    }
  });

  it('--category or --repo without --next is refused, not ignored', async () => {
    const t = await setup();
    try {
      for (const flag of [
        ['--category', 'code'],
        ['--repo', 'alpha'],
      ])
        await assert.rejects(
          t.cli('alpha:F-001-T01', ...flag, '--model', 'sonnet', '--cap-usd', '1'),
          /^Error: Usage:/,
        );
      assert.deepEqual(t.lanes(), []);
    } finally {
      await t.close();
    }
  });
});
