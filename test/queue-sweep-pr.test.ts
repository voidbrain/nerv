// F-185-T39 (owner 2026-12-19, F-185-T38: "NERV opens … the closing sweep's records-only PR by itself, with no approval
// card"): a batch NERV closed, and a step whose PR merged later, is closed in the records by one PR per repository.
// Across the join: a real Store (gate, Ledger, executor, queue tables), the QueueSupervisor wired to it as the service
// wires it over RPC, a bare origin, a stand-in gh and a fake PR opener. Invented steps and repositories; no GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { approvedPushes } from '../src/auto-land.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import type { StepEvidence } from '../src/queue-sweep.ts';
import { Store } from '../src/store.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const OPEN_SIBLING = 'alpha:F-001-T99';
const file = (step: string) => `docs/work/tasks/${step.split(':')[1]}.json`;
const HOUR = 60 * 60_000;

/** The last line of a step whose record says that nothing is left to look at. */
const DONE = '2030-01-07, implemented: tests failing first, now green. Nothing is left to check.';

type Task = Record<string, unknown> & { status: string; acceptance: string[]; prs: { pr: number; note?: string }[] };
const task = (step: string, extra: Partial<Task> = {}): Task => ({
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
const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: [run()],
};
const open: StepEvidence = { ...merged, pr: { state: 'OPEN', mergeCommit: null }, runs: null };

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface OpenPr {
  number: number;
  isDraft?: boolean;
  isCrossRepository?: boolean;
  headRefName: string;
}

function world(options: { tasks?: Record<string, Task | string>; evidence?: Map<string, StepEvidence> } = {}) {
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

const win = process.platform === 'win32';
describe('F-185-T39 NERV opens the closing sweep’s records-only PR', { skip: win }, () => {
  it('a batch with steps to close opens one PR that changes only their task files, and the sweep names it', async () => {
    const w = world();
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.equal(w.opened.length, 1);
    const [branch] = w.branches();
    assert.match(branch!, /^sweep\/[0-9a-f]{8}$/);
    assert.deepEqual(w.changed(branch!), [file(A), file(B)]);
    const closed = w.at(branch!, A);
    assert.equal(closed.status, 'closed');
    assert.equal(
      closed.acceptance.at(-1),
      '2030-01-08, closed by NERV (closing sweep): #7 merged; CI on main passed on the first attempt',
    );
    assert.deepEqual(closed.effort, { size: 'small', agentHours: 0 });
    // The PR is named in each step it closes, as the check on pull requests asks.
    assert.deepEqual(
      [A, B].map((s) => w.at(branch!, s).prs.map((p) => p.pr)),
      [
        [7, 101],
        [8, 101],
      ],
    );
    assert.match(w.opened[0]!.title, /2 steps/);
    assert.match(w.opened[0]!.body, /F-001-T01[^\n]*#7[\s\S]*F-001-T02[^\n]*#8/);
    const closing = w.q.closing(1, 1)!;
    assert.equal(closing.sweep, 'done');
    assert.match(closing.note!, /#101.*F-001-T01.*F-001-T02/);
  });

  it('goes through the gate and the Ledger as a job’s PR does, with the owner’s decision as its source and no card left waiting', async () => {
    const w = world();
    w.finish({ [A]: 7 });
    await w.pass();
    const pushes = w.pushes();
    assert.deepEqual(
      pushes.map((p) => [p.decision, p.source]),
      [['approve', 'decision:closing-sweep-pr']],
    );
    const args = JSON.parse(pushes[0]!.args) as { head: string; baseBranch: string };
    assert.match(args.head, /^[0-9a-f]{40}$/, 'the commit is bound');
    assert.equal(args.baseBranch, 'main');
  });

  it('is never a merge: automatic landing does not take it for a PR the owner approved', async () => {
    const w = world();
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.opened.length, 1);
    assert.deepEqual(approvedPushes(w.store.db), []);
  });

  it('with nothing to close no PR opens and gh is not asked', async () => {
    const w = world({ evidence: new Map([[A, open]]) });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.q.closing(1, 1)!.note, 'sweep: nothing to close');
    assert.deepEqual([w.opened.length, w.asked.length, w.pushes().length], [0, 0, 0]);
  });

  it('opens nothing twice for a batch: not in later passes, after a restart, or when its PR was closed unmerged', async () => {
    const w = world();
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    w.later(2 * HOUR);
    await w.pass();
    w.restart();
    w.closed.push(...w.prs.splice(0));
    w.later(2 * HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1);
    assert.equal(w.pushes().length, 1);
  });

  it('a step whose PR merged after its batch closed goes in the next PR, once no other sweep PR is open', async () => {
    const w = world({
      evidence: new Map([
        [A, merged],
        [B, open],
      ]),
    });
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    w.evidence.set(B, merged);
    w.later(HOUR);
    await w.pass();
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1, 'one sweep PR per repository at a time');
    w.closed.push(...w.prs.splice(0));
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 2);
    const second = w.branches().find((b) => b === w.opened[1]!.branch)!;
    assert.deepEqual(w.changed(second), [file(B)]);
  });

  it('waits while the repository is at its limit of open PRs, has too many drafts, or gh does not answer', async () => {
    const w = world();
    const many = (n: number, isDraft = false) =>
      Array.from({ length: n }, (_, i) => ({ number: i + 21, isDraft, headRefName: `coding/x-${i}` }));
    w.prs.push(...many(10));
    w.finish({ [A]: 7 });
    await w.pass();
    assert.deepEqual([w.opened.length, w.pushes().length, w.branches().length], [0, 0, 0]);
    w.prs.splice(0, w.prs.length, ...many(10, true));
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 0, 'ten drafts');
    w.prs.splice(0);
    w.ghDown(true);
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 0, 'unread');
    w.ghDown(false);
    w.prs.push(...many(9));
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1, 'under the limit it opens');
  });

  it('another sweep’s open PR holds it: the coordinator’s own closing PR too', async () => {
    const w = world();
    w.prs.push({ number: 5, headRefName: 'bot/close-steps-2030-01-08' });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.opened.length, 0);
  });

  it('closes a step only as main has it now: what is not implemented there, or asks for a person, stays', async () => {
    const steps: Record<string, Task | string> = {};
    const left: Record<string, Partial<Task>> = {
      planned: { status: 'planned' },
      closed: { status: 'closed' },
      owner: { category: 'owner-check' },
      look: { acceptance: ['A visual check of the page.'] },
      question: { acceptance: ['Owner decides: the blue one or the red one?'] },
      kept: { acceptance: ['2030-01-07, kept implemented. Left: see it on the live service.'] },
      hours: { effort: { ownerHours: 0.5, agentHours: 0 } },
      other: { id: 'F-009-T09' },
    };
    const id = (i: number) => `alpha:F-002-T0${i + 1}`;
    Object.values(left).forEach((extra, i) => (steps[id(i)] = task(id(i), extra)));
    const broken = id(Object.keys(left).length);
    steps[broken] = '{ not json';
    const w = world({
      tasks: { ...steps, [A]: task(A) },
      evidence: new Map([A, ...Object.keys(steps)].map((s) => [s, merged])),
    });
    w.finish(Object.fromEntries([A, ...Object.keys(steps)].map((s) => [s, 7])));
    await w.pass();
    assert.equal(w.opened.length, 1);
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    assert.match(w.q.closing(1, 1)!.note!, /left open.*F-002-T01.*planned/);
  });

  it('closes only a step whose last dated line says that nothing is left to check, in those words', async () => {
    const said: Record<string, string[]> = {
      silent: ['It works.', '2030-01-07, implemented: tests failing first, now green.'],
      undated: ['It works.', 'Nothing is left to check.'],
      older: ['It works.', DONE, '2030-01-08: the second window is still to do.'],
      // Words a list of warnings missed on real records.
      later: ['It works.', '2030-01-07, implemented. The copy is still to do.'],
      read: ['It works.', '2030-01-07, implemented. Still to read after some days.'],
      not: [
        'It works.',
        '2030-01-07, implemented. Not done, left open: the third case. Nothing else is left to check.',
      ],
      both: ['It works.', '2030-01-07, implemented. Left: a look on the live service. Nothing is left to check.'],
      earlier: ['A visual check of the page.', DONE],
      negated: ['It works.', '2030-01-07, implemented. Nobody says yet that nothing is left to check.'],
    };
    const id = (i: number) => `alpha:F-003-T0${i + 1}`;
    const steps = Object.fromEntries(Object.values(said).map((acceptance, i) => [id(i), task(id(i), { acceptance })]));
    const w = world({
      tasks: { ...steps, [A]: task(A) },
      evidence: new Map([A, ...Object.keys(steps)].map((s) => [s, merged])),
    });
    w.finish(Object.fromEntries([A, ...Object.keys(steps)].map((s) => [s, 7])));
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
  });

  it('leaves a step whose record on main does not name the merged PR', async () => {
    const w = world({ tasks: { [A]: task(A), [B]: task(B, { prs: [{ pr: 9 }] }) } });
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    assert.match(w.q.closing(1, 1)!.note!, /left open.*F-001-T02 \(.*#8/);
  });

  it('F-185-T47 leaves the last open step of a record to a reader, and of two that would close it together one waits', async () => {
    const closedSibling = { [OPEN_SIBLING]: task(OPEN_SIBLING, { status: 'closed', prs: [] }) };
    const last = world({ tasks: { ...closedSibling, [A]: task(A) } });
    last.finish({ [A]: 7 });
    await last.pass();
    assert.deepEqual([last.opened.length, last.branches().length], [0, 0]);
    assert.match(last.q.closing(1, 1)!.note!, /left open.*F-001-T01.*the last open step of its record/);

    const two = world({ tasks: { ...closedSibling, [A]: task(A), [B]: task(B, { prs: [{ pr: 8 }] }) } });
    two.finish({ [A]: 7, [B]: 8 });
    await two.pass();
    assert.deepEqual(two.changed(two.branches()[0]!), [file(A)]);
    assert.match(two.q.closing(1, 1)!.note!, /left open.*F-001-T02.*the last open step of its record/);
  });

  it('leaves a file that would not come back byte for byte', async () => {
    const text = JSON.stringify(task(B, { prs: [{ pr: 8 }] }), null, 2) + '\n';
    for (const other of [
      text.replace('"version": 1', '"version": 1.0'),
      text.trimEnd(),
      text.replaceAll('\n', '\r\n'),
    ]) {
      const w = world({ tasks: { [A]: task(A), [B]: other } });
      w.finish({ [A]: 7, [B]: 8 });
      await w.pass();
      assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    }
  });

  it('takes only the steps of the repository it was asked for, letter for letter', async () => {
    const w = world();
    w.finish({ [A]: 7, 'Alpha:F-001-T02': 8, 'alph_:F-001-T02': 8 });
    const { SweepPrs } = await import('../src/queue-sweep-prs.ts');
    const s = new SweepPrs(w.store.db);
    const now = new Date('2030-01-08T10:00:00Z');
    const item = (step: string, pr: number) => ({
      step,
      verdict: 'close' as const,
      reason: `PR #${pr} merged`,
      pr,
      runs: [1],
    });
    s.add(1, 1, [item(A, 7), item('Alpha:F-001-T02', 8), item('alph_:F-001-T02', 8)], now);
    assert.deepEqual(
      s.waiting('alpha').map((r) => r.step),
      [A],
    );
    assert.deepEqual(
      s.waiting('alph_').map((r) => r.step),
      ['alph_:F-001-T02'],
    );
    w.store.db.exec("UPDATE queue_sweep_prs SET state = 'opening', branch = 'sweep/00000000', approval = 'x'");
    assert.equal(s.unanswered('alph_', now).length, 1);
    w.store.db.exec("DELETE FROM queue_sweep_prs WHERE step LIKE 'alph\\_:%' ESCAPE '\\'");
    assert.deepEqual(s.unanswered('alph_', now), []);
  });

  it('a pull request from a fork holds nothing, whatever its branch is called', async () => {
    const w = world();
    w.prs.push({ number: 5, isCrossRepository: true, headRefName: 'sweep/0a0b0c0d' });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.opened.length, 1);
  });

  it('a step with two merged PRs is closed once, and no batch says that it was left', async () => {
    const w = world({ tasks: { [A]: task(A, { prs: [{ pr: 7 }, { pr: 8 }] }) } });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.opened.length, 1);
    // The step went on and its second PR is of a second batch; the sweep PR has merged meanwhile.
    w.pushMain(file(A), JSON.stringify(task(A, { status: 'closed', prs: [{ pr: 7 }, { pr: 8 }] }), null, 2) + '\n');
    w.closed.push(...w.prs.splice(0));
    w.later(HOUR);
    w.finish({ [A]: 8 });
    await w.pass();
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1);
    assert.doesNotMatch(w.q.closing(1, 1)!.note! + w.q.closing(1, 2)!.note!, /left open/);
    // Both waiting at once: the one PR closes the step, and the other row goes with it.
    const two = world({ tasks: { [A]: task(A, { prs: [{ pr: 7 }, { pr: 8 }] }) } });
    two.prs.push({ number: 5, headRefName: 'sweep/0a0b0c0d' });
    two.finish({ [A]: 7 });
    await two.pass();
    two.later(HOUR);
    two.finish({ [A]: 8 });
    await two.pass();
    two.closed.push(...two.prs.splice(0));
    two.later(HOUR);
    await two.pass();
    two.closed.push(...two.prs.splice(0));
    two.later(HOUR);
    await two.pass();
    assert.equal(two.opened.length, 1);
    assert.doesNotMatch(two.q.closing(1, 1)!.note! + two.q.closing(1, 2)!.note!, /left open/);
  });

  it('builds and checks on the remote’s main itself, whatever the repository’s own Git folder says of it', async () => {
    for (const how of ['replace', 'ref'] as const) {
      const w = world({ tasks: { [A]: task(A) } });
      const g = (...a: string[]) => git(w.repo, ...a).trim();
      const base = g('rev-parse', 'main');
      g('checkout', '-q', '-b', 'aside');
      mkdirSync(join(w.repo, '.github/workflows'), { recursive: true });
      writeFileSync(join(w.repo, '.github/workflows/ci.yml'), 'other\n');
      g('add', '.');
      g('commit', '-qm', 'aside');
      const other = g('rev-parse', 'aside');
      g('checkout', '-q', 'main');
      if (how === 'replace') g('replace', base, other);
      else {
        // Another writer, just after the fetch has written origin/main.
        const ref = '"$GIT_COMMON_DIR/refs/remotes/origin/main"';
        const hook = join(w.repo, '.git/hooks/reference-transaction');
        mkdirSync(join(w.repo, '.git/hooks'), { recursive: true });
        writeFileSync(hook, `#!/bin/sh\n[ "$1" = committed ] && [ -f ${ref} ] && echo ${other} > ${ref}\nexit 0\n`);
        chmodSync(hook, 0o755);
      }
      w.finish({ [A]: 7 });
      await w.pass();
      assert.equal(w.opened.length, 1, how);
      if (how === 'replace') g('replace', '-d', base);
      else assert.equal(g('rev-parse', 'refs/remotes/origin/main'), other, 'the other writer was there');
      const [branch] = w.branches();
      assert.deepEqual(w.changed(branch!), [file(A)], how);
    }
  });

  it('B-436-T16 leaves a step whose task file is no plain file, and closes the others', async () => {
    const w = world();
    chmodSync(join(w.repo, file(A)), 0o755);
    git(w.repo, 'commit', '-qam', 'mode');
    git(w.repo, 'push', '-q', 'origin', 'main');
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(B)]);
  });

  it('B-436-T16 opens no PR while its check is not certain, and opens it at the next look', async () => {
    const list = JSON.stringify({ copied: [file(A)] });
    for (const n of [1, 2, 3, 4]) {
      const w = world({ tasks: { [A]: task(A) } });
      const g = (...a: string[]) => git(w.repo, ...a).trim();
      writeFileSync(join(w.repo, '.harness.json'), n === 2 || n === 3 ? list : '{}');
      if (n === 3) chmodSync(join(w.repo, '.harness.json'), 0o755);
      g('add', '.');
      g('commit', '-qm', 'list');
      g('push', '-q', 'origin', 'main');
      const base = g('rev-parse', 'main');
      g('checkout', '-q', '-b', 'aside');
      writeFileSync(join(w.repo, 'a.txt'), 'other\n');
      writeFileSync(join(w.repo, file(A)), JSON.stringify(task(A, { title: 'Another title' }), null, 2) + '\n');
      writeFileSync(join(w.repo, '.harness.json'), '{ }');
      g('add', '.');
      g('commit', '-qm', 'aside');
      g('checkout', '-q', 'main');
      const path = { 1: '^{tree}', 2: ':.harness.json', 3: '', 4: `:${file(A)}` }[n]!;
      const at = (rev: string) => {
        const id = g('rev-parse', `${rev}${path}`);
        return join(w.repo, '.git/objects', id.slice(0, 2), id.slice(2));
      };
      const [mine, other] = [at(base), at('aside')];
      const kept = readFileSync(mine);
      const put = (content: Buffer) => {
        rmSync(mine, { force: true });
        writeFileSync(mine, content);
      };
      if (path) put(readFileSync(other));
      w.finish({ [A]: 7 });
      await w.pass();
      await assert.rejects(w.store.openSweepPr('alpha', new Date('2030-01-08T10:00:00Z')), /not certain/, `case ${n}`);
      assert.deepEqual([w.opened.length, w.branches()], [0, []], `case ${n}`);
      if (n !== 1 && n !== 4) continue;
      put(kept);
      const next = await w.store.openSweepPr('alpha', new Date('2030-01-08T11:00:00Z'));
      assert.equal(next.state, 'opened', `case ${n}, the next look`);
      assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    }
  });

  it('twenty-five steps do not hold the process: every wait for git is off its thread', async () => {
    const steps = Array.from({ length: 25 }, (_, i) => `alpha:F-004-T${String(i + 1).padStart(2, '0')}`);
    const w = world({ tasks: Object.fromEntries(steps.map((s) => [s, task(s)])) });
    const { SweepPrs } = await import('../src/queue-sweep-prs.ts');
    new SweepPrs(w.store.db).add(
      1,
      1,
      steps.map((step) => ({ step, verdict: 'close' as const, reason: 'PR #7 merged', pr: 7, runs: [1] })),
      new Date('2030-01-08T10:00:00Z'),
    );
    // The push itself is a worker's in the service; with an injected opener it runs here, so the clock stops before it.
    const decide = w.store.decide.bind(w.store);
    let longest = 0;
    let last = performance.now();
    let on = true;
    const beat = () => {
      if (!on) return;
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
      setImmediate(beat);
    };
    beat();
    w.store.decide = ((...a: Parameters<typeof decide>) => {
      longest = Math.max(longest, performance.now() - last);
      on = false;
      return decide(...a);
    }) as typeof decide;
    const r = await w.store.openSweepPr('alpha', new Date('2030-01-08T10:00:00Z')).finally(() => {
      on = false; // also when it fails, or the test never ends
    });
    assert.equal(r.state, 'opened');
    assert.equal(w.changed(w.branches()[0]!).length, 25);
    console.log(`longest hold with 25 steps: ${Math.round(longest)} ms`);
    assert.ok(longest < 200, `${Math.round(longest)} ms`);
  });

  it('a step the owner answered, or one an answer names, is never closed by it', async () => {
    const answered: StepEvidence = {
      task: { acceptance: ['Owner question: may it?', `Owner 2030-01-07: yes. Built by F-001-T02.`] },
      pr: null,
      runs: null,
    };
    const w = world({ evidence: new Map([[A, answered]]) });
    w.finish({ [A]: null });
    await w.pass();
    assert.deepEqual([w.opened.length, w.pushes().length], [0, 0]);
    assert.match(w.q.closing(1, 1)!.note!, /F-001-T01/, 'the sweep still names it');
  });

  it('a step with another PR still open waits for it', async () => {
    const w = world({ tasks: { [A]: task(A, { prs: [{ pr: 7 }, { pr: 9 }] }) } });
    w.prs.push({ number: 9, headRefName: 'coding/f-001-t01-0a0b0c0d' });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.equal(w.opened.length, 0);
    w.prs.splice(0);
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1);
  });

  it('is made from the remote’s main, not from the checkout, which stays as it was', async () => {
    const w = world();
    w.pushMain(file(B), JSON.stringify(task(B, { status: 'planned' }), null, 2) + '\n');
    writeFileSync(join(w.repo, 'a.txt'), 'the owner is working here\n');
    const head = git(w.repo, 'rev-parse', 'HEAD');
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
    assert.equal(git(w.repo, 'status', '--porcelain').trim(), 'M a.txt');
    assert.equal(git(w.repo, 'branch', '--list', 'sweep/*').trim(), '', 'no branch of its own stays here');
    assert.equal(git(w.repo, 'worktree', 'list').trim().split('\n').length, 1);
  });

  it('a stopped queue opens nothing until it goes on', async () => {
    const w = world();
    w.finish({ [A]: 7 });
    w.q.setControl(1, 'stopped');
    await w.pass();
    assert.equal(w.opened.length, 0);
    w.q.setControl(1, null);
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1);
  });

  it('a PR that did not open is tried again later, and leaves no branch behind', async () => {
    const w = world();
    w.openerFails('the network is away');
    w.finish({ [A]: 7 });
    await w.pass();
    assert.deepEqual(w.branches(), []);
    await w.pass();
    assert.equal(w.pushes().length, 1, 'not in every pass');
    assert.notEqual(w.q.closing(1, 1)!.sweep, 'done');
    w.openerFails(null);
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1);
    assert.equal(w.q.closing(1, 1)!.sweep, 'done');
  });

  it('a PR whose opening NERV did not see end is looked for on GitHub before anything opens again', async () => {
    const w = world();
    w.finish({ [A]: 7 });
    await w.pass();
    const { branch } = w.opened[0]!;
    // As a stop left it: the push went out, and nothing was written after.
    w.store.db.exec("UPDATE queue_sweep_prs SET state = 'opening', sweep_pr = NULL");
    w.restart();
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 1, 'found by its branch');
    assert.deepEqual(
      w.store.db
        .prepare('SELECT state, sweep_pr FROM queue_sweep_prs')
        .all()
        .map((r) => ({ ...r })),
      [{ state: 'opened', sweep_pr: 101 }],
    );
    // And one that never reached GitHub opens now.
    w.store.db.exec("UPDATE queue_sweep_prs SET state = 'opening', sweep_pr = NULL, branch = 'sweep/00000000'");
    w.closed.push(...w.prs.splice(0));
    w.restart();
    w.later(HOUR);
    await w.pass();
    assert.equal(w.opened.length, 2);
    assert.notEqual(w.opened[1]!.branch, branch);
  });

  it('refuses a repository that is not in the owner’s list, and a base that is not the main one', async () => {
    const w = world();
    await assert.rejects(async () => w.store.openSweepPr('beta', new Date()), /beta/);
    w.finish({ [A]: 7 });
    w.store.assertActiveCoordinator = () => {
      throw new Error('another base is the main one');
    };
    await w.pass();
    assert.equal(w.opened.length, 0);
  });

  it('the late digest says NERV opens the PR', async () => {
    const w = world({ evidence: new Map([[A, open]]) });
    w.finish({ [A]: 7 });
    await w.pass();
    w.evidence.set(A, merged);
    w.later(HOUR);
    await w.pass();
    assert.match(w.said.join('\n'), /NERV closes them in one records-only PR/);
  });
});

describe('F-185-T39 records only', () => {
  it('refuses any path but the task files of the steps it closes', async () => {
    const { strayFile } = await import('../src/sweep-pr.ts');
    const steps = ['F-001-T01', 'F-001-T02'];
    assert.equal(strayFile(['docs/work/tasks/F-001-T01.json', 'docs/work/tasks/F-001-T02.json'], steps), undefined);
    for (const path of [
      'src/a.ts',
      '.github/workflows/ci.yml',
      'docs/work/tasks/F-001-T03.json',
      'docs/work/records/F-001.md',
      'docs/work/tasks/F-001-T01.json/x',
      'DOCS/work/tasks/F-001-T01.json',
    ])
      assert.equal(strayFile(['docs/work/tasks/F-001-T01.json', path], steps), path);
  });
});

describe('F-185-T39 the join: Runtime → queue.openSweepPr → Store', { skip: win }, () => {
  it('answers over RPC, and says in fixed words why not', { timeout: 60_000 }, async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const { databasePath } = await import('../src/config.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-sweep-join-'));
    dirs.push(home);
    const checkout = join(home, 'alpha');
    execFileSync('git', ['init', '-q', '-b', 'main', checkout]);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ timeZone: 'UTC', codingRepos: [{ id: 'alpha', localPath: checkout, defaultBranch: 'main' }] }),
    );
    const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
    try {
      await runtime.ready();
      const { deps } = (
        runtime as unknown as { queueSupervisor(): { deps: ConstructorParameters<typeof QueueSupervisor>[0] } }
      ).queueSupervisor();
      assert.deepEqual(await deps.openSweepPr!('alpha'), { state: 'none' });
      await assert.rejects(deps.openSweepPr!('beta'), /beta is not in the owner's coding repositories/);
    } finally {
      await runtime.close();
    }
  });
});
