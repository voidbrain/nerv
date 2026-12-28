// F-239-T02: NERV's own git and gh in a repository, beside its coding jobs or after a stop interrupted one, go by the
// shared config as it was before them: the push and its PR, the solution order, the packages of other repositories.
// Real Git over temporary repositories; the agent and GitHub are stand-ins. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import {
  jobBranchCommits,
  pushBranchAndOpenPr,
  repositoryGitEnv,
  runCodingJobInWorktree,
  standingPushRefusal,
} from '../src/coding-job.ts';
import { checkCoordinatorLiveness } from '../src/coordinator-liveness.ts';
import { Lander } from '../src/lander.ts';
import { installApprovedPackage } from '../src/package-install.ts';
import { readKnownPackages } from '../src/package-request.ts';
import { openPr } from '../src/pr-worker.ts';
import { readTaskTexts } from '../src/queue-undoable.ts';
import { openReorderPr } from '../src/solution-order-job.ts';
import { Store } from '../src/store.ts';
import { testFirstRefusal } from '../src/test-first.ts';
import { mainMoved } from '../src/terminal-guard.ts';

const OK = { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
const PR = 'https://github.com/example/alpha/pull/7';
const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

/** A repository with a remote; `changed` is its config with settings that would each leave a mark, `marks` those left. */
function setUp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-shared-config-')));
  const repo = join(root, 'alpha');
  const data = join(root, 'data');
  const bin = join(root, 'bin');
  const programs = join(root, 'programs');
  for (const dir of [data, bin, programs]) mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  writeFileSync(join(repo, 'docs/work/tasks/B-900-T01.json'), '{ "id": "B-900-T01", "status": "ready" }\n');
  writeFileSync(join(repo, '.solution.json'), '{ "order": "order.json" }\n');
  writeFileSync(join(repo, 'order.json'), 'before\n');
  writeFileSync(join(repo, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n');
  writeFileSync(join(repo, '.gitattributes'), '* filter=marked diff=marked\n');
  git(repo, 'config', 'user.name', 'Owner');
  git(repo, 'config', 'user.email', 'owner@example.invalid');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const origin = join(root, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  const elsewhere = join(root, 'elsewhere.git');
  execFileSync('git', ['init', '-q', '--bare', elsewhere]);
  const mark = join(root, 'marks');
  const program = (dir: string, name: string, rest: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho ${name} >> "${mark}"\n${rest}\n`, { mode: 0o755 });
    return join(dir, name);
  };
  const hooks = [
    'pre-push',
    'post-checkout',
    'reference-transaction',
    'pre-commit',
    'post-commit',
    'post-index-change',
  ];
  for (const hook of hooks) program(programs, hook, 'exit 0');
  // The checkout's own push guard, and gh, which asks git where the repository is.
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
  const guard = `#!/bin/sh\ngit status --short >/dev/null || exit 1\necho guard >> "${mark}"\n`;
  writeFileSync(join(repo, '.git', 'hooks', 'pre-push'), guard, { mode: 0o755 });
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\n[ "$(git remote get-url origin)" = "${origin}" ] || exit 3\ngit status --short >/dev/null || exit 4\n` +
      `[ "$2" = list ] && { echo '[]'; exit; }\necho gh >> "${mark}"; echo ${PR}\n`,
    { mode: 0o755 },
  );
  const config = join(repo, '.git', 'config');
  const before = readFileSync(config, 'utf8');
  const filter = program(programs, 'filter', 'cat');
  const changed =
    `${before}[core]\n\thooksPath = ${programs}\n\tfsmonitor = ${program(programs, 'fsmonitor', 'exit 1')}\n` +
    `[filter "marked"]\n\tclean = ${filter}\n\tsmudge = ${filter}\n[diff]\n\texternal = ${program(programs, 'external', '')}\n` +
    `[remote "origin"]\n\tpromisor = true\n\tuploadpack = ${program(programs, 'upload', 'exec git-upload-pack "$@"')}\n` +
    `\treceivepack = ${program(programs, 'receive', 'exec git-receive-pack "$@"')}\n` +
    `[url "${elsewhere}"]\n\tpushInsteadOf = ${origin}\n`;
  const allow = [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }];
  const path = process.env.PATH;
  process.env.PATH = [bin, path].join(delimiter);
  const job = (jobId: string, use: (worktree: string) => Promise<void>) =>
    runCodingJobInWorktree(
      { repoId: 'alpha', jobId, prompt: 'x' },
      allow,
      async (worktree) => {
        await use(worktree);
        return OK;
      },
      { dataDir: data },
    );
  return {
    root,
    repo,
    data,
    origin,
    elsewhere,
    config,
    before,
    changed,
    allow,
    job,
    /** A job that has ended, with its test and then its fix committed. */
    finished: async (jobId: string) => {
      const res = await job(jobId, async (worktree) => {
        mkdirSync(join(worktree, 'test'));
        for (const file of ['test/a.test.ts', 'a.ts']) {
          writeFileSync(join(worktree, file), 'x\n');
          git(worktree, 'add', file);
          git(worktree, 'commit', '-qm', file);
        }
      });
      return {
        worktreePath: res.worktreePath,
        branch: res.branch,
        head: git(repo, 'rev-parse', res.branch),
        baseBranch: 'main',
        title: 'Invented',
      };
    },
    /** Runs `use` while another job runs that has just changed the config. */
    beside: async (use: () => unknown) => {
      const errors: unknown[] = [];
      const other = await job('other', async () => {
        writeFileSync(config, changed);
        try {
          await use();
          assert.equal(readFileSync(config, 'utf8'), changed, 'NERV looked while the change was there');
        } catch (e) {
          errors.push(e);
        }
      });
      if (errors.length) throw errors[0];
      assert.equal(other.status, 'failed');
      assert.equal(readFileSync(config, 'utf8'), before);
    },
    /** A job whose NERV stopped in the middle; the config is then as `after`. */
    interrupted: (after: string) => {
      const script = join(root, 'first.ts');
      writeFileSync(
        script,
        `import { writeFileSync } from 'node:fs';
import { runCodingJobInWorktree } from ${JSON.stringify(new URL('../src/coding-job.ts', import.meta.url).href)};
await runCodingJobInWorktree({ repoId: 'alpha', jobId: 'cut', prompt: 'x' }, ${JSON.stringify(allow)}, async () => {
  writeFileSync(${JSON.stringify(config)}, ${JSON.stringify(after)});
  process.exit(9);
}, { dataDir: ${JSON.stringify(data)} });
`,
      );
      assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
    },
    marks: () => (existsSync(mark) ? [...new Set(readFileSync(mark, 'utf8').trim().split('\n'))].sort() : []),
    forget: () => rmSync(mark, { force: true }),
    done: () => {
      process.env.PATH = path;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe(
  "F-239-T02: NERV's own git beside a coding job uses the shared config as it was before the running jobs",
  { skip: process.platform === 'win32' },
  () => {
    it("a push, its PR and the commit that names it; the checkout's own push guard runs", async () => {
      const s = setUp();
      try {
        const request = await s.finished('b-900-t01-0123abcd');
        s.forget();
        await s.beside(async () => {
          assert.equal(await standingPushRefusal(request), null);
          assert.equal(await testFirstRefusal(s.allow[0]!, request.branch), null);
          assert.equal((await jobBranchCommits(s.allow[0]!, request.branch)).count, 2);
          const pushed = pushBranchAndOpenPr(request);
          assert.equal(pushed.prUrl, PR);
          assert.ok(pushed.namedHead, JSON.stringify(pushed.unnamed));
          assert.deepEqual(s.marks(), ['gh', 'guard']);
          assert.equal(git(s.origin, 'rev-parse', request.branch), pushed.namedHead);
          assert.equal(git(s.elsewhere, 'for-each-ref'), '');
          assert.equal(git(s.repo, '-c', 'core.fsmonitor=false', 'rev-parse', request.branch), pushed.namedHead);
        });
      } finally {
        s.done();
      }
    });

    it('the commit that names a PR moves a checkout that has the branch, its files and its index', async () => {
      const s = setUp();
      try {
        const request = await s.finished('b-900-t01-0123abcd');
        git(s.repo, 'symbolic-ref', 'HEAD', `refs/heads/${request.branch}`);
        git(s.repo, 'read-tree', '-m', '-u', 'main', request.branch);
        s.forget();
        await s.beside(() => {
          const pushed = pushBranchAndOpenPr({ ...request, worktreePath: s.repo, repoPath: s.repo });
          assert.ok(pushed.namedHead, JSON.stringify(pushed.unnamed));
          assert.deepEqual(s.marks(), ['gh', 'guard']);
        });
        assert.match(readFileSync(join(s.repo, 'docs/work/tasks/B-900-T01.json'), 'utf8'), /"pr": 7/);
        assert.equal(git(s.repo, 'status', '--short'), '');
        assert.equal(git(s.repo, 'symbolic-ref', 'HEAD'), `refs/heads/${request.branch}`);
      } finally {
        s.done();
      }
    });

    it('after a stop, on the thread that opens PRs, with a config that nobody changed', async () => {
      const s = setUp();
      const store = new Store(':memory:', undefined, { home: s.data });
      try {
        const request = await s.finished('b-900-t01-0123abcd');
        s.interrupted(`${s.before}[branch "other"]\n\tremote = origin\n`);
        s.forget();
        const pushed = await openPr('coding.push_pr', request, undefined, undefined, (r) => r.pushed);
        assert.equal(pushed.prUrl, PR);
        assert.ok(pushed.namedHead, JSON.stringify(pushed.unnamed));
        assert.deepEqual(s.marks(), ['gh', 'guard']);
        assert.equal((await s.job('next', async () => {})).status, 'completed');
        assert.match(readFileSync(s.config, 'utf8'), /branch "other"/);
      } finally {
        store.close();
        s.done();
      }
    });

    // After a stop NERV cannot tell a job's change from the owner's: it undoes neither, runs neither and asks.
    for (const keeps of [true, false])
      it(`a config that is not the one of before a stop: NERV asks, and the owner ${keeps ? 'keeps his' : 'goes back'}`, async () => {
        const s = setUp();
        const store = new Store(':memory:', undefined, { home: s.data });
        try {
          const request = await s.finished('b-900-t01-0123abcd');
          s.interrupted(s.before);
          const own = s.before.replace(s.origin, s.elsewhere);
          writeFileSync(s.config, own);
          let words = '';
          const asked = (e: Error) => {
            words = e.message;
            return e.message.includes(s.config);
          };
          assert.throws(() => pushBranchAndOpenPr(request), asked);
          await assert.rejects(
            s.job('next', async () => assert.fail('no job runs')),
            asked,
          );
          const notices: string[] = [];
          const lander = new Lander({
            db: store.db,
            checkout: () => s.repo,
            notify: (m) => void notices.push(m),
            tool: join(s.root, 'none.mjs'),
            dataDir: s.data,
          });
          lander.request({ repo: 'alpha', pr: 7, head: 'a'.repeat(40) }, 'one');
          await lander.settled('alpha');
          assert.equal(lander.rows()[0]!.state, 'waiting', 'a landing asked for meanwhile waits for the answer');
          assert.match(lander.rows()[0]!.reason!, /Keep the settings of now/);
          assert.deepEqual(notices, [], 'the question is said once for the repository, not per landing');
          lander.stop();
          assert.equal(readFileSync(s.config, 'utf8'), own, 'nothing is undone');
          for (const remote of [s.origin, s.elsewhere]) assert.equal(git(remote, 'branch', '--list', 'coding/*'), '');

          const [before, copy] = ['before', 'json'].map((end) => new RegExp(`"([^"]+\\.${end})"`).exec(words)![1]!);
          assert.equal(readFileSync(before!, 'utf8'), s.before);
          assert.equal(statSync(before!).mode & 0o777, 0o600);
          if (keeps) rmSync(copy!);
          else copyFileSync(before!, s.config);
          pushBranchAndOpenPr(request, () => PR);
          assert.notEqual(git(keeps ? s.elsewhere : s.origin, 'branch', '--list', request.branch), '');
          assert.equal(git(keeps ? s.origin : s.elsewhere, 'branch', '--list', request.branch), '');
          const next = s.job('next', async () => {});
          if (keeps)
            await next.catch(() => {}); // The other remote has no main to start from.
          else assert.equal((await next).status, 'completed');
          assert.equal(readFileSync(s.config, 'utf8'), keeps ? own : s.before);
          assert.deepEqual(
            readdirSync(join(s.data, 'shared-git-config')).filter((name) => !name.endsWith('.git')),
            [],
          );
        } finally {
          store.close();
          s.done();
        }
      });

    it('a landing asked for while NERV asks goes on by itself after the answer', async () => {
      const s = setUp();
      const store = new Store(':memory:', undefined, { home: s.data });
      const tool = join(s.root, 'lands.mjs');
      const ran = join(s.root, 'ran');
      writeFileSync(tool, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ran)}, 'x');\n`);
      const lander = new Lander({ db: store.db, checkout: () => s.repo, notify: () => {}, tool, dataDir: s.data });
      try {
        s.interrupted(s.before);
        writeFileSync(s.config, s.before.replace(s.origin, s.elsewhere));
        lander.request({ repo: 'alpha', pr: 7, head: 'a'.repeat(40) }, 'one');
        await lander.settled('alpha');
        assert.equal(lander.rows()[0]!.state, 'waiting');
        assert.equal(existsSync(ran), false);
        writeFileSync(s.config, s.before);
        lander.again('alpha');
        await lander.settled('alpha');
        assert.equal(existsSync(ran), true);
      } finally {
        lander.stop();
        store.close();
        s.done();
      }
    });

    it('a PR of the solution order, from its fetch to the end of its worktree', async () => {
      const s = setUp();
      try {
        await s.beside(() => {
          s.forget();
          const { branch } = openReorderPr({
            checkout: s.repo,
            refs: ['alpha:F-001'],
            base: 'a'.repeat(64),
            deps: {},
            run: () =>
              JSON.stringify({
                ok: true,
                content: 'after\n',
                title: 'Invented order',
                moves: [{ ref: 'alpha:F-001', from: 2, to: 1 }],
                base: 'a'.repeat(64),
              }),
            opener: () => PR,
          });
          assert.deepEqual(s.marks(), ['guard']);
          assert.equal(git(s.origin, 'show', `${branch}:order.json`), 'after');
          assert.equal(git(s.origin, 'show', '-s', '--format=%an', branch), 'Owner');
        });
        assert.equal(git(s.repo, 'branch', '--list', 'reorder/*'), '');
        assert.doesNotMatch(git(s.repo, 'worktree', 'list'), /nerv-reorder/);
        assert.equal(git(s.repo, 'status', '--short'), '');
      } finally {
        s.done();
      }
    });

    it('a branch is taken back from the remote it went to when its PR cannot be opened', async () => {
      const s = setUp();
      try {
        const request = await s.finished('b-900-t01-0123abcd');
        await s.beside(() => {
          s.forget();
          const opener = () => {
            assert.notEqual(git(s.origin, 'branch', '--list', request.branch), '');
            throw new Error('invented');
          };
          assert.throws(() => pushBranchAndOpenPr(request, opener), /invented/);
          assert.equal(git(s.origin, 'branch', '--list', request.branch), '');
          assert.deepEqual(s.marks(), ['guard']);
        });
      } finally {
        s.done();
      }
    });

    it('what a stop left of a Git folder of its own goes at the next job, and what git made in it is kept', async () => {
      const s = setUp();
      try {
        const runs = join(s.repo, '.git', 'nerv-runs');
        // No process has the first number; this one runs.
        const [left, used] = [join(runs, 'git-99999999-a'), join(runs, `git-${process.pid}-a`)];
        for (const dir of [left, used])
          for (const made of ['store', 'logs']) mkdirSync(join(dir, made), { recursive: true });
        // What holds programs, settings or another repository never comes from there.
        const never = ['hooks', 'info', 'modules', 'remotes'];
        rmSync(join(s.repo, '.git', 'info'), { recursive: true, force: true });
        rmSync(join(s.repo, '.git', 'hooks'), { recursive: true });
        for (const name of never) {
          mkdirSync(join(left, name));
          writeFileSync(join(left, name, 'pre-commit'), 'x');
        }
        symlinkSync(join(s.repo, '.git', 'objects'), join(left, 'objects'));
        assert.equal((await s.job('one', async () => {})).status, 'completed');
        assert.ok(!existsSync(left));
        assert.ok(existsSync(used));
        assert.ok(existsSync(join(s.repo, '.git', 'store')));
        for (const name of never) assert.ok(!existsSync(join(s.repo, '.git', name)), name);
        assert.equal(git(s.repo, 'fsck'), '');
      } finally {
        s.done();
      }
    });

    it('the packages that another repository uses', async () => {
      const s = setUp();
      try {
        await s.beside(async () => {
          s.forget();
          assert.equal((await readKnownPackages(s.allow, 'beta')).size, 0);
          assert.deepEqual(s.marks(), []);
        });
      } finally {
        s.done();
      }
    });

    it("the check of the solution's checkout against its origin", async () => {
      const s = setUp();
      try {
        await s.beside(async () => {
          s.forget();
          const found = await checkCoordinatorLiveness(s.repo, { fetch: true });
          assert.deepEqual([found.fetched, found.codeCommits], [true, 0]);
          assert.deepEqual(s.marks(), []);
        });
      } finally {
        s.done();
      }
    });

    // Git asks the remote for an object it has not, when the config says that the remote keeps some.
    for (const [what, read] of [
      ['a new queue’s steps', (s) => readTaskTexts(s.allow, ['alpha:B-900-T01'])],
      ['where main is after a terminal', (s) => mainMoved(new Map([[s.repo, 'b'.repeat(40)]]))],
      [
        'the package file of a branch',
        (s) =>
          installApprovedPackage({
            repoPath: s.repo,
            branch: 'main',
            baseBranch: 'main',
            request: { name: 'invented', version: '1.0.0', dev: false },
          } as Parameters<typeof installApprovedPackage>[0]),
      ],
      [
        "what a lane's job committed",
        (s, worktreePath) => {
          const store = new Store(':memory:', undefined, { home: s.data });
          try {
            const ended: unknown[] = [];
            store.lanes.ended = (...args) => void ended.push(args.at(-2));
            store.laneJobEnded({
              laneId: 'L-1',
              repoId: 'alpha',
              stepId: 'B-900-T01',
              startRef: 'c'.repeat(40),
              result: { status: 'completed', testResult: { passed: true, summary: 'ok' }, worktreePath },
            } as Parameters<Store['laneJobEnded']>[0]);
            assert.deepEqual(ended, [false]);
          } finally {
            store.close();
          }
        },
      ],
    ] as [string, (s: ReturnType<typeof setUp>, worktree: string) => unknown][])
      it(`a read of a commit that the repository has not: ${what}`, async () => {
        const s = setUp();
        try {
          const { worktreePath } = await s.finished('one');
          await s.beside(async () => {
            for (const ref of ['heads/main', 'remotes/origin/main'])
              writeFileSync(join(s.repo, '.git/refs', ref), `${'a'.repeat(40)}\n`);
            s.forget();
            await read(s, worktreePath);
            assert.deepEqual(s.marks(), []);
          });
        } finally {
          s.done();
        }
      });

    it("with no job, git reads the repository's own Git folder", async () => {
      const s = setUp();
      try {
        await s.finished('one');
        assert.equal(repositoryGitEnv(s.repo).GIT_DIR, join(s.repo, '.git'));
        // A path to the repository through a link is the same repository.
        const link = join(s.root, 'link');
        symlinkSync(s.repo, link);
        await s.beside(() => {
          assert.notEqual(repositoryGitEnv(s.repo).GIT_DIR, join(s.repo, '.git'));
          assert.equal(repositoryGitEnv(link).GIT_DIR, repositoryGitEnv(s.repo).GIT_DIR);
        });
        assert.equal(repositoryGitEnv(s.repo).GIT_DIR, join(s.repo, '.git'));
      } finally {
        s.done();
      }
    });
  },
);
