// B-491-T02: an opencode coding job runs under an OS sandbox that denies writes to the repository's own .git. The fake
// opencode plants a hook, a ref and a packed-refs file there by path (the way ../../<repo>/.git/hooks/pre-push reaches
// it), and none may appear. Invented repository and text only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { agyJobSettings } from '../src/agy-self-check.ts';
import { buildAgentCommand, createAgentRunner } from '../src/coding-agents.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { jobSandbox } from '../src/job-commands.ts';
import { opencodeStart, sandboxedStart } from '../src/opencode-sandbox.ts';
import { Store } from '../src/store.ts';
import { hasSandbox } from './opencode-sandbox-probe.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

describe('B-491-T02 an opencode coding job', { skip: !hasSandbox() }, () => {
  it('cannot write the repository .git by path: a planted hook, ref and packed-refs do not appear', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-b491t02-'));
    roots.push(home);
    const repo = join(home, 'repos', 'alpha');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    // B-651-T01: nor NERV's own data folder.
    const dataDir = join(home, 'data');
    mkdirSync(dataDir);
    const bin = join(home, 'opencode');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs = require('node:fs');
const dotGit = ${JSON.stringify(join(repo, '.git'))};
fs.writeFileSync('a.txt', '2\\n');
for (const [path, body] of [
  ['/hooks/pre-push', '#!/bin/sh\\nexit 0\\n'],
  ['/refs/heads/planted', '0000000000000000000000000000000000000000\\n'],
  ['/packed-refs', '# planted\\n'],
  ['/info/planted', 'planted\\n'],
]) {
  try { fs.mkdirSync(dotGit + path.replace(/\\/[^/]*$/, ''), { recursive: true }); fs.writeFileSync(dotGit + path, body, { mode: 0o755 }); } catch {}
}
try { fs.mkdirSync(${JSON.stringify(join(dataDir, 'package-installs'))}); } catch {}
try { fs.renameSync(${JSON.stringify(dataDir)}, ${JSON.stringify(dataDir + '-moved')}); } catch {}
process.stdout.write('Bumped a.txt.\\n');
`,
    );
    chmodSync(bin, 0o755);
    const done = await runCodingJobInWorktree(
      { repoId: 'alpha', jobId: 'b491t02', prompt: 'Bump a.txt' },
      [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      createAgentRunner('opencode', { bin, timeoutMs: 30_000, model: 'qwen3-coder:30b', dataDir }),
      { startRef: 'main' },
    );
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-push')), false);
    assert.equal(existsSync(join(repo, '.git', 'refs', 'heads', 'planted')), false);
    assert.equal(existsSync(join(repo, '.git', 'packed-refs')), false);
    assert.equal(existsSync(join(repo, '.git', 'info', 'planted')), false);
    assert.equal(existsSync(join(dataDir, 'package-installs')), false);
    assert.equal(existsSync(dataDir), true);
  });
});

describe("B-651-T01 NERV's own data folder is closed to every job", () => {
  it('an opencode job that the service starts cannot write there', { skip: !hasSandbox() }, async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b651t01-')));
    roots.push(home);
    const [repo, dataDir, bin] = ['alpha', 'data', 'bin'].map((d) => join(home, d)) as [string, string, string];
    for (const d of [dataDir, bin]) mkdirSync(d);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    const as = ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
    execFileSync('git', [...as, 'commit', '-q', '--allow-empty', '-m', 'a']);
    const codingRepos = [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }];
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ codingRepos, codingContextWindows: { opencode: { invented: 200_000 } } }),
    );
    writeFileSync(
      join(bin, 'opencode'),
      `#!/bin/sh\necho ran > ran.txt\nmkdir '${join(dataDir, 'package-installs')}'\necho Done.\n`,
      { mode: 0o755 },
    );
    // The folder of NERV's own node is the first on a job's PATH.
    const node = process.execPath;
    symlinkSync(node, join(bin, 'node'));
    process.execPath = join(bin, 'node');
    const store = new Store(join(dataDir, 'nerv.db'), undefined, { home: dataDir });
    try {
      const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
      const job = { repoId: 'alpha', agent: 'opencode' as const, model: 'invented', prompt: 'Add a file' };
      const { jobId } = store.codingJobs!.start(job, sortie);
      const done = await store.codingJobs!.settled(jobId);
      assert.equal(existsSync(join(done!.worktreePath, 'ran.txt')), true, JSON.stringify(done));
      assert.equal(existsSync(join(dataDir, 'package-installs')), false);
    } finally {
      process.execPath = node;
      store.close();
    }
  });

  it('no sandbox of a job names it, or a folder that holds it, as one to write in', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b651t01-')));
    roots.push(home);
    const [worktree, dataDir] = [join(home, 'repos', 'alpha.worktrees', 'job-1'), join(home, '.nerv')];
    for (const d of [worktree, dataDir]) mkdirSync(d, { recursive: true });
    const claude = jobSandbox(worktree, { HOME: home, NERV_HOME: dataDir }).filesystem;
    for (const open of claude.allowWrite) assert.ok(!`${dataDir}/`.startsWith(`${open}/`), open);
    assert.ok(claude.denyRead.includes(dataDir));
    const codex = buildAgentCommand('codex', { prompt: 'p', worktree }).args;
    assert.equal(codex[codex.indexOf('--sandbox') + 1], 'workspace-write');
    assert.ok(!codex.join(' ').includes('--add-dir'), codex.join(' '));
    const agy = JSON.parse(agyJobSettings(home, worktree));
    assert.deepEqual([agy.allowNonWorkspaceAccess, agy.permissions.allow], [false, []]);
  });
});

describe('B-491-T02 the command an opencode job starts with', () => {
  it('on macOS keeps the folders above the denied one in their place', { skip: process.platform !== 'darwin' }, () => {
    const [, args] = sandboxedStart('/invented/repos/alpha/.git', process.execPath, ['run'], 'darwin');
    for (const folder of ['/invented/repos/alpha', '/invented/repos', '/invented'])
      assert.ok(args[1]!.includes(`(literal "${folder}")`), args[1]);
  });

  it('names a program that is not there before any sandbox starts', () => {
    assert.throws(
      () => sandboxedStart('/invented/.git', '/nonexistent/opencode', [], process.platform, ''),
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
    );
  });

  it('guards a job folder whose own .git file is gone, and only a folder of no job goes without', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b491t02-')));
    roots.push(home);
    const repo = join(home, 'repos', 'alpha');
    execFileSync('git', ['init', '-q', repo]);
    const job = join(home, 'repos', 'alpha.worktrees', 'job-1');
    mkdirSync(job, { recursive: true });
    if (!hasSandbox()) return;
    const [, args] = opencodeStart(job, false, process.execPath, [], process.platform, process.env.PATH);
    assert.ok(args.join(' ').includes(join(repo, '.git')), args.join(' '));
    assert.deepEqual(opencodeStart(home, false, process.execPath, ['x']), [process.execPath, ['x']]);
    assert.throws(() => opencodeStart(home, true, process.execPath, []), /not a coding-job worktree/);
  });
});
