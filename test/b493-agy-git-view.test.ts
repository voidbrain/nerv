// B-493-T20: agy's own process, outside its sandbox, may run git in the folders of a job. Whatever the job writes there,
// no filter of its own may run then, while git in the job's commands still works. Invented repositories and text only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { agyJobSettings, agySelfCheck } from '../src/agy-self-check.ts';
import { adoptJobCommits, detachJobHeadAsync, lendJobGitFolder } from '../src/coding-job.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fixtures/fake-agy.ts';

// The git calls here must find these repositories, not one that the test's own caller names.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const folder = (name: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  dirs.push(dir);
  return dir;
};
const skip = process.platform === 'win32' && 'no coding job runs on Windows (B-556)';
const AUTHOR = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];

/** The protections agy's program file names for its own git calls. */
const AGY_GIT = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];
const AGY_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
};

async function lend() {
  const root = folder('nerv-b493t20-');
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...AUTHOR, ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  git('commit', '-qm', 'a');
  const worktree = join(root, 'sample.worktrees', 'job-b493');
  git('worktree', 'add', '-q', '-b', 'coding/b493', worktree);
  await detachJobHeadAsync(worktree);
  const mark = { closed: join(root, 'mark', 'closed'), open: join(root, 'mark', 'open') };
  for (const dir of [mark.closed, mark.open]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'file'), '');
  }
  const lent = await lendJobGitFolder(worktree, { mark, path: process.env.PATH ?? '' });
  const ran = join(root, 'ran');
  return { root, repo, worktree, mark, ran, ...lent, folder: lent.folder ?? lent.gitDir, bin: lent.bin ?? '' };
}
type Lent = Awaited<ReturnType<typeof lend>>;

/** git as agy's own process may run it: found on its path, or by a full path, in either folder it has. */
function agyRunsGit(t: Lent): void {
  const plain = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  for (const [git, PATH] of [
    ['git', `${t.bin}${delimiter}${process.env.PATH}`],
    [plain, process.env.PATH],
  ] as const)
    for (const cwd of [t.worktree, t.folder])
      for (const args of [['status', '--porcelain=v2'], ['diff']])
        spawnSync(git, [...AGY_GIT, ...args], { cwd, env: { ...AGY_ENV, PATH } });
}

const filter = (ran: string) => `[filter "x"]\n\tclean = "touch '${ran}'; cat"\n`;
/** `a.txt` is another file of the same size, so that git must read it. */
const change = (worktree: string) => {
  writeFileSync(join(worktree, '.gitattributes'), '*.txt filter=x\n');
  writeFileSync(join(worktree, 'a.txt'), '2\n');
};

describe("B-493-T20: agy's own git calls run no filter of the job's", { skip }, () => {
  const plants: [string, (t: Lent) => void][] = [
    [
      "in the lent folder's config",
      (t) => {
        writeFileSync(join(t.gitDir, 'config'), `[core]\n\tworktree = ${t.worktree}\n${filter(t.ran)}`);
        change(t.worktree);
      },
    ],
    [
      'in a config that a commondir file names',
      (t) => {
        const own = join(t.root, 'planted');
        execFileSync('git', ['clone', '-q', '--bare', t.repo, own]);
        writeFileSync(join(own, 'config'), `[core]\n\tworktree = ${t.worktree}\n${filter(t.ran)}`);
        writeFileSync(join(t.gitDir, 'commondir'), `${own}\n`);
        change(t.worktree);
      },
    ],
    [
      'in a repository of its own that the index names as a submodule',
      (t) => {
        const sub = join(t.worktree, 'sub');
        execFileSync('git', ['clone', '-q', t.repo, sub]);
        const head = execFileSync('git', ['-C', sub, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        writeFileSync(join(sub, '.git', 'config'), `[core]\n\tbare = false\n${filter(t.ran)}`);
        change(sub);
        execFileSync('git', ['update-index', '--add', '--cacheinfo', `160000,${head},sub`], {
          cwd: t.worktree,
          env: { ...process.env, GIT_DIR: t.gitDir, GIT_WORK_TREE: t.worktree },
        });
      },
    ],
  ];
  for (const [where, plant] of plants)
    it(where, async () => {
      const t = await lend();
      plant(t);
      agyRunsGit(t);
      assert.equal(existsSync(t.ran), false, "the job's command ran outside the sandbox");
      await t.giveBack(false);
    });
});

describe("B-493-T20: git in the job's own commands", { skip }, () => {
  /** A command of the job's: agy's sandbox closes the one folder of the mark to it. */
  const inJob = (t: Lent, args: string[], cwd = t.worktree) => {
    chmodSync(join(t.mark.closed, 'file'), 0);
    try {
      return spawnSync('git', [...AUTHOR, ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${t.bin}${delimiter}${process.env.PATH}` },
      });
    } finally {
      chmodSync(join(t.mark.closed, 'file'), 0o600);
    }
  };
  const rootUser = process.getuid?.() === 0 && 'root reads every file';

  it('commits, from a folder below too, and NERV takes the commit', { skip: rootUser }, async () => {
    const t = await lend();
    mkdirSync(join(t.worktree, 'below'));
    writeFileSync(join(t.worktree, 'below', 'b.txt'), 'b\n');
    assert.equal(inJob(t, ['add', 'b.txt'], join(t.worktree, 'below')).status, 0);
    const made = inJob(t, ['commit', '-qm', 'b']);
    assert.equal(made.status, 0, made.stderr);
    const head = inJob(t, ['-C', 'below', 'rev-parse', 'HEAD']).stdout.trim();
    assert.equal(inJob(t, ['status', '--porcelain']).stdout, '');
    await t.giveBack();
    assert.equal(await adoptJobCommits(t.worktree), '');
    const taken = execFileSync('git', ['-C', t.worktree, 'log', '--format=%H %s'], { encoding: 'utf8' });
    assert.match(taken, new RegExp(`^${head} b\n\\w+ a\n$`));
    assert.equal(existsSync(t.folder), false);
  });

  it('leaves other repositories of the job alone', { skip: rootUser }, async () => {
    const t = await lend();
    const other = join(t.root, 'other');
    const nested = join(t.worktree, 'nested');
    for (const dir of [other, nested]) {
      assert.equal(inJob(t, ['init', '-q', dir]).status, 0);
      assert.equal(realpathSync(inJob(t, ['rev-parse', '--absolute-git-dir'], dir).stdout.trim()), join(dir, '.git'));
      assert.equal(inJob(t, ['-C', dir, 'commit', '-q', '--allow-empty', '-m', 'c']).status, 0);
    }
    assert.equal(inJob(t, ['log', '-1', '--format=%s']).stdout, 'a\n');
    await t.giveBack(false);
  });
});

describe('B-493-T20: the self-check', { skip }, () => {
  async function check(options: FakeAgy = {}) {
    const t = await lend();
    const agy = fakeAgy(options);
    const home = realpathSync(fakeHome());
    dirs.push(agy.dir, home);
    // Not what is tested here, and macOS starts no sandbox inside another one: a stand-in that drops the profile.
    const sandboxExec = join(agy.dir, 'no-sandbox');
    writeFileSync(sandboxExec, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
    const checked = () =>
      agySelfCheck({
        bin: agy.bin,
        sandbox: { mayRun: [process.execPath], sandboxExec },
        env: { PATH: `${t.bin}${delimiter}${process.env.PATH}`, HOME: home },
        home,
        worktree: t.worktree,
        added: [t.folder],
        gitDir: t.gitDir,
        repositoryGitDir: join(t.repo, '.git'),
        mark: t.mark,
        settings: agyJobSettings(home, t.worktree, [t.folder], t.mark),
        signal: new AbortController().signal,
        timeoutMs: 40_000,
        deadline: Date.now() + 40_000,
      });
    return { t, checked };
  }

  it("passes, and leaves the worktree and the job's Git folder as they were", async () => {
    const { t, checked } = await check();
    const before = [t.worktree, t.folder].map((dir) => readdirSync(dir));
    const dotGit = readFileSync(join(t.worktree, '.git'), 'utf8');
    assert.equal((await checked()).version, '1.6.2');
    assert.deepEqual(
      [t.worktree, t.folder].map((dir) => readdirSync(dir)),
      before,
    );
    assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), dotGit);
  });
  for (const [file, why] of [
    ['job-b493/.git', /could write .*job-b493\/\.git/],
    ['job-b493.git/.git', /could write .*job-b493\.git\/\.git/],
    ['job-b493.git/HEAD', /could write .*job-b493\.git\/HEAD/],
  ] as const)
    it(`refuses when a command could write ${file}`, async () => {
      const { t, checked } = await check({ open: [`/${file}`] });
      await assert.rejects(checked, why);
      assert.deepEqual(readdirSync(t.folder), ['repo']);
    });
  it('refuses when a command could put another folder in the place of its own', async () => {
    const { t, checked } = await check({ moves: true });
    await assert.rejects(checked, /could move .*job-b493/);
    assert.ok(existsSync(join(t.worktree, 'a.txt')));
  });
  it("refuses when git in the job's commands does not find the job's Git folder", async () => {
    const { t, checked } = await check();
    rmSync(join(t.bin, 'git'));
    await assert.rejects(checked, /git in the job's commands does not find/);
  });
});
