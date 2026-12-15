import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, describe, it } from 'node:test';
import { JOB_RULES, jobCommandVerdict, jobSandbox } from '../src/job-commands.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-job-commands-'));
const worktree = join(root, 'wt');
mkdirSync(join(worktree, 'tools'), { recursive: true });
symlinkSync(root, join(worktree, 'out'));
after(() => rmSync(root, { recursive: true, force: true }));

describe('B-375: the commands a coding job may run', () => {
  for (const command of [
    'npm test',
    'npm run check:fast',
    'npm ci --offline',
    'node --test test/a.test.ts',
    'node tools/gauntlet.mjs --pack it',
    'git status --short',
    'git diff HEAD^',
    'git add src/a.ts',
    'git commit -m "Fix the job base"',
    "git commit -m 'Fix B-375: a & b | c'",
  ])
    it(`allows ${command}`, () => assert.deepEqual(jobCommandVerdict(command, worktree), { ok: true }));

  for (const [command, why] of [
    ['git push origin coding/x', /NERV pushes/],
    ['git fetch origin', /not allowed/],
    ['git -C .. status', /not allowed|outside/],
    ['curl https://example.invalid', /outside|not on/],
    ['cd ..', /outside/],
    ['cd tools', /not on/],
    ['npm test && git push', /one simple command/],
    ['npm test; curl x', /one simple command/],
    ['npm test | tee log', /one simple command/],
    ['echo x > ../escape.txt', /one simple command/],
    ['node tools/a.mjs /etc/passwd', /outside/],
    ['git add ../other/file', /outside/],
    ['git add out/file', /outside/],
    ['node --require=/tmp/x.js tools/a.mjs', /outside/],
    ['node -e "1"', /no options/],
    ['node --test "--import=data:text/javascript,1" a.test.mjs', /no options/],
    ['node --inspect=0.0.0.0:9229 tools/a.mjs', /no options/],
    ['git diff --ext-diff', /--ext-diff/],
    ['git log --output=README.md', /--output/],
    ['git commit -S -m x', /-S/],
    ['git commit -qS -m x', /-qS/],
    ['git commit --gpg-si -m x', /--gpg-si/],
    ['git commit --templ=t.txt', /--templ/],
    ['git commit -F/etc/passwd', /outside/],
    ['git commit -qF../../secret', /outside/],
    ['git diff --no-index -O/etc/hosts a b', /outside/],
    ['npm ci --offline --registry=x', /npm runs only/],
    ['npm test --script-shell=x', /npm runs only/],
    ['npm run --prefix=x test', /npm runs only/],
    ['A=1 npm test', /not on/],
    ["g''it push", /NERV pushes/],
    ['git diff a=~/x', /one simple command/],
    ['npm install left-pad', /npm runs only/],
    ['npm ci', /npm runs only/],
    ['git commit -m "$(cat /etc/passwd)"', /one simple command/],
    ['cat ~/.ssh/id_rsa', /one simple command/],
    ['npx something', /npx is not allowed/], // B-384: the refusal names npm run <script>
    ['sh -c "git push"', /not on/],
    ['git add src/*.ts', /one simple command/],
  ] as const)
    it(`refuses ${command}`, () => {
      const v = jobCommandVerdict(command, worktree);
      assert.equal(v.ok, false);
      assert.match((v as { why: string }).why, why);
    });
});

describe('B-384: a job runs its checks through npm scripts, not npx', () => {
  it('refuses npx with the way that works: npm run <script>', () => {
    for (const command of ['npx tsc -p tsconfig.app.json --noEmit', 'npx prettier --check src']) {
      const v = jobCommandVerdict(command, worktree);
      assert.equal(v.ok, false);
      assert.match(
        (v as { why: string }).why,
        /npx is not allowed in a job: run the check through the repository's npm scripts, npm run <script>/,
      );
    }
  });

  it('the job rules say npx is refused and checks run through npm run <script>', () => {
    assert.match(JOB_RULES, /npx is refused/);
    assert.match(JOB_RULES, /run the repository's checks through its own npm scripts \(npm run <script>/);
  });

  it('B-386: the job rules say browser and e2e tests run in CI only (owner decision 2026-12-14)', () => {
    assert.match(JOB_RULES, /Browser and e2e tests run in CI only: do not run them in a job/);
  });
});

// Coding jobs and their sandbox run on macOS and Linux bases only (createAgentRunner refuses Windows).
const unixOnly = {
  skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
};

describe("B-390: a job's sandbox writes no Git file that points git elsewhere", unixOnly, () => {
  // B-392 changed what is allowed: the job's objects go to a folder of its own and its HEAD is detached, so no shared
  // object or ref (its own branch included) is the job's to write.
  it("allows its own index, HEAD, logs and objects, never commondir, config, gitdir, shared objects and refs or another worktree's files", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sandbox-')));
    try {
      const repo = join(base, 'repo');
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
      const job = join(base, 'repo.worktrees', 'job-b390');
      git('worktree', 'add', '-q', '-b', 'coding/b390', job);
      git('worktree', 'add', '-q', '-b', 'coding/other', join(base, 'repo.worktrees', 'job-other'));
      git('worktree', 'add', '-q', '-b', 'owner', join(repo, '.claude', 'worktrees', 'owner'));
      const { allowWrite, denyWrite } = jobSandbox(job, {}).filesystem;
      const common = join(repo, '.git');
      const own = join(common, 'worktrees', 'job-b390');
      // Claude Code lets a linked worktree's commands write the whole common Git folder on its own (checked 2026-12-14
      // with the bundled CLI): only the denials keep it out.
      const writable = (p: string) =>
        [...allowWrite, common].some((a) => !relative(a, p).startsWith('..')) &&
        !denyWrite.some((d) => !relative(d, p).startsWith('..'));
      for (const p of [
        join(job, 'src', 'a.ts'),
        join(own, 'objects', 'ab', 'cdef'),
        join(own, 'index'),
        join(own, 'index.lock'),
        join(own, 'HEAD'),
        join(own, 'logs', 'HEAD'),
        join(own, 'reftable', 'tables.list'),
      ])
        assert.ok(writable(p), `${p} is writable`);
      for (const p of [
        join(common, 'commondir'),
        join(common, 'config'),
        join(common, 'config.worktree'),
        join(common, 'hooks', 'pre-push'),
        join(common, 'HEAD'),
        join(common, 'packed-refs'),
        join(common, 'refs', 'heads', 'main'),
        join(common, 'info', 'attributes'),
        join(own, 'commondir'),
        join(own, 'config.worktree'),
        join(own, 'gitdir'),
        join(common, 'worktrees', 'job-other', 'commondir'),
        join(common, 'worktrees', 'job-other', 'index'),
        join(common, 'worktrees', 'owner', 'config.worktree'),
        join(common, 'refs', 'replace', 'f'.repeat(40)),
        join(common, 'rebase-merge', 'git-rebase-todo'),
        join(common, 'objects', 'ab', 'cdef'),
        join(common, 'objects', 'info', 'alternates'),
        join(own, 'objects', 'info', 'alternates'),
        join(common, 'refs', 'heads', 'coding', 'b390'),
        join(common, 'refs', 'heads', 'made-later'),
        join(common, 'logs', 'refs', 'heads', 'coding', 'b390'),
      ])
        assert.ok(!writable(p), `${p} is not writable`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("refuses the loose file of a branch kept only in packed-refs (the owner's main after git gc), and its own branch", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sandbox-')));
    try {
      const repo = join(base, 'repo');
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
      git('branch', 'keep');
      const job = join(base, 'repo.worktrees', 'job-b390');
      git('worktree', 'add', '-q', '-b', 'coding/b390', job);
      git('pack-refs', '--all');
      const { denyWrite } = jobSandbox(job, {}).filesystem;
      const heads = join(repo, '.git', 'refs', 'heads');
      // B-392: the whole refs folder is refused, the job's own branch too (NERV moves it after the run).
      for (const ref of ['main', 'keep', join('coding', 'b390')])
        assert.ok(
          denyWrite.some((d) => !relative(d, join(heads, ref)).startsWith('..')),
          `${ref} is refused`,
        );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses to sandbox a linked worktree outside the coding-job layout', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sandbox-')));
    try {
      const repo = join(base, 'repo');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init',
      ]);
      execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'x', join(base, 'elsewhere')], { stdio: 'pipe' });
      assert.throws(() => jobSandbox(join(base, 'elsewhere'), {}), /coding-job worktree/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses a worktree whose .git file the job pointed at another Git folder', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sandbox-')));
    try {
      const repo = join(base, 'repo');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init',
      ]);
      const job = join(base, 'repo.worktrees', 'job-b390');
      execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'coding/b390', job], { stdio: 'pipe' });
      execFileSync('git', ['init', '-q', join(base, 'other')]);
      writeFileSync(join(job, '.git'), `gitdir: ${join(base, 'other', '.git')}\n`);
      assert.throws(() => jobSandbox(job, {}), /\.git file/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
