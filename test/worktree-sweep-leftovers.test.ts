// B-559-T02: the empty folders NERV's own files leave in the Mac's temporary folder: the list in .harness.json names
// only what the named file makes, and the supervisor's sweep removes them with the Harness's real tool. The tool runs on
// an invented temporary folder, which a stand-in for getconf names; the real one is never read.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sweepRepo } from '../src/disk-guard.ts';
// @ts-expect-error a plain ES module tool without types
import { leftoverEntries } from '../tools/worktree-sweep.mjs';

const stamp = JSON.parse(readFileSync('.harness.json', 'utf8')) as {
  worktreeSweep: { chromeLeftovers?: boolean; leftovers?: { start: string; madeBy: string; hours: number }[] };
};

it('.harness.json names only temporary folders that the named file makes', () => {
  const list = stamp.worktreeSweep.leftovers ?? [];
  assert.ok(list.some((e) => e.start === 'nerv-photos-' && e.madeBy === 'src/photos.ts'));
  for (const { start, madeBy } of list) {
    assert.match(madeBy, /^(?:src|test|tools)\/[\w./-]+$/);
    const made = [...readFileSync(madeBy, 'utf8').matchAll(/mkdtemp(?:Sync)?\([^'`;]*tmpdir\(\)[^'`;]*'([^']+)'/g)];
    assert.ok(
      made.some((m) => m[1] === start),
      `${madeBy} makes no ${start} folder any more`,
    );
  }
  // Owner, 2026-12-29: "should already be". Off, Chrome's leftovers fill the disk and nothing says so.
  assert.equal(stamp.worktreeSweep.chromeLeftovers, true);
  assert.equal(leftoverEntries(stamp).length, list.length + 3, 'the tool takes the list and Chrome’s three kinds');
});

it(
  'the sweep removes an old unused one and says so; one in use, a new and a full one stay',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sweep-real-')));
    const shut = join(root, 'relay.worktrees', 'half', 'shut');
    t.after(() => {
      if (existsSync(shut)) chmodSync(shut, 0o700);
      rmSync(root, { recursive: true, force: true });
    });
    const [temp, bin, repo] = ['T', 'bin', 'relay'].map((n) => join(root, n)) as [string, string, string];
    for (const dir of [temp, bin, join(repo, 'tools')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(bin, 'getconf'), `#!/bin/sh\necho '${temp}/'\n`);
    chmodSync(join(bin, 'getconf'), 0o755);
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(
      join(repo, '.harness.json'),
      JSON.stringify({ worktreeSweep: { leftovers: stamp.worktreeSweep.leftovers ?? [] } }),
    );
    // One folder of a worktree cannot be read: the tool keeps that worktree and cannot judge it.
    const git = (...args: string[]) =>
      spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repo });
    git('commit', '-q', '--allow-empty', '-m', 'invented');
    git('worktree', 'add', '-q', join(root, 'relay.worktrees', 'half'));
    mkdirSync(shut, { mode: 0o000 });
    // The real tool as on a Mac; it does not start unless the invented folder is the one it will be told.
    const tool = resolve('tools/worktree-sweep.mjs');
    writeFileSync(
      join(repo, 'tools', 'worktree-sweep.mjs'),
      `import { execFileSync } from 'node:child_process';
    if (execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim() !== ${JSON.stringify(temp + '/')}) throw Error('not the invented folder');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    process.argv[1] = ${JSON.stringify(tool)};
    await import(${JSON.stringify(pathToFileURL(tool).href)});`,
    );
    const old = { PATH: process.env.PATH, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
    t.after(() => {
      for (const [k, v] of Object.entries(old))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    });
    process.env.PATH = bin + delimiter + process.env.PATH;
    process.env.XDG_STATE_HOME = join(root, 'state');

    const folder = (id: string, hours: number, holds?: string) => {
      const path = join(temp, `nerv-photos-${id}`);
      mkdirSync(path);
      if (holds) writeFileSync(join(path, holds), 'invented');
      const at = Date.now() / 1000 - hours * 3600;
      if (holds) utimesSync(join(path, holds), at, at);
      utimesSync(path, at, at);
      return path;
    };
    const [unused, used, recent, full] = [
      folder('aB3dE6', 30),
      folder('Zz9yX1', 30),
      folder('Kk1Ll2', 2),
      folder('Mm3Nn4', 30, 'one.jpg'),
    ];
    const child = spawn(process.execPath, ['-e', "console.log('up'); setInterval(() => {}, 1000)"], { cwd: used });
    t.after(() => child.kill('SIGKILL'));
    await new Promise((up) => child.stdout.once('data', up));

    const lines = (await sweepRepo(repo)) ?? [];
    assert.deepEqual(
      [unused, used, recent, full].map((p) => existsSync(p)),
      [false, true, true, true],
    );
    const line = lines.find((l) => l.startsWith('nerv-photos-*'))!;
    assert.match(line, /^nerv-photos-\* \(made by src\/photos\.ts\): 1 removed, .*3 stay: /);
    assert.match(line, /1 in use/);
    assert.match(lines[0]!, /^1 worktree kept, not judged: EACCES.*relay\.worktrees\/half\/shut/);
    assert.equal(lines.length, 1 + stamp.worktreeSweep.leftovers!.length, 'one line for each entry');
    assert.ok(lines.every((l) => !l.includes(root)));
  },
);
