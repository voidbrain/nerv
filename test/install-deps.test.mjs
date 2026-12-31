// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

describe('B-098: dependency install guard for symlinked node_modules', () => {
  it('refuses installDependencies when node_modules is a symbolic link and leaves target intact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b098-'));
    const target = join(root, 'primary-node_modules');
    const worktree = join(root, 'worktree');
    mkdirSync(join(target, 'keep-pkg'), { recursive: true });
    writeFileSync(join(target, 'keep-pkg', 'index.js'), 'export default 1;\n');
    mkdirSync(worktree, { recursive: true });
    symlinkSync(target, join(worktree, 'node_modules'), 'dir');

    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      let called = false;
      assert.throws(
        () =>
          installDependencies({
            cwd: worktree,
            runner: () => {
              called = true;
              return { status: 0 };
            },
          }),
        (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          return /node_modules/i.test(msg) && /symbolic link/i.test(msg);
        },
      );
      assert.equal(called, false);
      assert.equal(existsSync(join(target, 'keep-pkg', 'index.js')), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('forwards npm ci arguments to runner when node_modules is absent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b098-ok-'));
    // Setup only (B-407): the disk guard off, so the runner's free space does not decide this test.
    writeFileSync(join(root, '.harness.json'), JSON.stringify({ disk: { minFreeGB: 0 } }));
    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      const calls = [];
      installDependencies({
        cwd: root,
        args: ['--ignore-scripts'],
        runner: (program, args, options) => {
          calls.push({ program, args, cwd: options.cwd });
          return { status: 0 };
        },
      });
      assert.deepEqual(calls, [{ program: 'npm', args: ['ci', '--ignore-scripts'], cwd: root }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses via CLI when node_modules is a symbolic link, naming the link', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b098-cli-')));
    const target = join(root, 'primary-node_modules');
    const worktree = join(root, 'worktree');
    mkdirSync(join(target, 'keep-pkg'), { recursive: true });
    writeFileSync(join(target, 'keep-pkg', 'index.js'), 'export default 1;\n');
    mkdirSync(worktree, { recursive: true });
    symlinkSync(target, join(worktree, 'node_modules'), 'dir');
    // Setup only (B-407): the CLI works from the folder above tools/, so it runs from a copy inside the worktree.
    mkdirSync(join(worktree, 'tools'));
    for (const f of ['install-deps.mjs', 'worktree-sweep.mjs', 'job-folder.mjs'])
      copyFileSync(resolve('tools', f), join(worktree, 'tools', f));

    try {
      let exitCode = 0;
      let stderr = '';
      try {
        execFileSync(process.execPath, [join(worktree, 'tools', 'install-deps.mjs')], {
          cwd: worktree,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        exitCode = err?.status ?? 1;
        stderr = err?.stderr ?? '';
      }
      assert.notEqual(exitCode, 0);
      assert.match(stderr, /node_modules/i);
      assert.match(stderr, /symbolic link/i);
      assert.equal(existsSync(join(target, 'keep-pkg', 'index.js')), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('B-407: dependency install refuses below disk.minFreeGB (Harness F-147)', () => {
  /** @param {unknown} disk */
  const project = (disk) => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b407-'));
    writeFileSync(join(root, '.harness.json'), JSON.stringify({ disk }));
    return root;
  };

  it('refuses below disk.minFreeGB, names npm run worktree:sweep and never runs npm ci', async () => {
    const root = project({ minFreeGB: 1e9 });
    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      let called = false;
      assert.throws(
        () =>
          installDependencies({
            cwd: root,
            runner: () => {
              called = true;
              return { status: 0 };
            },
          }),
        (err) => /below disk\.minFreeGB/.test(String(err)) && /npm run worktree:sweep/.test(String(err)),
      );
      assert.equal(called, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs npm ci when disk.minFreeGB is 0 (the guard off)', async () => {
    const root = project({ minFreeGB: 0 });
    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      let called = false;
      installDependencies({
        cwd: root,
        runner: () => {
          called = true;
          return { status: 0 };
        },
      });
      assert.equal(called, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * Runs `work` with statfsSync reporting `freeGB` of free space, then restores it.
   * @param {number} freeGB @param {() => void} work
   */
  const withFreeGB = (freeGB, work) => {
    const real = fs.statfsSync;
    // @ts-expect-error a stub with the two fields diskCheck reads
    fs.statfsSync = () => ({ bavail: (freeGB * 1024 ** 3) / 4096, bsize: 4096 });
    syncBuiltinESMExports();
    try {
      work();
    } finally {
      fs.statfsSync = real;
      syncBuiltinESMExports();
    }
  };

  it('with no .harness.json the guard is on at 10 GB: refuses at 5 GB free, runs npm ci at 20 GB', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b407-default-'));
    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      let calls = 0;
      const runner = () => {
        calls += 1;
        return { status: 0 };
      };
      withFreeGB(5, () =>
        assert.throws(
          () => installDependencies({ cwd: root, runner }),
          (err) => /below disk\.minFreeGB 10 GB/.test(String(err)),
        ),
      );
      assert.equal(calls, 0);
      withFreeGB(20, () => installDependencies({ cwd: root, runner }));
      assert.equal(calls, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the CLI reads .harness.json from the project root (the folder above tools/) when started in a subfolder', () => {
    // The real path: the CLI runs only when started by its own path (macOS links /var to /private/var).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b407-cli-')));
    try {
      mkdirSync(join(root, 'tools'));
      mkdirSync(join(root, 'sub'));
      for (const f of ['install-deps.mjs', 'worktree-sweep.mjs', 'job-folder.mjs'])
        copyFileSync(resolve('tools', f), join(root, 'tools', f));
      writeFileSync(join(root, '.harness.json'), JSON.stringify({ disk: { minFreeGB: 1e9 } }));
      let exitCode = 0;
      let stderr = '';
      try {
        execFileSync(process.execPath, [join(root, 'tools', 'install-deps.mjs')], {
          cwd: join(root, 'sub'),
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        exitCode = err?.status ?? 1;
        stderr = err?.stderr ?? '';
      }
      assert.notEqual(exitCode, 0);
      assert.match(stderr, /below disk\.minFreeGB/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('names a bad disk.minFreeGB value and never runs npm ci', async () => {
    const root = project({ minFreeGB: 'ten' });
    try {
      const { installDependencies } = await import('../tools/install-deps.mjs');
      let called = false;
      assert.throws(
        () =>
          installDependencies({
            cwd: root,
            runner: () => {
              called = true;
              return { status: 0 };
            },
          }),
        (err) => /disk\.minFreeGB/.test(String(err)) && /"ten"/.test(String(err)),
      );
      assert.equal(called, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
