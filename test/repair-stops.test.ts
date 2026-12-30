// F-256-T13: the owner's two switches reach a repair that runs: `autoRepair: false` and the pause of its queue. A step of
// the backlog runs to its end when its queue is paused, as before. And what a repair pushes is neutral. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pushFlags } from '../src/coding-job-push.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { approveStartBatch } from '../src/queue-start.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';

/** A queue whose job for `id` runs; `stops` are the queues whose job was told to end. */
async function running(id: string) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  const settings = { queues: 1, autoRepair: true };
  const stops: number[] = [];
  let card: Record<string, unknown> = {};
  let decision: string | null = null;
  const [repo, stepId] = id.split(':');
  const node = {
    ...{ id, repo, stepId, kind: 'step', title: 'Invented', state: 'available', status: 'planned' },
    ...{ remainingHours: 1, dependsOn: [], category: 'code', runner: null, placement: null },
  } as unknown as WorkGraphNode;
  const deps: QueueSupervisorDeps = {
    db,
    settings: () => settings,
    limits: () => settings,
    nodes: async () => [node],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => ({ decision, expires: '2099-01-01T00:00:00.000Z' }),
    act: async (a) => {
      card = a.args;
      return { approvalId: 'ap-1', outcome: 'approval', reason: 'invented' };
    },
    startStep: async (p) => {
      const claim = queues.grants.claimJob({ ...p, runner: 'claude', model: 'default', round: 1 });
      queues.grants.setJobId(claim, 'job-1');
      return { state: 'running', jobId: 'job-1' };
    },
    stopJob: async (queue) => {
      stops.push(queue);
      queues.grants.markStopped('job-1', new Date());
      return { jobId: 'job-1' };
    },
    cancelCard: async () => undefined,
    notify: () => undefined,
    timeZone: () => 'UTC',
    branchPrs: async () => [],
  };
  const supervisor = new QueueSupervisor(deps);
  queues.freeze(1, [id]);
  await supervisor.tick();
  approveStartBatch({ grants: queues.grants, queues, count: 1 }, card, 'ap-1');
  decision = 'approve';
  await supervisor.tick();
  assert.equal(queues.grants.running(1)?.jobId, 'job-1', `${id} runs`);
  await supervisor.tick();
  assert.deepEqual(stops, [], 'nothing stops it while it is wanted');
  return { supervisor, queues, settings, stops };
}

test('a running repair stops once when the repairs are switched off, or its queue is paused', async () => {
  for (const end of ['off', 'pause'] as const) {
    const w = await running('alpha:K-001-T01');
    if (end === 'off') w.settings.autoRepair = false;
    else w.queues.setControl(1, 'paused');
    await w.supervisor.tick();
    await w.supervisor.tick();
    assert.deepEqual(w.stops, [1], end);
  }
});

test('a step of the backlog is left to its end by both', async () => {
  const w = await running('alpha:F-001-T01');
  w.settings.autoRepair = false;
  w.queues.setControl(1, 'paused');
  await w.supervisor.tick();
  assert.deepEqual(w.stops, []);
});

test('a push of a repair is refused when its texts, its commits or its records are not neutral', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-repair-push-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (message: string, record: string) => {
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'record.md'), record);
    git('add', '-A');
    git('-c', 'user.name=One', '-c', 'user.email=one@example.com', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    const base = commit('start', 'Security is written here since long ago.\n');
    git('update-ref', 'refs/remotes/origin/main', base);
    const push = (head: string, more = {}, branch = 'coding/k-001-t01-0a1b2c3d') =>
      pushFlags({ worktreePath: dir, branch, baseBranch: 'main', title: 'Update lodash', head, ...more });
    const clean = commit('Update lodash to 4.17.21', 'Security is written here since long ago.\nUpdated.\n');
    assert.deepEqual(push(clean, { body: 'Newer version.' }), { body: 'Newer version.' });
    assert.throws(() => push(clean, { title: 'Fix a vulnerability' }), /^Error: Nothing was pushed/);
    assert.throws(() => push(clean, { body: 'Closes CVE-2030-12345.' }), /Nothing was pushed/);
    const told = commit('Close a security hole', 'Updated.\n');
    assert.throws(() => push(told), /Nothing was pushed/);
    git('reset', '-q', '--hard', clean);
    const recorded = commit('Update the record', 'Updated.\nIt was exploitable.\n');
    assert.throws(() => push(recorded), /Nothing was pushed/);
    // A step of the backlog says what it says.
    assert.deepEqual(push(told, {}, 'coding/f-001-t01-0a1b2c3d'), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
