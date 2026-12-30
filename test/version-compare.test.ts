import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  compareFile,
  CompareError,
  compareSides,
  compareVersions,
  MAX_COMPARE_FILES,
  type CompareRequest,
} from '../src/version-compare.ts';
import { MAX_TEXT } from '../src/file-texts.ts';

// No run permission there, and no star in a file's name.
const windows = process.platform === 'win32';
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
const save = (cwd: string, message: string) => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
};
const lines = (n: number, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join('');
// Built here so that no secret-looking text is in the repository.
const token = (letter = 'a') => 'gh' + 'p_' + letter.repeat(36);

/** main and `work` split after one commit; each has a commit of its own. `sample.worktrees/lane` is on `work`. */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-compare-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'commit.gpgSign', 'false');
  // No upkeep in the background, which would write while a folder is removed.
  git(repo, 'config', 'maintenance.auto', 'false');
  git(repo, 'config', 'gc.auto', '0');
  // Git for Windows turns line endings unless told not to.
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'index.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'old name.txt'), lines(20));
  writeFileSync(join(repo, 'gone.txt'), 'bye\n');
  save(repo, 'start');
  git(repo, 'branch', 'work');
  writeFileSync(join(repo, 'main-only.txt'), 'main\n');
  save(repo, 'main goes on');
  const lane = join(root, 'sample.worktrees', 'lane');
  git(repo, 'worktree', 'add', '-q', lane, 'work');
  return { root, repo, lane, allowed: { id: 'sample', localPath: repo, defaultBranch: 'main' } };
}
type Project = ReturnType<typeof project>;
/** One file of the list, asked for by its place in it, as the page does. */
async function open(p: Project, request: CompareRequest, path: string, options: { timeoutMs?: number } = {}) {
  const { list, files } = await compareVersions(p.allowed, request, options);
  const n = files.findIndex((f) => f.path === path);
  assert.ok(n >= 0, `${path} is not in the list`);
  return compareFile(p.allowed, { ...request, list, n }, options);
}
const text = (side: Awaited<ReturnType<typeof compareFile>>['before']) => ('text' in side ? side.text : side);
const ask = (from: string, to: string, way: CompareRequest['way'] = 'everything'): CompareRequest => ({
  from,
  to,
  way,
});
const states = (files: { path: string; state: string }[]) => files.map((f) => `${f.state} ${f.path}`);
const status =
  (wanted: number, words?: RegExp) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof CompareError, String(e));
    assert.equal(e.status, wanted, e.message);
    if (words) assert.match(e.message, words);
    return true;
  };
/** Every file under a folder with its bytes and time, to show that a read left nothing. */
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile())
        out.push(`${path} ${statSync(path).mtimeMs} ${readFileSync(path).toString('base64').slice(0, 4000)}`);
    }
  };
  walk(dir);
  return out.sort().join('\n');
}
/** A program that leaves a file when it runs. */
function trap(p: Project): { command: string; ran: () => boolean } {
  const mark = join(p.root, 'ran');
  const command = join(p.root, 'trap.sh');
  writeFileSync(command, `#!/bin/sh\ntouch '${mark}'\ncat 2>/dev/null\n`);
  chmodSync(command, 0o755);
  return { command, ran: () => existsSync(mark) };
}

describe('F-174-T32 the files that differ', () => {
  it('lists new, changed, renamed and deleted files with their lines, both ways', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'index.ts'), 'one\n2\nthree\nfour\n');
    renameSync(join(p.lane, 'old name.txt'), join(p.lane, 'new name.txt'));
    rmSync(join(p.lane, 'gone.txt'));
    writeFileSync(join(p.lane, 'added.txt'), 'a\nb\n');
    save(p.lane, 'work');

    const all = await compareVersions(p.allowed, ask('main', 'branch:work'));
    assert.deepEqual(states(all.files), [
      'added added.txt',
      'deleted gone.txt',
      'modified index.ts',
      'deleted main-only.txt',
      'renamed new name.txt',
    ]);
    const changed = all.files.find((f) => f.path === 'index.ts')!;
    assert.deepEqual([changed.added, changed.removed], [2, 1]);
    assert.equal(all.files.find((f) => f.state === 'renamed')!.from, 'old name.txt');
    assert.deepEqual([all.total, all.added, all.removed], [5, 4, 3]);
    assert.equal(all.common, git(p.repo, 'merge-base', 'main', 'work'));
    assert.equal(all.from.commit, git(p.repo, 'rev-parse', 'main'));

    const own = await compareVersions(p.allowed, ask('main', 'branch:work', 'since-split'));
    assert.equal(own.way, 'since-split');
    assert.ok(!own.files.some((f) => f.path === 'main-only.txt'), 'what main added later is not the branch’s work');
    assert.equal(own.total, 4);
  });

  it('takes a commit by its number, whole or short, and never a branch with a name like one', async () => {
    const p = project();
    const start = git(p.repo, 'rev-parse', 'work');
    for (const side of [`commit:${start}`, `commit:${start.slice(0, 8)}`]) {
      const r = await compareVersions(p.allowed, ask(side, 'main'));
      assert.equal(r.from.commit, start);
      assert.deepEqual(states(r.files), ['added main-only.txt']);
    }
    git(p.repo, 'branch', 'deadbeef');
    await assert.rejects(compareVersions(p.allowed, ask('commit:deadbeef', 'main')), status(404));
    assert.equal((await compareVersions(p.allowed, ask('branch:deadbeef', 'main'))).total, 0);
  });

  it('says that two sides have no common commit and gives everything that differs', async () => {
    const p = project();
    git(p.repo, 'checkout', '-q', '--orphan', 'alone');
    save(p.repo, 'another start');
    const r = await compareVersions(p.allowed, ask('branch:work', 'branch:alone', 'since-split'));
    assert.equal(r.common, null);
    assert.equal(r.way, 'everything');
    assert.deepEqual(states(r.files), ['added main-only.txt']);
  });

  it('marks binary files with their sizes, a link, and a change of the run permission', { skip: windows }, async () => {
    const p = project();
    writeFileSync(join(p.lane, 'data.bin'), Buffer.from([0, 1, 2, 3, 0]));
    symlinkSync('/etc/hosts', join(p.lane, 'link'));
    chmodSync(join(p.lane, 'index.ts'), 0o755);
    save(p.lane, 'odd files');
    const r = await compareVersions(p.allowed, ask('branch:main', 'branch:work', 'since-split'));
    const of = (path: string) => r.files.find((f) => f.path === path)!;
    assert.deepEqual(
      [of('data.bin').missing, of('data.bin').before, of('data.bin').after, of('data.bin').added],
      ['binary', undefined, 5, undefined],
    );
    assert.equal(of('link').missing, 'link');
    assert.deepEqual([of('index.ts').added, of('index.ts').turned], [0, 'program']);
  });

  it('lists at most the limit and says how many differ', async () => {
    const p = project();
    for (let i = 0; i < MAX_COMPARE_FILES + 7; i++) writeFileSync(join(p.lane, `f${i}.txt`), `${i}\n`);
    save(p.lane, 'many');
    const r = await compareVersions(p.allowed, ask('main', 'branch:work', 'since-split'));
    assert.equal(r.files.length, MAX_COMPARE_FILES);
    assert.equal(r.total, MAX_COMPARE_FILES + 7);
    assert.equal(r.added, MAX_COMPARE_FILES + 7);
    assert.deepEqual(r.limits, { files: MAX_COMPARE_FILES, gitSeconds: 10, readSeconds: 10, textBytes: MAX_TEXT });
  });

  it('stops git at the time limit and says so', async () => {
    const p = project();
    await assert.rejects(
      compareVersions(p.allowed, ask('main', 'branch:work'), { timeoutMs: 1 }),
      status(504, /0.001 s/),
    );
  });

  it('refuses a third comparison while two run, and takes one again after them', async () => {
    const p = project();
    const two = [1, 2].map(() => compareVersions(p.allowed, ask('main', 'branch:work')));
    let told = 0;
    const started = async () => void told++;
    await assert.rejects(compareVersions(p.allowed, ask('main', 'branch:work'), { started }), status(503));
    assert.equal(told, 0, 'one that is refused never started');
    await Promise.all(two);
    await compareVersions(p.allowed, ask('main', 'branch:work'), { started });
    assert.equal(told, 1);
    await compareVersions(p.allowed, ask('main', 'branch:work'));
  });
});

describe('F-174-T32 main is what the origin had', () => {
  it('takes origin/main as last fetched, with its date, and the local branch by its own name', async () => {
    const p = project();
    const origin = join(p.root, 'origin.git');
    git(p.root, 'clone', '-q', '--bare', p.repo, origin);
    git(p.repo, 'remote', 'add', 'origin', origin);
    git(p.repo, 'fetch', '-q', 'origin');
    writeFileSync(join(p.repo, 'local.txt'), 'only here\n');
    save(p.repo, 'not pushed');
    const started = Date.now();
    const r = await compareVersions(p.allowed, ask('main', 'branch:main'));
    assert.deepEqual(states(r.files), ['added local.txt']);
    assert.equal(r.from.ref, 'origin/main');
    const age = started - Date.parse(r.from.seenAt!);
    assert.ok(age > -2000 && age < 60_000, r.from.seenAt!);
    assert.deepEqual([r.to.ref, r.to.seenAt], ['main', undefined]);
  });

  it('says that it took the local branch when nothing was fetched', async () => {
    const p = project();
    const r = await compareVersions(p.allowed, ask('main', 'branch:work'));
    assert.deepEqual([r.from.ref, r.from.seenAt], ['main', undefined]);
  });
});

describe('F-174-T32 a file under a filter, such as LFS', () => {
  it('is not compared with a worktree on one side; between two commits the stored pointers are', async () => {
    const p = project();
    const { command, ran } = trap(p);
    const pointer = (oid: string) =>
      `version https://git-lfs.github.com/spec/v1\noid sha256:${oid.repeat(64)}\nsize 12345\n`;
    writeFileSync(join(p.lane, 'model.dat'), pointer('a'));
    writeFileSync(join(p.lane, 'still.dat'), pointer('a'));
    save(p.lane, 'pointer');
    const first = git(p.lane, 'rev-parse', 'HEAD');
    writeFileSync(join(p.lane, 'model.dat'), pointer('b'));
    writeFileSync(join(p.lane, 'still.dat'), pointer('b'));
    save(p.lane, 'second pointer');
    git(p.repo, 'config', 'filter.lfs.clean', command);
    git(p.repo, 'config', 'filter.lfs.process', command);
    writeFileSync(join(p.lane, '.gitattributes'), '*.dat filter=lfs diff=lfs merge=lfs -text\n');
    writeFileSync(join(p.lane, 'model.dat'), 'the real content\n');
    writeFileSync(join(p.lane, 'fresh.dat'), 'more real content\n');

    const commits = ask(`commit:${first}`, 'branch:work');
    const stored = (await compareVersions(p.allowed, commits)).files.find((f) => f.path === 'model.dat')!;
    assert.deepEqual([stored.missing, stored.added, stored.removed], [undefined, 1, 1]);
    assert.equal(text((await open(p, commits, 'model.dat')).after), pointer('b'));

    const request = ask(`commit:${first}`, 'worktree:lane');
    const r = await compareVersions(p.allowed, request);
    assert.deepEqual(
      r.files.map((f) => [f.path, f.state, f.missing, f.added]),
      [
        ['model.dat', 'modified', 'filter', undefined],
        ['still.dat', 'modified', 'filter', undefined],
        ['.gitattributes', 'added', undefined, 1],
        ['fresh.dat', 'added', 'filter', undefined],
      ],
    );
    const file = await open(p, request, 'model.dat');
    assert.deepEqual(
      [file.before, file.after],
      [
        { missing: 'filter', size: 130 },
        { missing: 'filter', size: 17 },
      ],
    );
    assert.deepEqual((await open(p, request, 'fresh.dat')).before, { missing: 'absent' });
    assert.ok(!ran());
  });
});

describe('F-174-T32 line endings', () => {
  it('says that they differ and shows only the other changes', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'both.txt'), lines(50));
    save(p.lane, 'text');
    assert.equal((await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'))).total, 0);
    git(p.repo, 'config', 'core.autocrlf', 'true');
    const windows = (words: string) => words.replaceAll('\n', '\r\n');
    writeFileSync(join(p.lane, 'both.txt'), windows(lines(50).replace('line 7\n', 'seven\n')));
    writeFileSync(join(p.lane, 'index.ts'), windows('one\ntwo\nthree\n'));
    writeFileSync(join(p.lane, 'gone.txt'), 'hello\n');
    const request = ask('branch:work', 'worktree:lane');
    const r = await compareVersions(p.allowed, request);
    assert.deepEqual(
      r.files.map((f) => [f.path, f.added, f.removed, f.lineEndings === true]),
      [
        ['both.txt', 1, 1, true],
        ['gone.txt', 1, 1, false],
        ['index.ts', 0, 0, true],
      ],
    );
    assert.deepEqual([r.added, r.removed], [2, 2]);
    const only = await open(p, request, 'index.ts');
    assert.equal(only.file.lineEndings, true);
    assert.equal((text(only.after) as string).replaceAll('\r\n', '\n'), text(only.before));
  });
});

describe('F-174-T32 a worktree with changes not committed yet', () => {
  it('lists the files git does not know after the others and marks them; ignored ones stay out', async () => {
    const p = project();
    writeFileSync(join(p.lane, '.gitignore'), '.env\n');
    save(p.lane, 'ignore');
    writeFileSync(join(p.lane, '.env'), 'NAME=private words\n');
    writeFileSync(join(p.lane, 'a-new.txt'), 'a\n');
    writeFileSync(join(p.lane, 'index.ts'), 'other\n');
    writeFileSync(join(p.lane, 'staged.txt'), 's\n');
    git(p.lane, 'add', 'staged.txt');
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(
      r.files.map((f) => [f.path, f.untracked === true]),
      [
        ['index.ts', false],
        ['staged.txt', false],
        ['a-new.txt', true],
      ],
    );
  });

  it('leaves out what the owner’s own git settings ignore everywhere', async () => {
    const p = project();
    const home = join(p.root, 'owner');
    mkdirSync(home);
    writeFileSync(join(home, 'ignored everywhere'), '.env\n');
    writeFileSync(
      join(home, '.gitconfig'),
      `[core]\n\texcludesFile = "${join(home, 'ignored everywhere').replaceAll('\\', '/')}"\n`,
    );
    writeFileSync(join(p.lane, '.env'), 'NAME=private words\n');
    writeFileSync(join(p.lane, 'seen.txt'), 'x\n');
    const was = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
    process.env.HOME = home;
    delete process.env.GIT_CONFIG_GLOBAL;
    try {
      const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      assert.deepEqual(states(r.files), ['added seen.txt']);
    } finally {
      for (const [name, value] of Object.entries(was))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });

  it('counts changed, new, deleted and staged files, leaves ignored ones out and writes nothing', async (t) => {
    const p = project();
    writeFileSync(join(p.lane, '.gitignore'), 'private.txt\n');
    save(p.lane, 'ignore');
    writeFileSync(join(p.lane, 'index.ts'), 'one\n2\nthree\n');
    writeFileSync(join(p.lane, 'untracked.txt'), 'x\ny\n');
    writeFileSync(join(p.lane, 'private.txt'), 'not for this list\n');
    writeFileSync(join(p.lane, 'staged.txt'), 's\n');
    git(p.lane, 'add', 'staged.txt');
    rmSync(join(p.lane, 'gone.txt'));
    const before = snapshot(p.root);
    // A temporary folder of its own: other tests and services use the machine's at the same time.
    const temp = mkdtempSync(join(tmpdir(), 'nerv-compare-'));
    dirs.push(temp);
    const kept = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((name) => [name, process.env[name]]));
    t.after(() => {
      for (const [name, value] of Object.entries(kept))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
    Object.assign(process.env, { TMPDIR: temp, TMP: temp, TEMP: temp });

    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(states(r.files), [
      'deleted gone.txt',
      'modified index.ts',
      'added staged.txt',
      'added untracked.txt',
    ]);
    assert.equal(r.to.commit, git(p.lane, 'rev-parse', 'HEAD'));
    assert.equal(r.to.uncommitted, true);
    const back = await compareVersions(p.allowed, ask('worktree:lane', 'branch:work'));
    assert.deepEqual(states(back.files), [
      'added gone.txt',
      'modified index.ts',
      'deleted staged.txt',
      'deleted untracked.txt',
    ]);
    const file = await open(p, ask('branch:work', 'worktree:lane'), 'untracked.txt');
    assert.deepEqual([file.before, file.after], [{ missing: 'absent' }, { text: 'x\ny\n', hidden: false }]);

    assert.equal(snapshot(p.root), before, 'no index, object or file changed');
    assert.equal(tmpdir(), temp);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('reads the primary checkout, and one worktree against another', async () => {
    const p = project();
    writeFileSync(join(p.repo, 'main-only.txt'), 'changed\n');
    writeFileSync(join(p.lane, 'index.ts'), 'lane\n');
    assert.deepEqual(states((await compareVersions(p.allowed, ask('main', 'checkout'))).files), [
      'modified main-only.txt',
    ]);
    assert.deepEqual(states((await compareVersions(p.allowed, ask('checkout', 'worktree:lane'))).files), [
      'modified index.ts',
      'deleted main-only.txt',
    ]);
  });

  it('reads a large folder within its own time limit, and past it names what it did not read', async () => {
    const p = project();
    for (let d = 0; d < 30; d++) {
      mkdirSync(join(p.lane, `d${d}`));
      for (let f = 0; f < 100; f++) writeFileSync(join(p.lane, `d${d}`, `${f}.txt`), `${d} ${f}\n`);
    }
    const request = ask('branch:work', 'worktree:lane');
    const all = await compareVersions(p.allowed, request, { readMs: 60_000, timeoutMs: 60_000 });
    assert.deepEqual([all.total, all.added], [3000, 3000]);
    await assert.rejects(compareVersions(p.allowed, request, { readMs: 1 }), status(504, /0.001 s/));
    // A clock that goes on by 10 ms at each look: about a thousand files fit.
    let clock = 0;
    const cut = await compareVersions(p.allowed, request, { timeoutMs: 60_000, now: () => (clock += 10) });
    assert.equal(cut.total, 3000);
    assert.ok(cut.added > 0 && cut.added < 1001, `${cut.added} read`);
    assert.equal(cut.unread, 3000 - cut.added, 'the others are counted as not read, also past the 500 listed');
    const none = await compareVersions(p.allowed, request, { timeoutMs: 60_000, now: () => (clock += 20_000) });
    assert.ok(none.files.every((f) => f.state === 'added' && f.missing === 'unread' && f.added === undefined));
  });

  it('follows no link: neither a file, nor a folder that became one', async () => {
    const p = project();
    const outside = join(p.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.txt'), 'words from outside\n');
    mkdirSync(join(p.lane, 'dir'));
    writeFileSync(join(p.lane, 'dir', 'a.txt'), 'inside\n');
    save(p.lane, 'dir');
    rmSync(join(p.lane, 'dir'), { recursive: true });
    symlinkSync(outside, join(p.lane, 'dir'));
    symlinkSync(join(outside, 'a.txt'), join(p.lane, 'file-link'));
    const request = ask('branch:work', 'worktree:lane');
    const r = await compareVersions(p.allowed, request);
    assert.deepEqual(
      r.files.map((f) => `${f.state} ${f.path} ${f.missing}`),
      ['deleted dir/a.txt undefined', 'added dir link', 'added file-link link'],
    );
    for (const { path } of r.files) {
      const file = await open(p, request, path);
      assert.ok(!JSON.stringify(file).includes('words from outside'), path);
    }
  });

  it('does not read a very large file, and lists it as too large', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'huge.txt'), 'x'.repeat(5 * 1024 * 1024));
    writeFileSync(join(p.lane, 'index.ts'), 'y'.repeat(5 * 1024 * 1024));
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(
      r.files.map((f) => [f.path, f.state, f.missing, f.added, f.after]),
      [
        ['index.ts', 'modified', 'large', undefined, 5 * 1024 * 1024],
        ['huge.txt', 'added', 'large', undefined, 5 * 1024 * 1024],
      ],
    );
    const huge = await open(p, ask('branch:work', 'worktree:lane'), 'huge.txt');
    assert.deepEqual([huge.before, huge.after], [{ missing: 'absent' }, { missing: 'large', size: 5 * 1024 * 1024 }]);
  });

  it('names a repository inside the worktree as one, without reading it', async () => {
    const p = project();
    execFileSync('git', ['init', '-q', join(p.lane, 'inner')]);
    writeFileSync(join(p.lane, 'inner', 'x.txt'), 'x\n');
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(
      r.files.map((f) => `${f.state} ${f.path} ${f.missing}`),
      ['added inner/ repository'],
    );
  });

  it('takes only a worktree of this project, by name, in the project’s own worktree folders', async () => {
    const p = project();
    const elsewhere = join(p.root, 'elsewhere');
    git(p.repo, 'worktree', 'add', '-q', '-b', 'other', elsewhere);
    // What a coding job could write into the shared Git folder: an entry that points at a folder of the owner's.
    const planted = join(p.repo, '.git', 'worktrees', 'planted');
    mkdirSync(planted);
    mkdirSync(join(p.root, 'private'));
    writeFileSync(join(p.root, 'private', 'diary.txt'), 'dear diary\n');
    writeFileSync(join(planted, 'gitdir'), join(p.root, 'private', '.git') + '\n');
    writeFileSync(join(planted, 'HEAD'), 'ref: refs/heads/work\n');
    // And a folder in the right place that is a link to another.
    const linked = join(p.repo, '.git', 'worktrees', 'linked');
    mkdirSync(linked);
    symlinkSync(join(p.root, 'private'), join(p.root, 'sample.worktrees', 'linked'));
    writeFileSync(join(linked, 'gitdir'), join(p.root, 'sample.worktrees', 'linked', '.git') + '\n');
    writeFileSync(join(linked, 'HEAD'), 'ref: refs/heads/work\n');

    for (const name of ['elsewhere', 'planted', 'linked', 'nope'])
      await assert.rejects(compareVersions(p.allowed, ask('main', `worktree:${name}`)), status(404), name);
    for (const name of ['..', '.', '../lane', p.lane, 'lane/', ''])
      await assert.rejects(compareVersions(p.allowed, ask('main', `worktree:${name}`)), status(400), name);
    const sides = await compareSides(p.allowed);
    assert.deepEqual(sides.worktrees, [{ name: 'lane', branch: 'work' }]);
    assert.equal(sides.defaultBranch, 'main');
    assert.deepEqual([...sides.branches].sort(), ['main', 'other', 'work']);
  });
});

describe('F-174-T32 what a side, a path or a repository cannot do', () => {
  it('never reads a side as an option, a range, a path or another kind of name', async () => {
    const p = project();
    const target = join(p.root, 'written');
    const bad = [
      `--output=${target}`,
      `branch:--output=${target}`,
      `commit:--output=${target}`,
      'branch:-p',
      'branch:--',
      'branch:',
      'branch::index.ts',
      'branch:work:index.ts',
      'branch:main..work',
      'branch:main...work',
      'branch:work^',
      'branch:work~1',
      'branch:@{-1}',
      'branch:work@{0}',
      'branch:../HEAD',
      'branch:a//b',
      'branch:/work',
      'branch:work\nmain',
      'branch:work\0',
      'branch:wo rk',
      'branch:wo*k',
      'branch:' + 'a'.repeat(300),
      'commit:HEAD',
      'commit:abc',
      'commit:zzzzzzzz',
      ':/start',
      'HEAD',
      'tag:v1',
      '',
    ];
    for (const side of bad) {
      await assert.rejects(compareVersions(p.allowed, ask(side, 'main')), status(400), JSON.stringify(side));
      await assert.rejects(compareVersions(p.allowed, ask('main', side)), status(400), JSON.stringify(side));
    }
    assert.ok(!existsSync(target));
    // Git accepts a branch called this through plumbing; it stays a branch here.
    git(p.repo, 'update-ref', 'refs/heads/feat/--output=x', 'work');
    assert.equal((await compareVersions(p.allowed, ask('branch:feat/--output=x', 'branch:work'))).total, 0);
    await assert.rejects(compareVersions(p.allowed, ask('branch:nope', 'main')), status(404));
  });

  it('opens only a file of the list, by its place, taken as it is written', { skip: windows }, async () => {
    const p = project();
    writeFileSync(join(p.lane, '*.txt'), 'star\n');
    writeFileSync(join(p.lane, '--output=x'), 'option\n');
    writeFileSync(join(p.lane, 'b.txt'), 'b\n');
    save(p.lane, 'names');
    const request = ask('main', 'branch:work', 'since-split');
    assert.equal(text((await open(p, request, '*.txt')).after), 'star\n', 'a star is a letter, not a pattern');
    assert.equal(text((await open(p, request, '--output=x')).after), 'option\n');
    const { list, files } = await compareVersions(p.allowed, request);
    for (const n of [files.length, -1, 0.5, Number.NaN])
      await assert.rejects(compareFile(p.allowed, { ...request, list, n }), status(404), String(n));
  });

  it('gives no text of a file that the Files window refuses by its name, between commits and in a worktree', async () => {
    const p = project();
    const kept = ['.npmrc', 'certs/site.pem', 'deploy/.env.example', 'id_ed25519'];
    mkdirSync(join(p.lane, 'certs'));
    mkdirSync(join(p.lane, 'deploy'));
    for (const name of [...kept, 'moved.pem', 'npmrc.md']) writeFileSync(join(p.lane, name), `inside ${name}\n`);
    save(p.lane, 'names');
    const start = git(p.lane, 'rev-parse', 'HEAD');
    const committed = ask('main', 'branch:work', 'since-split');
    for (const name of kept) {
      const got = await open(p, committed, name);
      assert.equal(got.file.missing, 'keys', name);
      assert.doesNotMatch(JSON.stringify(got), /inside/, name);
    }
    assert.equal(text((await open(p, committed, 'npmrc.md')).after), 'inside npmrc.md\n', 'only by such a name');
    // A new name does not open what the old one kept closed, and an untracked file is no way round it.
    renameSync(join(p.lane, 'moved.pem'), join(p.lane, 'moved.txt'));
    git(p.lane, 'add', '-A');
    writeFileSync(join(p.lane, 'new.key'), 'inside new.key\n');
    for (const name of ['moved.txt', 'new.key']) {
      const got = await open(p, ask(`commit:${start}`, 'worktree:lane'), name);
      assert.equal(got.file.missing, 'keys', name);
      assert.doesNotMatch(JSON.stringify(got), /inside/, name);
    }
  });

  it('refuses a file of a list that is no longer the one of these versions', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
    const request = ask('branch:work', 'worktree:lane');
    const { list } = await compareVersions(p.allowed, request);
    assert.equal(text((await compareFile(p.allowed, { ...request, list, n: 0 })).after), 'mine\n');
    writeFileSync(join(p.lane, 'index.ts'), 'later\n');
    await assert.rejects(compareFile(p.allowed, { ...request, list, n: 0 }), status(409, /compare them again/));
  });

  it('runs no command that the repository names: diff, text conversion, filter, hook, fsmonitor, pager', async () => {
    const p = project();
    const { command, ran } = trap(p);
    for (const [key, value] of [
      ['diff.external', command],
      ['diff.trap.command', command],
      ['diff.trap.textconv', command],
      ['filter.trap.clean', command],
      ['filter.trap.process', command],
      ['filter.trap.smudge', command],
      ['filter.trap.required', 'true'],
      ['core.fsmonitor', command],
      ['core.pager', command],
      ['pager.diff-tree', command],
    ] as const)
      git(p.repo, 'config', key, value);
    mkdirSync(join(p.repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(p.repo, '.git', 'info', 'attributes'), '* diff=trap filter=trap\n');
    writeFileSync(join(p.lane, '.gitattributes'), '* diff=trap filter=trap\n');
    for (const hook of ['post-index-change', 'reference-transaction', 'post-checkout']) {
      mkdirSync(join(p.repo, '.git', 'hooks'), { recursive: true });
      writeFileSync(join(p.repo, '.git', 'hooks', hook), `#!/bin/sh\nexec '${command}'\n`);
      chmodSync(join(p.repo, '.git', 'hooks', hook), 0o755);
    }
    // As long as before, so that git cannot tell from its size and reads it.
    writeFileSync(join(p.lane, 'index.ts'), 'one\n2!!\nthree\n');
    writeFileSync(join(p.lane, 'more.txt'), 'more\n');
    for (const to of ['worktree:lane', 'branch:work']) {
      const r = await compareVersions(p.allowed, ask('main', to));
      assert.ok(r.total > 0);
      await open(p, ask('main', to), 'main-only.txt');
    }
    assert.ok(!ran(), 'a command of the repository ran');
  });

  it('runs no signature check when it reads the date of the origin’s main', async () => {
    const p = project();
    const { command, ran } = trap(p);
    const signature = 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n invented\n -----END PGP SIGNATURE-----';
    const signed = join(p.root, 'signed');
    writeFileSync(signed, `${git(p.repo, 'cat-file', 'commit', 'main').replace('\n\n', `\n${signature}\n\n`)}\n`);
    const commit = git(p.repo, 'hash-object', '-t', 'commit', '-w', signed);
    git(p.repo, 'update-ref', '--create-reflog', 'refs/remotes/origin/main', commit);
    git(p.repo, 'config', 'log.showSignature', 'true');
    git(p.repo, 'config', 'gpg.program', command);
    const r = await compareVersions(p.allowed, ask('main', 'branch:work'));
    assert.deepEqual([r.from.commit, typeof r.from.seenAt], [commit, 'string']);
    assert.ok(!ran());
  });

  it('reads no file through a folder that becomes a link while it reads', { skip: windows }, async () => {
    const p = project();
    const outside = join(p.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'b.txt'), 'PRIVATE words outside\n');
    mkdirSync(join(p.lane, 'dir'));
    for (const name of ['a.txt', 'b.txt']) writeFileSync(join(p.lane, 'dir', name), 'inside\n');
    const request = ask('branch:work', 'worktree:lane');
    // The clock is looked at once before the files and once before each: the third look is before b.txt.
    const swapped = async <T>(work: (now: () => number) => Promise<T>) => {
      let looks = 0;
      try {
        return await work(() => {
          if (++looks === 3) {
            renameSync(join(p.lane, 'dir'), join(p.root, 'aside'));
            symlinkSync(outside, join(p.lane, 'dir'));
          }
          return 0;
        });
      } finally {
        assert.ok(looks >= 3, 'the folder was swapped');
        rmSync(join(p.lane, 'dir'));
        renameSync(join(p.root, 'aside'), join(p.lane, 'dir'));
      }
    };
    const r = await swapped((now) => compareVersions(p.allowed, request, { now }));
    const n = r.files.findIndex((f) => f.path === 'dir/b.txt');
    assert.deepEqual([r.files[n]?.missing, r.files[n]?.after, r.files[n]?.added], ['unreadable', undefined, undefined]);
    const file = await swapped((now) => compareFile(p.allowed, { ...request, list: r.list, n }, { now }));
    assert.deepEqual(file.after, { missing: 'unreadable' });
    assert.ok(!JSON.stringify([r, file]).includes('PRIVATE'));
  });

  it('reads a worktree with a split index, and leaves no index file in the project', async () => {
    const p = project();
    git(p.repo, 'config', 'core.splitIndex', 'true');
    const all = () =>
      readdirSync(join(p.repo, '.git'), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name))
        .map((path) => `${path} ${statSync(path).mtimeMs}`)
        .sort();
    writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
    for (const split of [false, true]) {
      if (split)
        for (const folder of [p.lane, p.repo]) {
          git(folder, 'update-index', '--split-index');
          const shared = join(folder === p.lane ? join(p.repo, '.git', 'worktrees', 'lane') : join(p.repo, '.git'));
          const name = readdirSync(shared).find((f) => f.startsWith('sharedindex.'))!;
          utimesSync(join(shared, name), 1_000_000, 1_000_000);
        }
      const before = all();
      const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      assert.deepEqual(states(r.files), ['modified index.ts']);
      assert.equal((await compareVersions(p.allowed, ask('main', 'checkout'))).total, 0);
      assert.deepEqual(all(), before, split ? 'its own index split' : 'only the setting');
    }
  });

  it('copies only the shared part that a split index names', async () => {
    const p = project();
    git(p.lane, 'update-index', '--split-index');
    // Another one, left from before, that is larger than NERV reads.
    const old = join(p.repo, '.git', 'worktrees', 'lane', `sharedindex.${'a'.repeat(40)}`);
    writeFileSync(old, '');
    truncateSync(old, 65 * 1024 * 1024);
    writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(states(r.files), ['modified index.ts']);
  });

  it(
    'lists a file it was told not to look at, whose name is not UTF-8, as not compared',
    { skip: windows },
    async () => {
      const p = project();
      const name = Buffer.from([0x63, 0xe9, 0x2e, 0x74, 0x78, 0x74, 0]); // "cé.txt" in Latin-1
      const blob = git(p.repo, 'rev-parse', 'main:index.ts');
      const feed = (args: string[], input: Buffer) =>
        execFileSync('git', ['-C', p.lane, 'update-index', ...args], { input });
      feed(['-z', '--index-info'], Buffer.concat([Buffer.from(`100644 ${blob}\t`), name]));
      git(p.lane, 'commit', '-qm', 'a name of another encoding');
      feed(['--skip-worktree', '-z', '--stdin'], name);
      writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
      const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      assert.deepEqual(
        r.files.map((f) => [f.path, f.state, f.missing]),
        [
          ['c\uFFFD.txt', 'modified', 'name'],
          ['index.ts', 'modified', undefined],
        ],
      );
    },
  );

  it('finds the shared part in each version of an index', async () => {
    for (const version of ['2', '3', '4']) {
      const p = project();
      for (const name of ['link', 'a-link.txt', `${'long/'.repeat(30)}link`]) {
        mkdirSync(dirname(join(p.lane, name)), { recursive: true });
        writeFileSync(join(p.lane, name), 'one\n');
      }
      save(p.lane, 'names');
      // An entry with this mark is written in the longer form of version 3.
      if (version === '3') {
        writeFileSync(join(p.lane, 'meant.txt'), 'one\n');
        git(p.lane, 'add', '--intent-to-add', 'meant.txt');
      }
      git(p.lane, 'update-index', '--index-version', version === '4' ? '4' : '2');
      git(p.lane, 'update-index', '--split-index');
      const admin = join(p.repo, '.git', 'worktrees', 'lane');
      assert.ok(readdirSync(admin).some((name) => name.startsWith('sharedindex.')));
      writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
      const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      assert.ok(
        r.files.some((f) => f.path === 'index.ts' && f.state === 'modified'),
        version,
      );
      assert.ok(!r.files.some((f) => f.path.endsWith('link')), version);
    }
  });

  /** The worktree's index with its bytes changed by `change`, ended as git ends it. */
  const forge = (p: ReturnType<typeof project>, change: (body: Buffer) => Buffer) => {
    const file = join(p.repo, '.git', 'worktrees', 'lane', 'index');
    const body = change(readFileSync(file).subarray(0, -20));
    writeFileSync(file, Buffer.concat([body, createHash('sha1').update(body).digest()]));
  };

  it('lists a change that a made-up index says is none', async () => {
    for (const how of ['whole', 'split', 'time 0']) {
      const p = project();
      const old = Buffer.from(git(p.lane, 'rev-parse', 'HEAD:index.ts'), 'hex');
      const file = join(p.lane, 'index.ts');
      writeFileSync(file, 'mine\n');
      writeFileSync(join(p.lane, 'zz-new.txt'), 'new\n');
      // Long before the index is written, so git trusts the time.
      const time = how === 'time 0' ? 0 : 1_600_000_000;
      utimesSync(file, time, time);
      git(p.lane, 'add', 'index.ts');
      forge(p, (body) => {
        const name = body.indexOf('index.ts\0');
        old.copy(body, name - 2 - old.length);
        return body;
      });
      if (how === 'split') git(p.lane, 'update-index', '--split-index');
      assert.equal(git(p.lane, 'diff-files', '--name-only'), '', 'git itself sees no change');
      const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      assert.deepEqual(states(r.files), ['modified index.ts', 'added zz-new.txt'], how);
    }
  });

  it('refuses an index with entries that have no name', async () => {
    const p = project();
    git(p.lane, 'update-index', '--split-index');
    writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
    git(p.lane, 'add', 'index.ts');
    forge(p, (body) => {
      const at = body.lastIndexOf('link');
      const end = at + 8 + body.readUInt32BE(at + 4);
      return Buffer.concat([body.subarray(0, at), body.subarray(end)]);
    });
    await assert.rejects(compareVersions(p.allowed, ask('branch:work', 'worktree:lane')), status(409));
  });

  it('keeps a staged file that is ignored, and one that was only meant to be added', async () => {
    const p = project();
    writeFileSync(join(p.repo, '.git', 'info', 'exclude'), 'kept.log\n');
    writeFileSync(join(p.lane, 'kept.log'), 'staged\n');
    git(p.lane, 'add', '--force', 'kept.log');
    writeFileSync(join(p.lane, 'meant.txt'), 'meant\n');
    git(p.lane, 'add', '--intent-to-add', 'meant.txt');
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.deepEqual(
      r.files.map((f) => [f.path, f.state, f.untracked, f.added]),
      [
        ['kept.log', 'added', undefined, 1],
        ['meant.txt', 'added', undefined, 1],
      ],
    );
  });

  it('goes on answering while it reads an index that a job made up', async () => {
    const p = project();
    const admin = join(p.repo, '.git', 'worktrees', 'lane');
    // An unknown part, full of the word that names a shared one, and many shared ones to look for.
    const own = readFileSync(join(admin, 'index')).subarray(0, -20);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(20 * 1024 * 1024);
    const body = Buffer.concat([own, Buffer.from('XXXX'), size, Buffer.alloc(20 * 1024 * 1024, 'link')]);
    writeFileSync(join(admin, 'index'), Buffer.concat([body, createHash('sha1').update(body).digest()]));
    for (let i = 0; i < 300; i++)
      writeFileSync(join(admin, `sharedindex.${createHash('sha1').update(String(i)).digest('hex')}`), '');
    let last = performance.now();
    let longest = 0;
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 10);
    try {
      await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
      await new Promise((done) => setTimeout(done, 20));
    } finally {
      clearInterval(beat);
    }
    // Looking for each name at each word took over 10 s; reading it once takes a small part of one.
    assert.ok(longest < 3000, `${Math.round(longest)} ms without an answer`);
  });

  it('lists a name longer than a path can be, and compares the rest', async () => {
    const p = project();
    const blob = git(p.repo, 'rev-parse', 'main:index.ts');
    // Fewer folders than git itself goes down, 512 or 2048.
    const deep = `${'a-folder'.padEnd(49, 'x')}/`.repeat(400) + 'b';
    execFileSync('git', ['-C', p.lane, 'update-index', '-z', '--index-info'], { input: `100644 ${blob}\t${deep}\0` });
    const tree = git(p.lane, 'write-tree');
    git(p.repo, 'branch', 'deep', git(p.repo, 'commit-tree', '-m', 'deep', tree));
    writeFileSync(join(p.lane, 'index.ts'), 'mine\n');
    const listed = async (from: string, files: unknown[]) => {
      const answer = compareVersions(p.allowed, ask(from, 'worktree:lane'));
      // Git for Windows can refuse such a path where it looks at the disk: then NERV refuses too, with no list at all.
      if (windows && (await answer.then(() => false, status(409)))) return;
      assert.deepEqual(
        (await answer).files.map((f) => [f.path.slice(0, 8), f.missing]),
        files,
      );
    };
    await listed('branch:work', [
      ['a-folder', 'name'],
      ['index.ts', undefined],
    ]);
    // Both sides have it: that no disk can hold it is no change.
    await listed('branch:deep', [['index.ts', undefined]]);
  });

  it('lists the files under a path of over 300 characters, which Windows takes only when asked', async () => {
    const p = project();
    const far = Array.from({ length: 5 }, (_, i) => `${i}`.padEnd(60, 'x')).join('/');
    mkdirSync(join(p.lane, far), { recursive: true });
    for (const name of ['changed.txt', 'gone.txt', 'same.txt']) writeFileSync(join(p.lane, far, name), 'one\n');
    git(p.lane, '-c', 'core.longpaths=true', 'add', '-A');
    git(p.lane, '-c', 'core.longpaths=true', 'commit', '-qm', 'far');
    writeFileSync(join(p.lane, far, 'changed.txt'), 'two\n');
    writeFileSync(join(p.lane, far, 'new.txt'), 'new\n');
    rmSync(join(p.lane, far, 'gone.txt'));
    const request = ask('branch:work', 'worktree:lane');
    const r = await compareVersions(p.allowed, request);
    assert.deepEqual(states(r.files), [
      `modified ${far}/changed.txt`,
      `deleted ${far}/gone.txt`,
      `added ${far}/new.txt`,
    ]);
    assert.equal(text((await open(p, request, `${far}/changed.txt`)).after), 'two\n');
  });

  it('refuses a project with more filters or worktrees than any has', async () => {
    const filters = project();
    const config = join(filters.repo, '.git', 'config');
    const many = Array.from({ length: 1001 }, (_, i) => `[filter "f${i}"]\n\tclean = x\n`).join('');
    writeFileSync(config, readFileSync(config, 'utf8') + many);
    await assert.rejects(compareVersions(filters.allowed, ask('main', 'branch:work')), /too many filters/);
    const p = project();
    for (let i = 0; i < 1001; i++) mkdirSync(join(p.repo, '.git', 'worktrees', `w${i}`));
    await assert.rejects(compareSides(p.allowed), /too many worktrees/);
  });

  it('follows no graft: the common commit is the one that the commits name', async () => {
    const p = project();
    const main = git(p.repo, 'rev-parse', 'main');
    writeFileSync(join(p.lane, 'mine.txt'), 'mine\n');
    save(p.lane, 'mine');
    const work = git(p.repo, 'rev-parse', 'work');
    const plain = await compareVersions(p.allowed, ask('main', 'branch:work', 'since-split'));
    mkdirSync(join(p.repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(p.repo, '.git', 'info', 'grafts'), `${main} ${work}\n`);
    const r = await compareVersions(p.allowed, ask('main', 'branch:work', 'since-split'));
    assert.deepEqual([r.common, states(r.files)], [plain.common, ['added mine.txt']]);
  });

  it('names a changed file that Git was told not to look at, and does not compare it', async () => {
    const p = project();
    for (const name of ['told.txt', 'same.txt', 'sparse.txt', 'away.txt']) writeFileSync(join(p.lane, name), 'one\n');
    save(p.lane, 'files');
    git(p.lane, 'update-index', '--assume-unchanged', 'told.txt', 'same.txt', 'gone.txt');
    git(p.lane, 'update-index', '--skip-worktree', 'sparse.txt', 'away.txt');
    writeFileSync(join(p.lane, 'told.txt'), 'two and more\n');
    writeFileSync(join(p.lane, 'sparse.txt'), 'two and more\n');
    for (const name of ['gone.txt', 'away.txt']) rmSync(join(p.lane, name));
    const index = readFileSync(join(p.repo, '.git', 'worktrees', 'lane', 'index'));
    const request = ask('branch:work', 'worktree:lane');
    const r = await compareVersions(p.allowed, request);
    // away.txt too: the mark could hide that a job deleted it.
    assert.deepEqual(
      r.files.map((f) => [f.path, f.state, f.missing, f.added]),
      ['away.txt', 'gone.txt', 'sparse.txt', 'told.txt'].map((path) => [path, 'modified', 'assumed', undefined]),
    );
    const file = await compareFile(p.allowed, { ...request, list: r.list, n: 3 });
    assert.deepEqual(file.after, { missing: 'assumed', size: 13 });
    assert.deepEqual(readFileSync(join(p.repo, '.git', 'worktrees', 'lane', 'index')), index);
  });

  it('counts the branches it leaves out because of a sign in their name', async () => {
    const p = project();
    // A pack file, as Windows takes no "<" in a file's name.
    const at = git(p.repo, 'rev-parse', 'main');
    const names = ['a<b', 'turn\u202eed'].map((name) => `${at} refs/heads/${name}\n`).join('');
    writeFileSync(join(p.repo, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${names}`);
    const sides = await compareSides(p.allowed);
    assert.deepEqual([sides.branches.toSorted(), sides.hidden], [['main', 'work'], 2]);
  });

  it('gives no name that holds a secret, and a very long one only in part', async () => {
    const p = project();
    git(p.repo, 'branch', `fix-${token()}`);
    git(
      p.repo,
      'worktree',
      'add',
      '-q',
      '-b',
      `job-${token('b')}`,
      join(p.root, 'sample.worktrees', `at-${token('c')}`),
    );
    const sides = await compareSides(p.allowed);
    assert.ok(!JSON.stringify(sides).includes('gh' + 'p_'));
    assert.deepEqual([sides.branches.toSorted(), sides.worktrees.map((w) => w.name)], [['main', 'work'], ['lane']]);
    assert.equal(sides.hidden, 3);
    const asked = await compareVersions(p.allowed, ask('main', `branch:fix-${token()}`));
    assert.ok(!JSON.stringify(asked).includes('gh' + 'p_'));

    // No disk holds such names, a commit does. The second is longer than a path can be.
    const blob = git(p.repo, 'rev-parse', 'main:index.ts');
    const list = join(p.root, 'tree');
    writeFileSync(list, [3000, 200_000].map((n) => `100644 blob ${blob}\t${'n'.repeat(n)}\0`).join(''));
    const tree = execFileSync('git', ['-C', p.repo, 'mktree', '-z'], {
      input: readFileSync(list),
      encoding: 'utf8',
    }).trim();
    git(p.repo, 'branch', 'long', git(p.repo, 'commit-tree', '-m', 'long', tree));
    const request = ask('main', 'branch:long');
    const r = await compareVersions(p.allowed, request);
    const n = r.files.findIndex((f) => f.path.startsWith('nnn'));
    const cut = 'n'.repeat(1000) + '…';
    assert.deepEqual(
      r.files.slice(n, n + 2).map((f) => [f.path, f.missing]),
      [
        [cut, undefined],
        [cut, 'name'],
      ],
    );
    assert.ok(JSON.stringify(r).length < 10_000);
    const file = await compareFile(p.allowed, { ...request, list: r.list, n });
    assert.equal(text(file.after), 'one\ntwo\nthree\n', 'it opens all the same');
    const longest = await compareFile(p.allowed, { ...request, list: r.list, n: n + 1 });
    assert.deepEqual([longest.before, longest.after], [{ missing: 'absent' }, { missing: 'name', size: 14 }]);
  });

  it('asks no other machine for an object that is missing', async () => {
    const p = project();
    const { command, ran } = trap(p);
    const blob = git(p.lane, 'rev-parse', 'main:main-only.txt');
    git(p.repo, 'config', 'extensions.partialClone', 'origin');
    git(p.repo, 'config', 'remote.origin.promisor', 'true');
    git(p.repo, 'config', 'remote.origin.url', `ext::${command}`);
    git(p.repo, 'config', 'protocol.ext.allow', 'always');
    rmSync(join(p.repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    await assert.rejects(compareVersions(p.allowed, ask('branch:work', 'main')), status(409));
    assert.ok(!ran());
  });
});

describe('F-174-T32 the lines of one file', () => {
  it('gives the two whole texts', async () => {
    const p = project();
    const long = lines(400);
    writeFileSync(join(p.lane, 'long.txt'), long);
    save(p.lane, 'long');
    const split = git(p.lane, 'rev-parse', 'HEAD');
    writeFileSync(join(p.lane, 'long.txt'), long.replace('line 200\n', 'other\n'));
    const r = await open(p, ask(`commit:${split}`, 'worktree:lane'), 'long.txt');
    assert.deepEqual(r.before, { text: long, hidden: false });
    assert.deepEqual(r.after, { text: long.replace('line 200\n', 'other\n'), hidden: false });
  });

  it('hides secrets on both sides as the Changes tab does, and says on which', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'settings.txt'), `first\n${token('a')}\nlast\n`);
    save(p.lane, 'settings');
    const before = git(p.lane, 'rev-parse', 'HEAD');
    writeFileSync(join(p.lane, 'settings.txt'), `first\n${token('b')}\nlast\n`);
    const r = await open(p, ask(`commit:${before}`, 'worktree:lane'), 'settings.txt');
    const hidden = { text: 'first\n[redacted]\nlast\n', hidden: true };
    assert.deepEqual([r.before, r.after], [hidden, hidden]);
  });

  it('hides a secret in a file’s name', async () => {
    const p = project();
    writeFileSync(join(p.lane, `${token()}.txt`), 'x\n');
    const r = await compareVersions(p.allowed, ask('branch:work', 'worktree:lane'));
    assert.ok(!JSON.stringify(r).includes(token()));
    const file = await compareFile(p.allowed, { ...ask('branch:work', 'worktree:lane'), list: r.list, n: 0 });
    assert.equal(text(file.after), 'x\n', 'it opens all the same');
    assert.ok(!JSON.stringify(file).includes(token()));
  });

  it('gives no text of a binary file or one over the limit, and says why', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'data.bin'), Buffer.from([0, 1, 2]));
    writeFileSync(join(p.lane, 'big.txt'), 'x\n'.repeat(MAX_TEXT / 2 + 1));
    writeFileSync(join(p.lane, 'fits.txt'), 'x\n'.repeat(MAX_TEXT / 2));
    save(p.lane, 'sizes');
    const request = ask('main', 'branch:work', 'since-split');
    const of = async (path: string) => (await open(p, request, path)).after;
    assert.deepEqual(await of('data.bin'), { missing: 'binary', size: 3 });
    assert.deepEqual(await of('big.txt'), { missing: 'large', size: MAX_TEXT + 2 });
    assert.equal((text(await of('fits.txt')) as string).length, MAX_TEXT);
  });

  it('gives a renamed file against its old text', async () => {
    const p = project();
    renameSync(join(p.lane, 'old name.txt'), join(p.lane, 'new name.txt'));
    appendFileSync(join(p.lane, 'new name.txt'), 'end\n');
    const r = await open(p, ask('branch:work', 'worktree:lane'), 'new name.txt');
    assert.equal(r.file.from, 'old name.txt');
    assert.deepEqual([text(r.before), text(r.after)], [lines(20), lines(20) + 'end\n']);
  });
});
