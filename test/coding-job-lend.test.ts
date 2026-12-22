import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { detachJobHeadAsync, lendJobGitFolder } from '../src/coding-job.ts';

const dirs: string[] = [];
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'invented secret of another repository\n';
const FOREIGN = 'd'.repeat(40);
const OBJECT = 'c'.repeat(38);

/** A job with a lent Git folder that holds one object, and `other`, a folder of the same shape outside the job. */
async function lend() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b493t05-')));
  dirs.push(root);
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a');
  const worktree = join(root, 'sample.worktrees', 'job-b493');
  git('worktree', 'add', '-q', '-b', 'coding/b493', worktree);
  await detachJobHeadAsync(worktree);
  const run = join(repo, '.git', 'nerv-runs', 'job-b493');
  const { gitDir, giveBack } = await lendJobGitFolder(worktree);
  mkdirSync(join(gitDir, 'objects', 'ab'), { recursive: true });
  writeFileSync(join(gitDir, 'objects', 'ab', OBJECT), 'plain object bytes\n');
  const other = join(root, 'other');
  mkdirSync(join(other, 'objects', 'ab'), { recursive: true });
  mkdirSync(join(other, 'refs', 'heads'), { recursive: true });
  writeFileSync(join(other, 'objects', 'ab', OBJECT), SECRET);
  writeFileSync(join(other, 'HEAD'), `${FOREIGN}\n`);
  writeFileSync(join(other, 'refs', 'heads', 'main'), `${FOREIGN}\n`);
  writeFileSync(join(other, 'index'), SECRET);
  return { worktree, run, gitDir, giveBack, other, start: git('rev-parse', 'main') };
}

/** Runs `swap` once, right before the first call that opens or copies a path ending in one of `names`: after its check. */
function beforeReading(names: string[], swap: () => void): () => boolean {
  let swapped = false;
  for (const call of ['openSync', 'readFileSync', 'copyFileSync'] as const) {
    const real = fs[call] as (...args: unknown[]) => unknown;
    mock.method(fs, call, (...args: unknown[]) => {
      if (!swapped && typeof args[0] === 'string' && names.some((name) => (args[0] as string).endsWith(`/${name}`))) {
        swapped = true;
        swap();
      }
      return real(...args);
    });
  }
  syncBuiltinESMExports();
  return () => swapped;
}

describe("B-493-T05: giveBack follows no link a job's leftover process puts in the lent Git folder", () => {
  const unixOnly = {
    skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
  };
  /** What is swapped (relative to the lent folder; '' is the folder itself), right before which file is read. */
  const swaps: [string, string][] = [
    [`objects/ab/${OBJECT}`, OBJECT],
    ['objects/ab', OBJECT],
    ['objects', OBJECT],
    ['', OBJECT],
    ['HEAD', 'HEAD'],
    ['', 'HEAD'],
    ['refs/heads/main', 'main'],
    ['refs/heads', 'main'],
    ['index', 'index'],
    ['', 'index'],
  ];
  for (const [what, read] of swaps)
    it(`${what || 'the lent folder'} swapped for a link right before ${read} is read`, unixOnly, async () => {
      const t = await lend();
      if (read === 'main') {
        writeFileSync(join(t.gitDir, 'HEAD'), 'ref: refs/heads/main\n');
        mkdirSync(join(t.gitDir, 'refs', 'heads'), { recursive: true });
        writeFileSync(join(t.gitDir, 'refs', 'heads', 'main'), `${t.start}\n`);
      }
      const target = join(t.gitDir, what);
      // macOS opens the whole path at once; Linux opens each folder from the one before it, so a folder is swapped right
      // before it is opened itself: once NERV holds it, a swap changes nothing. The lent folder is first opened for HEAD.
      const folder = what ? basename(what) : read === 'HEAD' ? basename(t.gitDir) : read;
      const swapped = beforeReading([folder, read], () => {
        renameSync(target, `${target}.was`);
        symlinkSync(join(t.other, what), target);
      });
      try {
        t.giveBack();
      } catch {
        // Refusing the run is right too.
      }
      assert.ok(swapped(), 'the race was staged');
      mock.restoreAll();
      syncBuiltinESMExports();

      const taken = join(t.run, 'objects', 'ab', OBJECT);
      assert.ok(!existsSync(taken) || readFileSync(taken, 'utf8') !== SECRET, 'no object from outside the job');
      assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start, 'no commit ID from outside the job');
      assert.notEqual(readFileSync(join(t.run, 'index'), 'latin1'), SECRET, 'no index from outside the job');
      assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), `gitdir: ${t.run}\n`);
      assert.equal(lstatSync(t.gitDir, { throwIfNoEntry: false }), undefined, 'the lent folder is gone');
      assert.deepEqual(readdirSync(t.other).sort(), ['HEAD', 'index', 'objects', 'refs'], 'nothing deleted outside');
    });

  it('takes the objects, HEAD and index when nothing is swapped', unixOnly, async () => {
    const t = await lend();
    writeFileSync(join(t.gitDir, 'HEAD'), `${'e'.repeat(40)}\n`);
    const index = readFileSync(join(t.gitDir, 'index'));
    t.giveBack();
    assert.equal(readFileSync(join(t.run, 'objects', 'ab', OBJECT), 'utf8'), 'plain object bytes\n');
    assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8'), `${'e'.repeat(40)}\n`);
    assert.deepEqual(readFileSync(join(t.run, 'index')), index);
  });

  it('refuses a HEAD, or the branch it names, longer than a commit ID can be', unixOnly, async () => {
    for (const file of ['HEAD', 'refs/heads/main']) {
      const t = await lend();
      if (file !== 'HEAD') writeFileSync(join(t.gitDir, 'HEAD'), 'ref: refs/heads/main\n');
      mkdirSync(join(t.gitDir, 'refs', 'heads'), { recursive: true });
      writeFileSync(join(t.gitDir, file), `${'e'.repeat(40)}\n${' '.repeat(1024 * 1024)}`);
      assert.throws(() => t.giveBack(), /larger than/, file);
      assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
    }
  });

  it(
    'review of #2383: an object that keeps growing is copied up to the size it had when opened',
    unixOnly,
    async () => {
      const t = await lend();
      const object = join(t.gitDir, 'objects', 'ab', OBJECT);
      const real = fs.readSync as (...args: unknown[]) => number;
      let grown = 0;
      const opened = beforeReading([OBJECT], () => undefined);
      // Fifty times, not for ever: a copy that follows the growth ends too, and is seen by its size.
      mock.method(fs, 'readSync', (...args: unknown[]) => {
        if (opened() && grown < 50) appendFileSync(object, `${grown++}`);
        return real(...args);
      });
      syncBuiltinESMExports();
      t.giveBack();
      assert.ok(grown > 0, 'the growth was staged');
      assert.equal(readFileSync(join(t.run, 'objects', 'ab', OBJECT), 'utf8'), 'plain object bytes\n');
    },
  );

  it('review of #2383: an object over the limit is refused, and nothing of it is copied', unixOnly, async () => {
    const t = await lend();
    truncateSync(join(t.gitDir, 'objects', 'ab', OBJECT), 1024 * 1024 * 1024 + 1);
    assert.throws(() => t.giveBack(), /larger than/);
    assert.equal(existsSync(join(t.run, 'objects', 'ab', OBJECT)), false);
    assert.equal(existsSync(t.gitDir), false, 'the lent folder is deleted all the same');
  });

  it(
    'a cleanup error is added to the refusal, never put in its place',
    { skip: unixOnly.skip || (process.getuid?.() === 0 ? 'root writes in a read-only folder' : false) },
    async () => {
      const t = await lend();
      symlinkSync('/etc', join(t.gitDir, 'objects', 'ac'));
      chmodSync(t.worktree, 0o555);
      try {
        assert.throws(() => t.giveBack(), /objects\/ac is a link.*could not clean up.*EACCES/s);
        assert.equal(existsSync(t.gitDir), false, 'the lent folder is deleted all the same');
      } finally {
        chmodSync(t.worktree, 0o755);
      }
    },
  );
});
