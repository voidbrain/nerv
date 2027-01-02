import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { after, describe, it } from 'node:test';
import { detachJobHead } from '../src/coding-job.ts';
import { JOB_RULES, jobCommandVerdict, jobSandbox, jobToolchainReads } from '../src/job-commands.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-job-commands-'));
const worktree = join(root, 'wt');
mkdirSync(join(worktree, 'tools'), { recursive: true });
symlinkSync(root, join(worktree, 'out'));
after(() => rmSync(root, { recursive: true, force: true }));

it('B-666: a job says what its change repairs, or its pull request stays red where a project asks for it', () => {
  assert.match(JOB_RULES, /docs\/agents\/repairs\.md.*eight lines.*"No repair: <what it is>"/);
});

describe('B-375: the commands a coding job may run', () => {
  for (const command of [
    'npm test',
    'npm run check:fast',
    'npm ci --offline --ignore-scripts', // B-473: the only npm ci a job runs; install scripts stay off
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
    ['npm ci --offline', /--ignore-scripts/], // B-473: a package's install scripts never run in the job sandbox
    ['npm ci --ignore-scripts', /npm runs only/],
    ['npm ci --offline --ignore-scripts --registry=x', /npm runs only/],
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

  it('B-452-T06: the job rules say a commit that names files is refused, and what to do in its place', () => {
    assert.match(JOB_RULES, /git commit --only <file> and git commit <file> are refused/);
    assert.match(
      JOB_RULES,
      /git add only those files, git restore --staged any other, then git commit -m "…" with no file/,
    );
  });
});

describe("B-524: a job's worktree starts without node_modules, so it installs before its first npm check", () => {
  const fresh = join(root, 'fresh');
  mkdirSync(fresh);
  const lock = {
    name: 'x',
    lockfileVersion: 3,
    packages: { '': { name: 'x' }, 'node_modules/a': { version: '1.0.0' } },
  };
  writeFileSync(join(fresh, 'package-lock.json'), JSON.stringify(lock));

  it('refuses npm test and npm run before the install, naming the install command', () => {
    for (const command of ['npm test', 'npm run check:fast']) {
      const v = jobCommandVerdict(command, fresh);
      assert.equal(v.ok, false, command);
      assert.match((v as { why: string }).why, /no node_modules yet: run npm ci --offline --ignore-scripts first/);
    }
  });

  it('allows the install itself, and npm checks once node_modules exists', () => {
    assert.deepEqual(jobCommandVerdict('npm ci --offline --ignore-scripts', fresh), { ok: true });
    mkdirSync(join(fresh, 'node_modules'));
    try {
      assert.deepEqual(jobCommandVerdict('npm run check:fast', fresh), { ok: true });
    } finally {
      rmSync(join(fresh, 'node_modules'), { recursive: true });
    }
  });

  it('allows npm checks in a repository whose lockfile lists no package (nothing to install)', () => {
    const bare = join(root, 'bare');
    mkdirSync(bare);
    writeFileSync(join(bare, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }));
    assert.deepEqual(jobCommandVerdict('npm test', bare), { ok: true });
  });

  it('the job rules say the worktree starts without node_modules and how to install', () => {
    assert.match(
      JOB_RULES,
      /The worktree starts without node_modules: run npm ci --offline --ignore-scripts before the first npm test or npm run/,
    );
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
      detachJobHead(job); // B-452-T03: as before a run, which the sandbox is for
      git('worktree', 'add', '-q', '-b', 'coding/other', join(base, 'repo.worktrees', 'job-other'));
      detachJobHead(join(base, 'repo.worktrees', 'job-other'));
      git('worktree', 'add', '-q', '-b', 'owner', join(repo, '.claude', 'worktrees', 'owner'));
      const { allowWrite, denyWrite } = jobSandbox(job, {}).filesystem;
      const common = join(repo, '.git');
      const own = join(common, 'nerv-runs', 'job-b390');
      const registered = join(common, 'worktrees', 'job-b390');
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
        join(own, 'HEAD.lock'),
        join(own, 'ORIG_HEAD'),
        join(own, 'COMMIT_EDITMSG'),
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
        join(own, 'config'),
        join(own, 'reftable', 'tables.list'),
        // B-452-T03: the registered admin folder, which every git process of the repository reads.
        ...['HEAD', 'HEAD.lock', 'index', 'logs/HEAD', 'commondir', 'gitdir', 'objects/ab/cdef'].map((f) =>
          join(registered, f),
        ),
        join(common, 'nerv-runs', 'job-other', 'HEAD'),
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
      detachJobHead(job); // B-452-T03: as before a run, which the sandbox is for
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

describe("B-452-T03: the job's .git file names its run folder", unixOnly, () => {
  it('refuses to sandbox a job whose .git file names the registered admin folder', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sandbox-')));
    try {
      const repo = join(base, 'repo');
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
      const job = join(base, 'repo.worktrees', 'job-b452');
      git('worktree', 'add', '-q', '-b', 'coding/b452', job);
      detachJobHead(job);
      assert.doesNotThrow(() => jobSandbox(job, {}));
      writeFileSync(join(job, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'job-b452')}\n`);
      assert.throws(() => jobSandbox(job, {}), /\.git file/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe(
  'B-390-T02: a job reads only its own admin folder and the shared Git objects, refs and config',
  unixOnly,
  () => {
    it("reads no other job's admin folder, worktree index or the rest of the common Git folder", () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-reads-')));
      try {
        const repo = join(base, 'repo');
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
        execFileSync('git', ['init', '-q', '-b', 'main', repo]);
        git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
        const job = join(base, 'repo.worktrees', 'job-b390');
        git('worktree', 'add', '-q', '-b', 'coding/b390', job);
        detachJobHead(job); // B-452-T03: as before a run, which the sandbox is for
        git('worktree', 'add', '-q', '-b', 'coding/other', join(base, 'repo.worktrees', 'job-other'));
        const { allowRead } = jobSandbox(job, {}).filesystem;
        const common = join(repo, '.git');
        const own = join(common, 'nerv-runs', 'job-b390');
        const registered = join(common, 'worktrees', 'job-b390');
        const readable = (p: string) => allowRead.some((a) => !relative(a, p).startsWith('..'));
        for (const p of [
          join(job, 'src', 'a.ts'),
          join(own, 'index'),
          join(own, 'HEAD'),
          join(own, 'objects', 'ab', 'cdef'),
          join(common, 'objects', 'ab', 'cdef'),
          join(common, 'refs', 'heads', 'main'),
          join(common, 'packed-refs'),
          join(common, 'config'),
        ])
          assert.ok(readable(p), `${p} is readable`);
        for (const p of [
          join(registered, 'index'),
          join(common, 'nerv-runs', 'job-other', 'index'),
          join(common, 'worktrees', 'job-other', 'index'),
          join(common, 'worktrees', 'job-other', 'objects', 'ab', 'cdef'),
          join(common, 'worktrees', 'job-other', 'HEAD'),
          join(common, 'worktrees', 'owner', 'index'),
          join(common, 'hooks', 'pre-push'),
          join(common, 'index'),
        ])
          assert.ok(!readable(p), `${p} is not readable`);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    it("drops a common Git folder that lies inside NERV's data home", () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-reads-')));
      try {
        const home = join(base, 'home');
        const repo = join(home, '.nerv-app', 'repo');
        mkdirSync(repo, { recursive: true });
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
        execFileSync('git', ['init', '-q', '-b', 'main', repo]);
        git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
        const job = join(home, '.nerv-app', 'repo.worktrees', 'job-b390');
        git('worktree', 'add', '-q', '-b', 'coding/b390', job);
        detachJobHead(job); // B-452-T03: as before a run, which the sandbox is for
        const { allowRead } = jobSandbox(job, { HOME: home, PATH: '/usr/bin' }).filesystem;
        assert.ok(!allowRead.some((a) => !relative(join(repo, '.git'), a).startsWith('..')));
        assert.ok(!allowRead.some((a) => !relative(a, join(repo, '.git', 'objects')).startsWith('..')));
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  },
);

describe('B-378-T02: a job reads in the home folder only its worktree and toolchain', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-reads-')));
  after(() => rmSync(home, { recursive: true, force: true }));
  const nerv = join(home, '.nerv');
  // Every allowed path exists: an entry that does not is dropped (B-378-T02 review, item 2).
  for (const d of ['.npm', '.config/git', '.config/gh', '.nerv-app/bin', '.nerv/bin', '.ssh', '.claude', 'bin'])
    mkdirSync(join(home, d), { recursive: true });
  for (const f of ['.gitconfig', '.config/git/config']) writeFileSync(join(home, f), '');

  it('denies the home folder and NERV_HOME elsewhere; reads again the worktree and the toolchain', () => {
    const elsewhere = join(home, '..', 'nerv-data-elsewhere');
    const box = jobSandbox(join(home, 'wt'), { HOME: home, NERV_HOME: elsewhere, PATH: '/usr/bin' });
    assert.deepEqual(box.filesystem.denyRead, [home, join(home, '..', 'nerv-data-elsewhere')]);
    assert.ok(box.filesystem.allowRead.includes(join(home, 'wt')));
    assert.ok(box.filesystem.allowRead.includes(join(home, '.npm')));
    assert.ok(box.filesystem.allowRead.includes(join(home, '.gitconfig')));
    assert.ok(!('jobDenyRead' in box));
  });

  it("drops a PATH entry that is the home folder, holds NERV's data or a credential store, or lies inside one", () => {
    const path = [
      home,
      join(home, '.config'),
      join(home, '.nerv-app', 'bin'),
      join(nerv, 'bin'),
      join(home, '.ssh'),
      join(home, '.claude'),
      join(home, 'bin'),
      '/usr/bin',
      'relative/bin',
    ].join(delimiter);
    const reads = jobToolchainReads({ HOME: home, NERV_HOME: nerv, PATH: path }, []);
    assert.ok(reads.includes(join(home, 'bin')), 'a tool folder under the home folder');
    for (const p of [
      home,
      join(home, '.config'),
      join(home, '.nerv-app', 'bin'),
      join(nerv, 'bin'),
      join(home, '.ssh'),
    ])
      assert.ok(!reads.includes(p), `${p} stays denied`);
    // ~/.claude holds the CLI's sign-in tokens.
    assert.ok(!reads.includes(join(home, '.claude')));
    // Outside the home folder nothing needs reading again, and a relative entry names nothing.
    assert.ok(!reads.includes('/usr/bin') && !reads.some((p) => p.includes('relative')));
  });

  it('keeps the credential files beside the Git config denied', () => {
    const reads = jobToolchainReads({ HOME: home, PATH: '' }, []);
    assert.ok(reads.includes(join(home, '.config', 'git', 'config')));
    for (const p of [
      join(home, '.git-credentials'),
      join(home, '.config', 'git'),
      join(home, '.config', 'git', 'credentials'),
    ])
      assert.ok(!reads.some((r) => r === p), `${p} stays denied`);
  });

  it("reads again only the Node install's bin and lib/node_modules, not a generic prefix such as ~/.local", () => {
    const prefix = join(home, '.local');
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    mkdirSync(join(prefix, 'lib', 'node_modules', 'npm'), { recursive: true });
    mkdirSync(join(prefix, 'share', 'keyrings'), { recursive: true });
    writeFileSync(join(prefix, 'bin', 'node'), '');
    const reads = jobToolchainReads({ HOME: home, PATH: '' }, [], join(prefix, 'bin', 'node'));
    assert.ok(reads.includes(join(prefix, 'bin')));
    assert.ok(reads.includes(join(prefix, 'lib', 'node_modules')));
    assert.ok(!reads.includes(prefix), 'the whole prefix stays denied');
    assert.ok(!reads.some((p) => p.startsWith(join(prefix, 'share'))));
  });

  it('drops a PATH entry that does not exist or is a dangling link, instead of allowing it unresolved', () => {
    symlinkSync(join(home, '.aws'), join(home, 'awslink'));
    const path = [join(home, 'awslink'), join(home, 'not-there'), join(home, 'bin')].join(delimiter);
    const reads = jobToolchainReads({ HOME: home, PATH: path }, [join(home, 'gone')]);
    assert.ok(reads.includes(join(home, 'bin')));
    for (const p of ['awslink', 'not-there', 'gone', '.aws'])
      assert.ok(!reads.includes(join(home, p)), `${p} is not on the allow list`);
  });

  it('reads nothing again without a home folder', () => {
    assert.deepEqual(jobToolchainReads({ PATH: '/usr/bin' }, []), []);
  });
});
