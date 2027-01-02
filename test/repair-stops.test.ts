// F-256-T13: the owner's two switches reach a repair that runs: `autoRepair: false` and the pause of its queue. A step of
// the backlog runs to its end when its queue is paused, as before. And what a repair pushes is neutral. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { approveStartBatch } from '../src/queue-start.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { checkRepairText } from '../src/repair-push.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { at, keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';

/** A queue whose job for `id` runs; `stops` are the queues whose job was told to end. */
async function running(id: string, db = new DatabaseSync(':memory:')) {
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

test('B-651-T03: a running repair stops once Dependabot has its package; its step says so, and is no try', async () => {
  const db = new DatabaseSync(':memory:');
  type Said = Awaited<ReturnType<NonNullable<Parameters<typeof keeperWorld>[0]>['evidence'] & object>>;
  let said: Said = { text: 'Update oven to 11.0.25.\nUpdate lamp to 2.1.0.', delicate: true };
  const s = keeperWorld({ evidence: async () => said }, db);
  s.look('alpha', 'security-alerts', [one('Security alerts are open.', 'alerts')]);
  await s.tick(NIGHT);
  const w = await running('alpha:K-001-T01', db);
  // Another package's pull request changes nothing for it; one for a part of it does.
  said = { ...said, prs: [{ number: 11, name: 'oven-door' }] } as Said;
  await s.tick('2030-03-10T01:10:00Z');
  await w.supervisor.tick();
  assert.deepEqual(w.stops, []);
  said = { text: 'Update lamp to 2.1.0.', delicate: true, prs: [{ number: 12, name: 'oven' }] } as Said;
  await s.tick('2030-03-10T01:20:00Z');
  await w.supervisor.tick();
  assert.deepEqual(w.stops, [1]);
  w.queues.grants.endJob('job-1', 'failed', 'cancelled: stopped', new Date(), { cause: 'cancelled' });
  await w.supervisor.tick();
  const step = db.prepare("SELECT state,note FROM queue_steps WHERE step='alpha:K-001-T01'").get()!;
  assert.equal(step['state'], 'skipped');
  assert.match(String(step['note']), /Dependabot.*#12/);
  await s.tick('2030-03-10T03:00:00Z');
  const [repair] = s.round.repairs.repairs();
  assert.deepEqual([repair!.state, repair!.misses], ['open', 0]);
  assert.deepEqual(
    s.round.repairs.nodes(['alpha'], 3, at('2030-03-10T03:00:00Z')).map((n) => n.id),
    ['alpha:K-001-T02'],
  );
  assert.doesNotMatch(s.round.repairs.note('alpha:K-001-T02')!, /oven/);
});

test('a step of the backlog is left to its end by both', async () => {
  const w = await running('alpha:F-001-T01');
  w.settings.autoRepair = false;
  w.queues.setControl(1, 'paused');
  await w.supervisor.tick();
  assert.deepEqual(w.stops, []);
});

test('only a repair that can touch a weakness is checked, and then all that others would read of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-repair-push-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (message: string, file: string, words: string) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), words);
    git('add', '-A');
    git('-c', 'user.name=One', '-c', 'user.email=one@example.com', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const H = (h: number) => new Date(Date.parse(NIGHT) + h * 3_600_000).toISOString();
  /** A repair of `kind` whose job is done, and the push of its branch. */
  const repair = async (kind: 'main-ci' | 'rules-open' | 'security-alerts' | 'idle-prs', evidence: object = {}) => {
    const s = keeperWorld({ evidence: async () => ({ text: 'Its end: exit 1.', ...evidence }) });
    const found = [one('It is wrong.', kind === 'idle-prs' ? '#7' : 'x')];
    s.look('alpha', kind, found);
    await s.tick(NIGHT);
    const { id } = s.offered()[0]!;
    const note = s.round.repairs.note(id)!;
    s.work(id, { state: 'done' }, H(1));
    const branch = 'coding/k-001-t01-0a1b2c3d';
    const push = (head: string, more = {}) =>
      checkRepairText(
        s.db,
        { worktreePath: dir, branch, baseBranch: 'main', title: 'Update lodash', body: 'Newer.', head, ...more },
        at(H(1)),
      );
    return { s, push, note, found };
  };
  try {
    git('init', '-q');
    const base = commit('start', 'docs/record.md', 'Security is written here since long ago.\n');
    git('update-ref', 'refs/remotes/origin/main', base);
    const from = (message: string, file: string, words: string) => {
      git('reset', '-q', '--hard', base);
      return commit(message, file, words);
    };
    const clean = from('Update lodash to 4.17.21', 'package.json', '{}\n');
    const review = from('docs: the security review of March', 'docs/reviews/security/march.md', '# Security review\n');
    // Honest work whose finding has nothing to do with a weakness says what it says.
    const honest = await repair('rules-open');
    honest.push(review);
    assert.doesNotMatch(honest.note, /NERV checks/);
    for (const kind of ['main-ci', 'security-alerts'] as const) {
      const r = await repair(kind);
      assert.match(r.note, /NERV checks/, 'the job is told before');
      r.push(clean);
      for (const [head, more] of [
        [clean, { title: 'Fix a vulnerability' }],
        [clean, { body: 'Closes CVE-2030-12345.' }],
        [from('Close a security hole', 'a.txt', 'x\n'), {}],
        [from('fix: login', 'src/login.ts', '// an exploit is public\n'), {}],
        [from('fix: login', 'test/login.test.ts', "test('the vulnerability of the login is closed')\n"), {}],
        [from('fix: x', 'CHANGELOG.md', 'Closes a security hole\n'), {}],
        [from('fix: x', 'src/security-hole.ts', 'x\n'), {}],
      ] as const)
        assert.throws(() => r.push(head, more), /Nothing was pushed/);
    }
    const [marked, plain] = [await repair('idle-prs', { delicate: true }), await repair('idle-prs')];
    assert.throws(() => marked.push(review), /Nothing was pushed/);
    plain.push(review);
    // The owner is asked once, with the reason; no second job, and nothing is counted as repaired.
    const { s, push, found } = await repair('main-ci');
    assert.throws(() => push(from('fix: login', 'src/login.ts', '// an exploit is public\n')), /src\/login\.ts/);
    assert.throws(() => push(clean, { title: 'An exploit' }), /Nothing was pushed/);
    for (let h = 2; h < 100; h += 7) {
      s.look('alpha', 'main-ci', h % 2 ? found : [one('Other words.')], H(h));
      await s.tick(H(h));
    }
    const [o] = s.outcome();
    assert.deepEqual([o!.outcome, s.offered(), s.told.length], ['owner', [], 1]);
    assert.match(s.told[0]!, /src\/login\.ts/);
    assert.match(s.told[0]!, /coding\/k-001-t01-0a1b2c3d/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a step of the backlog, and a repair nobody knows', () => {
  const db = new DatabaseSync(':memory:');
  const args = { worktreePath: '/nowhere', baseBranch: 'main', title: 'A security review', head: 'a'.repeat(40) };
  checkRepairText(db, { ...args, branch: 'coding/f-001-t01-0a1b2c3d' }, at(NIGHT));
  assert.throws(() => checkRepairText(db, { ...args, branch: 'coding/k-009-t01-0a1b2c3d' }, at(NIGHT)));
});
