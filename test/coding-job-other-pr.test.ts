import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { branchHead, runCodingJobInWorktree } from '../src/coding-job.ts';
import { settledOutcome, Store } from '../src/store.ts';

// B-516-T02: a job ended with its commit and no PR; before its card is approved another PR does the step. Across the
// join: a real job branch, the Store's gate and executor, git with a bare remote, and gh (a fake program on PATH).
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const JOB = 'f-001-t01-742ada24';
const BRANCH = `coding/${JOB}`;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

interface Pr {
  number: number;
  title: string;
  state: string;
  headRefName?: string;
  /** 'start': merged before the job began, so the job's branch holds it; 'later': merged after. */
  merged?: 'start' | 'later';
  files?: string[];
  /** The project the PR is in; this job's own when left out. */
  repo?: string;
}

/** Approves the job's card while GitHub has `prs` (null: gh cannot list them); what the owner reads, and what happened. */
async function approve(prs: Pr[] | null) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-other-pr-'));
  dirs.push(root);
  const remote = join(root, 'remote.git');
  const repo = join(root, 'alpha');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');
  const start = git(repo, 'rev-parse', 'main');
  const job = await runCodingJobInWorktree(
    { repoId: 'alpha', jobId: JOB, prompt: 'Invented' },
    [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    async (worktree) => {
      writeFileSync(join(worktree, 'a.txt'), '2\n');
      git(worktree, 'commit', '-qam', 'work');
      return { testPassed: true, testSummary: 'pass', tokens: 1, costUsd: 0 };
    },
  );
  assert.equal(job.branch, BRANCH);
  const listed = prs?.map((p) => ({
    number: p.number,
    url: `https://github.com/voidbrain/${p.repo ?? 'Alpha'}/pull/${p.number}`,
    title: p.title,
    state: p.state,
    headRefName: p.headRefName ?? 'agent-work',
    mergeCommit: p.merged ? { oid: p.merged === 'start' ? start : 'a'.repeat(40) } : null,
    files: (p.files ?? ['src/a.ts']).map((path) => ({ path })),
  }));
  const bin = join(root, 'bin');
  const created = join(root, 'created');
  const asked = join(root, 'asked');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const a = process.argv.slice(2).join(' ');
// GitHub's search: words of the title, or the start of the head branch; a branch is not found by the words in it.
if (a.startsWith('pr list')) require('node:fs').appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ args: process.argv.slice(2), env: [process.env.GH_REPO, process.env.GH_HOST] }) + '\\n');
const search = process.argv[process.argv.indexOf('--search') + 1];
const words = /"([^"]+)" in:title/.exec(search)?.[1];
const head = /head:(\\S+)/.exec(search)?.[1];
const found = (p) => (words && p.title.includes(words)) || (head && p.headRefName.startsWith(head));
if (a.startsWith('pr list') && ${listed !== undefined}) process.stdout.write(JSON.stringify(${JSON.stringify(listed ?? [])}.filter(found)));
else if (a.startsWith('pr create')) {
  require('node:fs').writeFileSync(${JSON.stringify(created)}, a);
  process.stdout.write('https://example.invalid/org/alpha/pull/661\\n');
} else { process.stderr.write('HTTP 502\\n'); process.exit(1); }
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const store = new Store(join(root, 'nerv.db'));
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  Object.assign(process.env, { GH_REPO: 'someone/else', GH_HOST: 'example.invalid' });
  try {
    const card = store.runAction(store.ledger.openSortie('owner', 'Invented', 'trusted'), {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: BRANCH,
        baseBranch: 'main',
        title: `F-001-T01: coding job ${JOB}`,
        diffSummary: job.diffSummary,
        head: branchHead(job.worktreePath, BRANCH),
      },
    });
    const decided = await settledOutcome(store.decide(card.approvalId!, 'approve', 'owner'));
    return {
      error: decided.error ?? '',
      opened: existsSync(created) ? readFileSync(created, 'utf8') : null,
      pushed: git(repo, 'ls-remote', '--heads', 'origin', BRANCH) !== '',
      asked: existsSync(asked)
        ? readFileSync(asked, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l) as { args: string[]; env: unknown[] })
        : [],
      kept: git(repo, 'rev-parse', '--verify', BRANCH) !== start,
    };
  } finally {
    process.env.PATH = path;
    delete process.env.GH_REPO;
    delete process.env.GH_HOST;
    store.close();
  }
}

describe(
  "B-516-T02 a finished job's late PR is not opened when another PR did its step",
  { skip: process.platform === 'win32' },
  () => {
    for (const [what, pr, says] of [
      [
        'merged since the job began',
        { number: 645, title: 'F-001-T01: the invented fix', state: 'MERGED', merged: 'later' },
        /PR #645 .*F-001-T01.*merged/,
      ],
      ['open', { number: 646, title: 'fix(F-001-T01): the invented fix', state: 'OPEN' }, /PR #646 .*F-001-T01.*open/],
      [
        "open, named by another job's branch only",
        { number: 647, title: 'Invented fix', state: 'OPEN', headRefName: 'coding/f-001-t01-0825b2fd' },
        /PR #647/,
      ],
    ] as [string, Pr, RegExp][])
      it(`another PR is ${what}: nothing is pushed or opened, and the card names it`, async () => {
        const r = await approve([pr]);
        assert.match(r.error, says);
        assert.match(r.error, new RegExp(BRANCH), 'it says where the work stays');
        assert.equal(r.opened, null);
        assert.equal(r.pushed, false);
        assert.equal(r.kept, true, "the job's commit is still on its branch");
      });

    for (const [what, prs] of [
      [
        'the other PR was on main when the job began',
        [{ number: 600, title: 'F-001-T01, part 1', state: 'MERGED', merged: 'start' }],
      ],
      ['the other PR was closed without a merge', [{ number: 601, title: 'F-001-T01: a try', state: 'CLOSED' }]],
      [
        'the other PR changes only records',
        [
          {
            number: 602,
            title: 'Records: F-001-T01 ready',
            state: 'MERGED',
            merged: 'later',
            files: ['docs/work/tasks/F-001-T01.json', 'docs/archive/reconciliation-2026.md'],
          },
        ],
      ],
      [
        'the other PR names another step',
        [
          { number: 603, title: 'F-001-T010: other', state: 'OPEN' },
          { number: 604, title: 'beta:F-001-T01: other', state: 'OPEN' },
        ],
      ],
      [
        "only an agent's branch names the step, not its title (GitHub's search does not find it: a known limit)",
        [{ number: 606, title: 'Invented fix', state: 'OPEN', headRefName: 'fix/f-001-t01-notes' }],
      ],
      ["the only PR is this branch's own", [{ number: 605, title: 'Invented', state: 'OPEN', headRefName: BRANCH }]],
      ['GitHub does not say', null],
    ] as [string, Pr[] | null][])
      it(`the PR opens when ${what}`, async () => {
        const r = await approve(prs);
        assert.equal(r.error, '');
        assert.match(r.opened ?? '', new RegExp(`--head ${BRANCH}`));
      });

    // B-516-T12: gh before 2.83 limits only the last half of an OR to the repository, so rows of anyone's project came.
    const elsewhere: Pr = {
      number: 762,
      title: 'fix(F-001): F-001-T01 of another project',
      state: 'MERGED',
      merged: 'later',
      headRefName: 'coding/f-001-t01-0825b2fd',
      repo: 'beta',
    };
    it('a PR of another project with the same ID stops nothing', async () => {
      const r = await approve([elsewhere]);
      assert.equal(r.error, '');
      assert.match(r.opened ?? '', new RegExp(`--head ${BRANCH}`));
    });

    it("among PRs of two projects, this project's own is the one that stops it", async () => {
      const r = await approve([
        elsewhere,
        { number: 645, title: 'F-001-T01: the fix', state: 'MERGED', merged: 'later' },
      ]);
      assert.match(r.error, /^PR #645 /);
      assert.equal(r.pushed, false);
    });

    it('GitHub is asked about this repository by name, one search at a time', async () => {
      const { asked } = await approve([]);
      assert.equal(asked.length, 2);
      for (const { args, env } of asked) {
        assert.equal(args[args.indexOf('--repo') + 1], 'voidbrain/alpha');
        assert.doesNotMatch(args[args.indexOf('--search') + 1]!, /\bOR\b/);
        assert.deepEqual(env, [null, null], 'GH_REPO and GH_HOST would name another place');
      }
    });
  },
);
