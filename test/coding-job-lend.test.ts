import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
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
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { adoptJobCommits, detachJobHeadAsync, lendJobGitFolder } from '../src/coding-job.ts';

const dirs: string[] = [];
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'invented secret of another repository\n';
const FOREIGN = 'd'.repeat(40);
const OBJECT = 'c'.repeat(38);

/**
 * With this commit time the start commit is abf21518…, so Git keeps it in objects/ab, beside the invented object. Its
 * number depends on the second it is made: about one in 256 lands there (CI, 2026-12-24T00:42:35Z).
 */
const START_IN_AB = '1798072955 +0000';

/**
 * A job with a lent Git folder that holds one object, and `other`, a folder of the same shape outside the job. `date`
 * sets the time of the start commit.
 */
async function lend(date?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b493t05-')));
  dirs.push(root);
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a'], {
    env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  });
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
        await t.giveBack();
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
    await t.giveBack();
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
      await assert.rejects(async () => t.giveBack(), /larger than/, file);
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
      await t.giveBack();
      assert.ok(grown > 0, 'the growth was staged');
      assert.equal(readFileSync(join(t.run, 'objects', 'ab', OBJECT), 'utf8'), 'plain object bytes\n');
    },
  );

  it('review of #2383: an object over the limit is refused, and nothing of it is copied', unixOnly, async () => {
    const t = await lend();
    truncateSync(join(t.gitDir, 'objects', 'ab', OBJECT), 1024 * 1024 * 1024 + 1);
    await assert.rejects(async () => t.giveBack(), /larger than/);
    assert.equal(existsSync(join(t.run, 'objects', 'ab', OBJECT)), false);
    assert.equal(existsSync(t.gitDir), false, 'the lent folder is deleted all the same');
  });

  it(
    'a cleanup error is added to the refusal, never put in its place',
    { skip: unixOnly.skip || (process.getuid?.() === 0 ? 'root writes in a read-only folder' : false) },
    async () => {
      const t = await lend();
      // A folder name no real object took: the start commit's object ID differs in every run.
      const free = ['ac', 'ad', 'ae', 'af'].find((p) => !existsSync(join(t.gitDir, 'objects', p)))!;
      symlinkSync('/etc', join(t.gitDir, 'objects', free));
      chmodSync(t.worktree, 0o555);
      try {
        await assert.rejects(async () => t.giveBack(), /objects\/a[c-f] is a link.*could not clean up.*EACCES/s);
        assert.equal(existsSync(t.gitDir), false, 'the lent folder is deleted all the same');
      } finally {
        chmodSync(t.worktree, 0o755);
      }
    },
  );
});

/** Runs git inside a lent Git folder and its worktree, as the coding agent does during its run. */
function lentGit(worktree: string, gitDir: string): (...args: string[]) => string {
  return (...args: string[]) =>
    execFileSync('git', args, {
      cwd: worktree,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        GIT_DIR: gitDir,
        GIT_WORK_TREE: worktree,
        GIT_CONFIG_NOSYSTEM: '1',
      },
    }).trim();
}

describe('B-493-T11: giveBack takes packed branches and never loses commits in silence', () => {
  const unixOnly = {
    skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
  };

  it('takes a commit whose branch is in packed-refs with loose objects', unixOnly, async () => {
    const t = await lend();
    // Only the invented object: a real one, such as the start commit, can be in the same folder.
    rmSync(join(t.gitDir, 'objects', 'ab', OBJECT));
    const jobGit = lentGit(t.worktree, t.gitDir);
    jobGit('checkout', '-q', '-b', 'work/feature');
    writeFileSync(join(t.worktree, 'a.txt'), '2\n');
    jobGit('add', 'a.txt');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'two');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'tag', '-a', 'v0', '-m', 'start tag', t.start);
    const commit = jobGit('rev-parse', 'HEAD');
    jobGit('pack-refs', '--all');
    assert.equal(existsSync(join(t.gitDir, 'refs', 'heads', 'work', 'feature')), false);
    assert.match(readFileSync(join(t.gitDir, 'packed-refs'), 'utf8'), /refs\/heads\/work\/feature/);

    await t.giveBack();
    assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8'), `${commit}\n`);
    assert.equal(await adoptJobCommits(t.worktree), '');
    const repo = join(t.worktree, '..', '..', 'sample');
    assert.equal(execFileSync('git', ['-C', repo, 'rev-parse', 'coding/b493'], { encoding: 'utf8' }).trim(), commit);
  });

  it('refuses a new pack instead of losing packed commits, leaving the files in the worktree', unixOnly, async () => {
    const t = await lend();
    const jobGit = lentGit(t.worktree, t.gitDir);
    writeFileSync(join(t.worktree, 'a.txt'), 'packed work\n');
    jobGit('add', 'a.txt');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'packed');
    jobGit('repack', '-a', '-d', '-q');

    await assert.rejects(async () => t.giveBack(), /commits were not taken.*in a pack/i);
    assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
    assert.equal(readFileSync(join(t.worktree, 'a.txt'), 'utf8'), 'packed work\n');
    assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), `gitdir: ${t.run}\n`);
    assert.equal(existsSync(t.gitDir), false);
  });

  it(
    'refuses a HEAD whose branch is in neither refs/heads nor packed-refs, or holds broken text',
    unixOnly,
    async () => {
      for (const setup of [
        (gitDir: string) => writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/missing\n'),
        (gitDir: string) => {
          writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/missing\n');
          writeFileSync(join(gitDir, 'packed-refs'), `${'e'.repeat(40)} refs/heads/other\n`);
        },
        (gitDir: string) => writeFileSync(join(gitDir, 'HEAD'), 'not-a-commit\n'),
        (gitDir: string) => writeFileSync(join(gitDir, 'HEAD'), '\n'),
        (gitDir: string) => writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/../HEAD\n'),
        (gitDir: string) => {
          writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
          writeFileSync(join(gitDir, 'packed-refs'), 'not-a-commit refs/heads/main\n');
        },
      ]) {
        const t = await lend();
        setup(t.gitDir);
        await assert.rejects(async () => t.giveBack(), /commits were not taken/i);
        assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
        assert.equal(existsSync(t.gitDir), false);
      }
    },
  );

  it('ends normally when the job made no commit', unixOnly, async () => {
    const detached = await lend();
    await detached.giveBack();
    assert.equal(readFileSync(join(detached.run, 'HEAD'), 'utf8').trim(), detached.start);
    assert.equal(existsSync(detached.gitDir), false);

    const packed = await lend();
    const jobGit = lentGit(packed.worktree, packed.gitDir);
    jobGit('checkout', '-q', '-b', 'idle');
    jobGit('pack-refs', '--all');
    await packed.giveBack();
    assert.equal(readFileSync(join(packed.run, 'HEAD'), 'utf8').trim(), packed.start);
    assert.equal(existsSync(packed.gitDir), false);
  });

  it('allows a pack that was there from the start, and still refuses a new pack', unixOnly, async () => {
    const makePackedRepo = async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b493t11-')));
      dirs.push(root);
      const repo = join(root, 'sample');
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      for (let i = 0; i < 120; i++) writeFileSync(join(repo, `item-${i}.txt`), `line ${i}\n`);
      git('add', '.');
      git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'initial');
      const worktree = join(root, 'sample.worktrees', 'job-b493');
      git('worktree', 'add', '-q', '-b', 'coding/b493', worktree);
      await detachJobHeadAsync(worktree);
      const lent = await lendJobGitFolder(worktree);
      assert.ok(
        readdirSync(join(lent.gitDir, 'objects', 'pack')).some((f) => f.endsWith('.pack')),
        'fetch kept a pack before the job started',
      );
      return { repo, worktree, ...lent };
    };

    const ok = await makePackedRepo();
    const packDir = join(ok.gitDir, 'objects', 'pack');
    const pack = join(
      packDir,
      readdirSync(packDir).find((f) => f.endsWith('.pack'))!,
    );
    const old = new Date('2020-01-01T00:00:00Z');
    utimesSync(pack, old, old);
    const before = lstatSync(pack).mtimeMs;
    const okGit = lentGit(ok.worktree, ok.gitDir);
    writeFileSync(join(ok.worktree, 'item-0.txt'), 'updated\n');
    okGit('add', '-A');
    okGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'loose over start pack');
    assert.ok(lstatSync(pack).mtimeMs > before, 'git updated the start pack time');
    const commit = okGit('rev-parse', 'HEAD');
    await ok.giveBack();
    assert.equal(await adoptJobCommits(ok.worktree), '');
    assert.equal(execFileSync('git', ['-C', ok.repo, 'rev-parse', 'coding/b493'], { encoding: 'utf8' }).trim(), commit);

    const repacked = await makePackedRepo();
    const repackedGit = lentGit(repacked.worktree, repacked.gitDir);
    writeFileSync(join(repacked.worktree, 'item-0.txt'), 'repacked\n');
    repackedGit('add', 'item-0.txt');
    repackedGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'packed over start pack');
    repackedGit('repack', '-d', '-q');
    await assert.rejects(async () => repacked.giveBack(), /commits were not taken.*in a pack/i);
  });

  /** The lent folder without its invented object, and git as the job runs it. */
  const plainJob = async () => {
    const t = await lend();
    rmSync(join(t.gitDir, 'objects', 'ab', OBJECT));
    const jobGit = lentGit(t.worktree, t.gitDir);
    const commit = (text: string) => {
      writeFileSync(join(t.worktree, 'a.txt'), `${text}\n`);
      jobGit('add', 'a.txt');
      jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', text);
      return jobGit('rev-parse', 'HEAD');
    };
    const repo = join(t.worktree, '..', '..', 'sample');
    const branch = () => execFileSync('git', ['-C', repo, 'rev-parse', 'coding/b493'], { encoding: 'utf8' }).trim();
    return { ...t, repo, jobGit, commit, branch, packs: join(t.gitDir, 'objects', 'pack') };
  };

  it('B-493-T12: a job that made no commit but repacked its folder ends normally', unixOnly, async () => {
    for (const staged of [false, true]) {
      const t = await plainJob();
      if (staged) {
        writeFileSync(join(t.worktree, 'a.txt'), 'staged only\n');
        t.jobGit('add', 'a.txt');
      }
      t.jobGit('repack', '-a', '-d', '-q');
      assert.ok(readdirSync(t.packs).some((f) => f.endsWith('.pack')));
      await t.giveBack();
      await adoptJobCommits(t.worktree);
      assert.equal(t.branch(), t.start);
      // The worktree is whole: what the job changed can be committed there.
      const after = (...args: string[]) =>
        execFileSync('git', ['-C', t.worktree, ...args], { encoding: 'utf8' }).trim();
      assert.equal(readFileSync(join(t.worktree, 'a.txt'), 'utf8'), staged ? 'staged only\n' : '1\n');
      if (staged) after('add', 'a.txt');
      after('write-tree');
      after('fsck', '--connectivity-only');
    }
  });

  it('B-493-T12: leftovers of a pack do not refuse a commit whose objects are all loose', unixOnly, async () => {
    const t = await plainJob();
    const commit = t.commit('loose');
    for (const name of ['tmp_pack_Ab12Cd', 'tmp_idx_Ab12Cd', 'multi-pack-index', '.tmp-123-pack-x.pack'])
      writeFileSync(join(t.packs, name), 'left behind');
    await t.giveBack();
    assert.equal(await adoptJobCommits(t.worktree), '');
    assert.equal(t.branch(), commit);
  });

  it('B-493-T12: a commit on objects that are only in a pack is refused, and says so', unixOnly, async () => {
    const t = await plainJob();
    t.commit('packed');
    t.jobGit('repack', '-a', '-d', '-q');
    t.commit('loose on top');
    await assert.rejects(async () => {
      await t.giveBack();
      await adoptJobCommits(t.worktree);
    }, /commits were not taken.*in a pack/i);
    assert.equal(t.branch(), t.start);
    assert.equal(readFileSync(join(t.worktree, 'a.txt'), 'utf8'), 'loose on top\n');
    execFileSync('git', ['-C', t.repo, 'fsck', '--connectivity-only'], { stdio: 'pipe' });
  });

  it('B-493-T12: takes the commits of a branch with an unusual name, loose or in packed-refs', unixOnly, async () => {
    for (const name of ['fix#12', 'été/a+b@c', "it's,(ok)=1%"])
      for (const packed of [false, true]) {
        const t = await plainJob();
        t.jobGit('checkout', '-q', '-b', name);
        const commit = t.commit('odd');
        if (packed) t.jobGit('pack-refs', '--all');
        await t.giveBack();
        assert.equal(await adoptJobCommits(t.worktree), '');
        assert.equal(t.branch(), commit, name);
      }
  });

  it('B-493-T12: a no-break space at the end of a branch name is part of it, as for git', unixOnly, async () => {
    for (const packed of [false, true]) {
      const t = await plainJob();
      t.jobGit('branch', 'x');
      t.jobGit('checkout', '-q', '-b', 'x\u00a0');
      const commit = t.commit('beside x');
      if (packed) t.jobGit('pack-refs', '--all');
      await t.giveBack();
      assert.equal(await adoptJobCommits(t.worktree), '');
      assert.equal(t.branch(), commit, packed ? 'packed' : 'loose');
    }
  });

  it('B-493-T12: never takes a name that is no UTF-8 text for another branch', unixOnly, async () => {
    const t = await plainJob();
    t.jobGit('branch', 'x\ufffd');
    writeFileSync(join(t.gitDir, 'HEAD'), Buffer.from('ref: refs/heads/x\xff\n', 'latin1'));
    await assert.rejects(async () => t.giveBack(), /which is not a branch name.*commits were not taken/);
  });

  it('B-493-T12: reads packed-refs when only an empty folder has the branch name, as git does', unixOnly, async () => {
    const t = await plainJob();
    t.jobGit('checkout', '-q', '-b', 'idle');
    const commit = t.commit('packed name');
    t.jobGit('pack-refs', '--all');
    mkdirSync(join(t.gitDir, 'refs', 'heads', 'idle'), { recursive: true });
    assert.equal(t.jobGit('rev-parse', 'HEAD'), commit);
    await t.giveBack();
    assert.equal(await adoptJobCommits(t.worktree), '');
    assert.equal(t.branch(), commit);

    const gone = await plainJob();
    writeFileSync(join(gone.gitDir, 'HEAD'), 'ref: refs/heads/gone\n');
    mkdirSync(join(gone.gitDir, 'refs', 'heads', 'gone'), { recursive: true });
    await assert.rejects(async () => gone.giveBack(), /refs\/heads\/gone, which is in neither.*commits were not taken/);
  });

  it(
    'B-493-T12: says why git could not check the commits, and names a pack only when an object is missing',
    unixOnly,
    async () => {
      for (const [fails, said] of [
        ["echo 'fatal: Out of memory, malloc failed' >&2; exit 128", /not taken.*Out of memory/],
        ['kill -KILL $$', /not taken.*SIGKILL/],
      ] as const) {
        const t = await plainJob();
        t.commit('fine');
        await t.giveBack();
        const bin = mkdtempSync(join(tmpdir(), 'nerv-b493t12-bin-'));
        dirs.push(bin);
        const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
        writeFileSync(
          join(bin, 'git'),
          `#!/bin/sh\nfor a; do [ "$a" = rev-list ] && { ${fails}; }; done\nexec '${git}' "$@"\n`,
          { mode: 0o755 },
        );
        const path = process.env.PATH;
        process.env.PATH = `${bin}:${path}`;
        try {
          await assert.rejects(adoptJobCommits(t.worktree), (e: Error) => {
            assert.match(e.message, said);
            assert.doesNotMatch(e.message, /only in a pack/);
            return true;
          });
        } finally {
          process.env.PATH = path;
        }
        assert.equal(t.branch(), t.start);
      }
    },
  );

  it('B-493-T12: names a branch it cannot read, shortened and in printable text', unixOnly, async () => {
    for (const [head, said] of [
      ['ref: refs/heads/fix#13', /names refs\/heads\/fix#13, which is in neither/],
      [
        'ref: refs/heads/a..\u001b[31mb\u0007\u202ec',
        /names refs\/heads\/a\.\.\?\[31mb\?\?c, which is not a branch name/,
      ],
      [`ref: refs/heads/${'x'.repeat(900)}`, /names refs\/heads\/x{60,100}…, which/],
      ['ref: refs/tags/v1', /names refs\/tags\/v1, which is not a branch name/],
    ] as const) {
      const t = await lend();
      writeFileSync(join(t.gitDir, 'HEAD'), `${head}\n`);
      await assert.rejects(
        async () => t.giveBack(),
        (e: Error) => {
          assert.match(e.message, said);
          assert.match(e.message, /commits were not taken/);
          assert.doesNotMatch(e.message, /[\u0000-\u001f\u007f\u202e]/);
          return true;
        },
      );
    }
  });

  it('refuses packed-refs when replaced by a link, before or during the read', unixOnly, async () => {
    const before = await lend();
    writeFileSync(join(before.other, 'packed-refs'), `${FOREIGN} refs/heads/main\n`);
    writeFileSync(join(before.gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    symlinkSync(join(before.other, 'packed-refs'), join(before.gitDir, 'packed-refs'));
    await assert.rejects(async () => before.giveBack(), /packed-refs is a link/);
    assert.equal(readFileSync(join(before.run, 'HEAD'), 'utf8').trim(), before.start);
    assert.equal(existsSync(before.gitDir), false);
    assert.equal(existsSync(join(before.other, 'packed-refs')), true);

    const during = await lend();
    writeFileSync(join(during.other, 'packed-refs'), `${FOREIGN} refs/heads/main\n`);
    writeFileSync(join(during.gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    const target = join(during.gitDir, 'packed-refs');
    writeFileSync(target, `${'e'.repeat(40)} refs/heads/main\n`);
    const swapped = beforeReading(['packed-refs'], () => {
      renameSync(target, `${target}.was`);
      symlinkSync(join(during.other, 'packed-refs'), target);
    });
    await assert.rejects(async () => during.giveBack());
    assert.ok(swapped(), 'the race on packed-refs was staged');
    mock.restoreAll();
    syncBuiltinESMExports();
    assert.equal(readFileSync(join(during.run, 'HEAD'), 'utf8').trim(), during.start);
    assert.equal(existsSync(during.gitDir), false);
  });

  it('refuses packed-refs larger than its size limit', unixOnly, async () => {
    const t = await lend();
    writeFileSync(join(t.gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(t.gitDir, 'packed-refs'), `${'e'.repeat(40)} refs/heads/main\n${'#'.repeat(1024 * 1024)}`);
    await assert.rejects(async () => t.giveBack(), /packed-refs is larger than/);
    assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
    assert.equal(existsSync(t.gitDir), false);
  });
});

describe('B-493-T10: giveBack refuses hard links and caps total object size', () => {
  const unixOnly = {
    skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
  };

  it('refuses a hard link for an object, HEAD, a branch, packed-refs or the index', unixOnly, async () => {
    const packed = `${FOREIGN} refs/heads/main\n`;
    const cases: [string, string, (gitDir: string, other: string) => void][] = [
      [`objects/ab/${OBJECT}`, SECRET, () => undefined],
      ['HEAD', `${FOREIGN}\n`, () => undefined],
      [
        'refs/heads/main',
        `${FOREIGN}\n`,
        (gitDir) => {
          writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
          mkdirSync(join(gitDir, 'refs', 'heads'), { recursive: true });
        },
      ],
      [
        'packed-refs',
        packed,
        (gitDir, other) => {
          writeFileSync(join(other, 'packed-refs'), packed);
          writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
        },
      ],
      ['index', SECRET, () => undefined],
    ];
    for (const [rel, expected, prepare] of cases) {
      const t = await lend();
      const startIndex = readFileSync(join(t.run, 'index'));
      prepare(t.gitDir, t.other);
      const outside = join(t.other, rel);
      const inside = join(t.gitDir, rel);
      rmSync(inside, { force: true });
      linkSync(outside, inside);

      await assert.rejects(
        async () => t.giveBack(),
        new RegExp(`${rel.replaceAll('/', '\\/')}.*more than one link`),
        rel,
      );
      assert.equal(readFileSync(outside, 'utf8'), expected);
      // B-493-T14: a refused index leaves no objects either.
      assert.deepEqual(readdirSync(join(t.run, 'objects')), [], rel);
      assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
      assert.deepEqual(readFileSync(join(t.run, 'index')), startIndex);
      assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), `gitdir: ${t.run}\n`);
      assert.equal(existsSync(t.gitDir), false);
    }
  });

  it('refuses a hard link swapped in right before the file is opened', unixOnly, async () => {
    for (const [rel, expected] of [
      [`objects/ab/${OBJECT}`, SECRET],
      ['HEAD', `${FOREIGN}\n`],
    ] as const) {
      const t = await lend();
      const outside = join(t.other, rel);
      const inside = join(t.gitDir, rel);
      const swapped = beforeReading([basename(rel)], () => {
        rmSync(inside);
        linkSync(outside, inside);
      });
      await assert.rejects(async () => t.giveBack(), /more than one link/);
      assert.ok(swapped(), 'the hard-link swap was staged');
      mock.restoreAll();
      syncBuiltinESMExports();

      assert.equal(readFileSync(outside, 'utf8'), expected);
      assert.equal(existsSync(join(t.run, 'objects', 'ab', OBJECT)), false);
      assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
      assert.equal(existsSync(t.gitDir), false);
    }
  });

  it('allows more than one link on files outside a lent folder', unixOnly, async () => {
    const t = await lend();
    rmSync(join(t.gitDir, 'objects', 'ab', OBJECT));
    const jobGit = lentGit(t.worktree, t.gitDir);
    writeFileSync(join(t.worktree, 'a.txt'), 'linked outside lent folder\n');
    jobGit('add', 'a.txt');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'linked');
    const commit = jobGit('rev-parse', 'HEAD');
    await t.giveBack();

    linkSync(join(t.run, 'HEAD'), join(t.other, 'run-head-link'));
    linkSync(join(t.run, 'index'), join(t.other, 'run-index-link'));
    assert.equal(await adoptJobCommits(t.worktree), '');
    const repo = join(t.worktree, '..', '..', 'sample');
    linkSync(join(repo, '.git', 'worktrees', 'job-b493', 'index'), join(t.other, 'admin-index-link'));
    await detachJobHeadAsync(t.worktree);
    assert.equal(execFileSync('git', ['-C', repo, 'rev-parse', 'coding/b493'], { encoding: 'utf8' }).trim(), commit);
  });

  it('refuses objects under 1 GiB each that exceed 2 GiB together, copying none', unixOnly, async () => {
    const t = await lend();
    for (const name of [OBJECT, 'a'.repeat(38), 'b'.repeat(38)]) {
      const file = join(t.gitDir, 'objects', 'ab', name);
      writeFileSync(file, '');
      truncateSync(file, 800 * 1024 * 1024);
    }

    await assert.rejects(async () => t.giveBack(), /objects are larger than .* together/i);
    assert.deepEqual(readdirSync(join(t.run, 'objects')), []);
    assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), `gitdir: ${t.run}\n`);
    assert.equal(existsSync(t.gitDir), false);
  });

  it('stops copying when an object grows past the 2 GiB total after the first count', unixOnly, async () => {
    const t = await lend();
    const names = [OBJECT, 'a'.repeat(38), 'b'.repeat(38)];
    for (const name of names) {
      const file = join(t.gitDir, 'objects', 'ab', name);
      writeFileSync(file, '');
      truncateSync(file, 600 * 1024 * 1024);
    }
    let opened = 0;
    let grown = '';
    const realOpen = fs.openSync as (...args: unknown[]) => number;
    mock.method(fs, 'openSync', (...args: unknown[]) => {
      const arg = typeof args[0] === 'string' ? args[0] : '';
      const hit = names.find((n) => arg.endsWith(`/${n}`));
      // Only the job's files count, not the copies NERV makes of them ('wx').
      if (hit && args[1] !== 'wx' && ++opened === 3) {
        grown = hit;
        truncateSync(join(t.gitDir, 'objects', 'ab', hit), 900 * 1024 * 1024);
      }
      return realOpen(...args);
    });
    const realRead = fs.readSync as (...args: unknown[]) => number;
    mock.method(fs, 'readSync', (...args: unknown[]) => {
      if (args[3] === 1024 * 1024) return 0;
      return realRead(...args);
    });
    syncBuiltinESMExports();

    await assert.rejects(async () => t.giveBack(), /objects are larger than .* together/i);
    assert.notEqual(grown, '');
    assert.equal(existsSync(join(t.run, 'objects', 'ab', grown)), false);
    assert.equal(existsSync(t.gitDir), false);
  });

  it('counts what a file takes on the disk, 4 KiB at least, before it copies and while it does', unixOnly, async () => {
    const GiB = 1024 * 1024 * 1024;
    // With two tiny ones beside the two big ones the limit is reached exactly; by their bytes alone it never is.
    for (const [tiny, grows] of [
      [3, false],
      [2, true],
    ] as const) {
      const t = await lend();
      const at = (name: string) => join(t.gitDir, 'objects', 'ab', name);
      const last = '9'.repeat(38);
      rmSync(at(OBJECT));
      const objects = join(t.gitDir, 'objects');
      const before = readdirSync(objects, { recursive: true }).filter((f) =>
        lstatSync(join(objects, String(f))).isFile(),
      );
      const sizes: [string, number][] = [
        [OBJECT, GiB],
        ['a'.repeat(38), GiB - 4096 * (2 + before.length)],
        [last, 1],
        ...Array.from({ length: tiny - 1 }, (_, i): [string, number] => [String(i).repeat(38), 1]),
      ];
      for (const [name, size] of sizes) {
        rmSync(at(name), { force: true });
        writeFileSync(at(name), '');
        truncateSync(at(name), size);
      }
      let grown = false;
      const realOpen = fs.openSync as (...args: unknown[]) => number;
      mock.method(fs, 'openSync', (...args: unknown[]) => {
        // Only the job's file, not the copy NERV makes of it ('wx').
        if (grows && !grown && String(args[0]).endsWith(`/${last}`) && args[1] !== 'wx') {
          grown = true;
          truncateSync(at(last), 4097);
        }
        return realOpen(...args);
      });
      // Nothing of the two big ones is really copied.
      const realRead = fs.readSync as (...args: unknown[]) => number;
      mock.method(fs, 'readSync', (...args: unknown[]) => (args[3] === 1024 * 1024 ? 0 : realRead(...args)));
      syncBuiltinESMExports();
      await assert.rejects(async () => t.giveBack(), /objects are larger than .* together/i);
      assert.equal(grown, grows);
      if (!grows) assert.deepEqual(readdirSync(join(t.run, 'objects')), []);
      assert.equal(readFileSync(join(t.run, 'HEAD'), 'utf8').trim(), t.start);
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  it('hands in an ordinary job commit', unixOnly, async () => {
    const t = await lend(START_IN_AB);
    assert.match(t.start, /^ab/);
    rmSync(join(t.gitDir, 'objects', 'ab', OBJECT));
    const jobGit = lentGit(t.worktree, t.gitDir);
    writeFileSync(join(t.worktree, 'a.txt'), 'ordinary change\n');
    writeFileSync(join(t.worktree, 'b.txt'), 'new file\n');
    jobGit('add', 'a.txt', 'b.txt');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'ordinary');
    const commit = jobGit('rev-parse', 'HEAD');

    await t.giveBack();
    assert.equal(await adoptJobCommits(t.worktree), '');
    const repo = join(t.worktree, '..', '..', 'sample');
    assert.equal(execFileSync('git', ['-C', repo, 'rev-parse', 'coding/b493'], { encoding: 'utf8' }).trim(), commit);
    assert.equal(execFileSync('git', ['-C', repo, 'show', 'coding/b493:b.txt'], { encoding: 'utf8' }), 'new file\n');
  });
});

describe('B-493-T14: a refused index leaves no objects, and a leftover temporary file of git refuses nothing', () => {
  const unixOnly = {
    skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
  };

  /** A lent folder with one real commit of the job; `object` is that commit's file. */
  const committed = async () => {
    const t = await lend();
    rmSync(join(t.gitDir, 'objects', 'ab', OBJECT));
    const jobGit = lentGit(t.worktree, t.gitDir);
    writeFileSync(join(t.worktree, 'a.txt'), 'two\n');
    jobGit('add', 'a.txt');
    jobGit('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'two');
    const commit = jobGit('rev-parse', 'HEAD');
    const folder = join(t.gitDir, 'objects', commit.slice(0, 2));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', join(t.worktree, '..', '..', 'sample'), ...args], { encoding: 'utf8', stdio: 'pipe' });
    return { ...t, commit, folder, object: join(folder, commit.slice(2)), git };
  };

  it('an index over the limit is refused before any object reaches the repository', unixOnly, async () => {
    const t = await committed();
    truncateSync(join(t.gitDir, 'index'), 64 * 1024 * 1024 + 1);
    await assert.rejects(async () => t.giveBack(), /index is larger than/);
    assert.deepEqual(readdirSync(join(t.run, 'objects')), []);
    await adoptJobCommits(t.worktree);
    assert.throws(() => t.git('cat-file', '-e', t.commit), 'the repository has no object of the refused job');
    assert.equal(t.git('rev-parse', 'coding/b493').trim(), t.start);
  });

  it('takes an object whose second name is a temporary file git left', unixOnly, async () => {
    // Git writes the temporary file beside the object, or in objects/ for a large one it streams.
    for (const beside of [true, false]) {
      const t = await committed();
      linkSync(t.object, join(beside ? t.folder : join(t.gitDir, 'objects'), 'tmp_obj_Ab12Cd'));
      await t.giveBack();
      assert.equal(await adoptJobCommits(t.worktree), '');
      assert.equal(t.git('rev-parse', 'coding/b493').trim(), t.commit);
    }
  });

  it('refuses any other second name, also beside a temporary file', unixOnly, async () => {
    for (const [where, leftover] of [
      ['outside', false],
      ['outside', true],
      ['inside', false],
      ['inside', true],
    ] as const) {
      const t = await committed();
      // A name like git's own counts only in the lent folder.
      const second = where === 'outside' ? join(t.other, 'tmp_obj_Zz99Zz') : join(t.folder, 'copy');
      linkSync(t.object, second);
      if (leftover) linkSync(t.object, join(t.folder, 'tmp_obj_Ab12Cd'));
      await assert.rejects(async () => t.giveBack(), /more than one link/, `${where} ${leftover}`);
      assert.deepEqual(readdirSync(join(t.run, 'objects')), []);
      if (where === 'outside') assert.ok(existsSync(second), 'nothing deleted outside');
    }
  });
});

describe('B-493-T13: NERV answers while it takes a lent Git folder back', () => {
  const unixOnly = {
    skip: process.platform === 'win32' ? 'coding jobs run on macOS and Linux bases, not Windows' : false,
  };

  /** Runs `work` and looks at `state` in each turn of the event loop meanwhile; `longest` is the longest wait for one. */
  async function whileWorking(work: () => unknown, state: () => string) {
    const seen = new Set<string>();
    const began = performance.now();
    let last = began;
    let longest = 0;
    const turn = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    };
    let over = false;
    const look = () => {
      if (over) return;
      turn();
      seen.add(state());
      setImmediate(look);
    };
    setImmediate(look);
    try {
      await work();
    } finally {
      over = true;
      turn();
    }
    return { seen, longest, total: last - began };
  }

  it('with many objects: while it copies them and while it deletes the folder', unixOnly, async () => {
    const t = await lend();
    const prefixes = Array.from({ length: 50 }, (_, i) => (i + 0x10).toString(16));
    for (const prefix of prefixes) {
      mkdirSync(join(t.gitDir, 'objects', prefix), { recursive: true });
      for (let i = 0; i < 100; i++)
        writeFileSync(join(t.gitDir, 'objects', prefix, String(i).padStart(38, '0')), 'plain object bytes\n');
    }
    const { seen, longest, total } = await whileWorking(t.giveBack, () => {
      if (readFileSync(join(t.worktree, '.git'), 'utf8') === `gitdir: ${t.run}\n`) return 'deleting';
      const copied = readdirSync(join(t.run, 'objects')).length;
      return copied === 0 ? 'checking' : copied < prefixes.length ? 'copying' : 'copied';
    });
    assert.ok(seen.has('copying'), 'NERV answered between two objects');
    assert.ok(seen.has('deleting'), 'NERV answered while the lent folder was deleted');
    assert.ok(longest < total / 4, `the longest wait was ${longest} of ${total} ms`);
    for (const prefix of prefixes) assert.equal(readdirSync(join(t.run, 'objects', prefix)).length >= 100, true);
    assert.equal(existsSync(t.gitDir), false);
  });

  it('with one large object: between two pieces of it', unixOnly, async () => {
    const t = await lend();
    const size = 128 * 1024 * 1024;
    truncateSync(join(t.gitDir, 'objects', 'ab', OBJECT), size);
    const copy = join(t.run, 'objects', 'ab', OBJECT);
    const { seen } = await whileWorking(t.giveBack, () => {
      const copied = lstatSync(copy, { throwIfNoEntry: false })?.size ?? 0;
      return copied > 0 && copied < size ? 'in the object' : 'elsewhere';
    });
    assert.ok(seen.has('in the object'));
    assert.equal(lstatSync(copy).size, size);
  });

  it('a second call waits for the first', unixOnly, async () => {
    const t = await lend();
    void t.giveBack();
    await t.giveBack();
    assert.equal(existsSync(t.gitDir), false);
    assert.equal(readFileSync(join(t.run, 'objects', 'ab', OBJECT), 'utf8'), 'plain object bytes\n');
  });
});
