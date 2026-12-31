// The world of the closing sweep's PR tests (test/queue-sweep-pr.test.ts, test/queue-sweep-pr-records.test.ts): a real
// Store (gate, Ledger, executor, queue tables), the QueueSupervisor wired to it as the service wires it over RPC, a bare
// origin, a stand-in gh and a fake PR opener. Invented steps and repositories; no GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'node:test';
import { CodingJobs } from '../../src/coding-job-runner.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../../src/queue-runs.ts';
import { QueueSupervisor } from '../../src/queue-supervisor.ts';
import type { StepEvidence } from '../../src/queue-sweep.ts';
import { Store } from '../../src/store.ts';

export const A = 'alpha:F-001-T01';
export const B = 'alpha:F-001-T02';
export const OPEN_SIBLING = 'alpha:F-001-T99';
export const file = (step: string) => `docs/work/tasks/${step.split(':')[1]}.json`;
export const HOUR = 60 * 60_000;

/** The last line of a step whose record says that nothing is left to look at. */
export const DONE = '2030-01-07, implemented: tests failing first, now green. Nothing is left to check.';

export type Task = Record<string, unknown> & {
  status: string;
  acceptance: string[];
  prs: { pr: number; note?: string }[];
};
export const task = (step: string, extra: Partial<Task> = {}): Task => ({
  version: 1,
  id: step.split(':')[1],
  title: 'Invented step',
  status: 'implemented',
  acceptance: ['It works.', DONE],
  effort: { size: 'small', agentHours: 1 },
  category: 'code',
  prs: [{ pr: 7, note: 'implemented' }],
  ...extra,
});

const run = (extra = {}) => ({
  databaseId: 9,
  workflowName: 'CI',
  status: 'completed',
  conclusion: 'success',
  attempt: 1,
  event: 'push',
  headBranch: 'main',
  ...extra,
});
export const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: [run()],
};
export const open: StepEvidence = { ...merged, pr: { state: 'OPEN', mergeCommit: null }, runs: null };

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const dirs: string[] = [];
const stores: Store[] = [];
/** The folders of a test that are not the world's own, removed after it with the world's. */
export const scratch = (dir: string): void => void dirs.push(dir);
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface OpenPr {
  number: number;
  isDraft?: boolean;
  isCrossRepository?: boolean;
  files?: { path: string }[];
  changedFiles?: number;
  headRefName: string;
}

export function world(options: { tasks?: Record<string, Task | string>; evidence?: Map<string, StepEvidence> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-sweep-pr-'));
  dirs.push(root);
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const repo = join(root, 'alpha');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  writeFileSync(join(repo, 'a.txt'), '1\n');
  // F-185-T47: a record's last open step is not closed by the sweep, so F-001 keeps one that is still planned.
  const tasks = {
    [OPEN_SIBLING]: task(OPEN_SIBLING, { status: 'planned', prs: [] }),
    ...(options.tasks ?? { [A]: task(A), [B]: task(B, { prs: [{ pr: 8 }] }) }),
  };
  for (const [step, t] of Object.entries(tasks))
    writeFileSync(join(repo, file(step)), typeof t === 'string' ? t : JSON.stringify(t, null, 2) + '\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async () => {
      throw new Error('no agent in this test');
    },
    notify: () => {},
  });
  // The stand-in gh: the open PRs of voidbrain/alpha, and those of one branch in any state.
  const prs: OpenPr[] = [];
  const closed: OpenPr[] = [];
  let down = false;
  const asked: string[][] = [];
  store.sweepGh = async (args: string[]) => {
    asked.push(args);
    if (down) throw new Error('no answer');
    assert.deepEqual([args[0], args[1], args[args.indexOf('--repo') + 1]], ['pr', 'list', 'voidbrain/alpha']);
    const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
    return JSON.stringify(head ? [...prs, ...closed].filter((p) => p.headRefName === head) : prs);
  };
  const opened: { branch: string; title: string; body: string }[] = [];
  let failing: string | null = null;
  store.codingPrOpener = (o) => {
    if (failing) throw new Error(failing);
    opened.push({ branch: o.branch, title: o.title, body: o.body });
    prs.push({ number: 100 + opened.length, headRefName: o.branch });
    return `https://github.com/voidbrain/alpha/pull/${100 + opened.length}`;
  };
  const evidence =
    options.evidence ??
    new Map([
      [A, merged],
      [B, merged],
    ]);
  let now = new Date('2030-01-08T10:00:00Z');
  const said: string[] = [];
  const calls: Promise<unknown>[] = [];
  const newSupervisor = () =>
    new QueueSupervisor({
      db: store.db,
      settings: () => ({ queues: 1 }),
      nodes: async () =>
        [A, B].map((id) => ({
          id,
          repo: 'alpha',
          stepId: id.split(':')[1],
          state: 'verification',
        })) as unknown as WorkGraphNode[],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async () => {
        throw new Error('no card in this test');
      },
      startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
      timeZone: () => 'UTC',
      sweepEvidence: () => evidence,
      notify: (message) => void said.push(message),
      openSweepPr: (r: string) => {
        const p = store.openSweepPr(r, now);
        calls.push(p);
        return p;
      },
      now: () => now,
    });
  let supervisor = newSupervisor();
  const q = store.queues();
  /** One pass, and what it asked the nervous side for. */
  const pass = async () => {
    await supervisor.tick();
    await Promise.allSettled(calls.splice(0));
    await supervisor.tick();
    await Promise.allSettled(calls.splice(0));
  };
  return {
    root,
    repo,
    store,
    q,
    evidence,
    prs,
    closed,
    asked,
    opened,
    said,
    pass,
    restart: () => {
      supervisor = newSupervisor();
    },
    ghDown: (v: boolean) => {
      down = v;
    },
    openerFails: (why: string | null) => {
      failing = why;
    },
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    /** A batch of these done steps, each with its PR, frozen and finished at the clock. */
    finish: (steps: Record<string, number | null>) => {
      q.freeze(1, Object.keys(steps), new Date(now.getTime() - HOUR));
      for (const [step, pr] of Object.entries(steps))
        q.progress(1, step, { state: 'done', ...(pr ? { pr } : {}) }, now);
    },
    branches: () =>
      git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')
        .trim()
        .split('\n')
        .filter((b) => b !== 'main'),
    at: (branch: string, step: string) => JSON.parse(git(origin, 'show', `${branch}:${file(step)}`)) as Task,
    changed: (branch: string) => git(origin, 'diff', '--name-only', 'main', branch).trim().split('\n').sort(),
    pushMain: (path: string, text: string) => {
      const other = mkdtempSync(join(root, 'other-'));
      execFileSync('git', ['clone', '-q', origin, other]);
      writeFileSync(join(other, path), text);
      git(other, 'add', '.');
      git(other, 'commit', '-qm', 'b');
      git(other, 'push', '-q', 'origin', 'main');
    },
    pushes: () =>
      store.db
        .prepare(
          "SELECT a.decision, a.source, x.args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'coding.push_pr'",
        )
        .all() as { decision: string | null; source: string | null; args: string }[],
  };
}
