#!/usr/bin/env node
// Guarded dependency install: refuses `npm ci` when `node_modules` is a symbolic link
// so a worktree install cannot empty the primary checkout's dependencies (B-098), and below
// disk.minFreeGB of free disk (.harness.json; the template's diskCheck, Harness F-147, B-407).
import { spawnSync } from 'node:child_process';
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diskCheck } from './worktree-sweep.mjs';

/**
 * Refuses dependency installation if `<cwd>/node_modules` is a symbolic link or the disk
 * holds less than `disk.minFreeGB` of `<cwd>/.harness.json`, then runs `npm ci` with any forwarded arguments.
 * @param {{cwd?: string, args?: string[], runner?: (program: string, args: string[], options: {cwd: string}) => {status: number | null, error?: Error}}} [options]
 */
export function installDependencies({ cwd = process.cwd(), args = [], runner } = {}) {
  const modulesPath = join(cwd, 'node_modules');
  let stat = null;
  try {
    stat = lstatSync(modulesPath);
  } catch (err) {
    if (!err || typeof err !== 'object' || !('code' in err) || err.code !== 'ENOENT') {
      throw err;
    }
  }
  if (stat && stat.isSymbolicLink()) {
    const target = readlinkSync(modulesPath);
    throw new Error(
      `Refusing dependency install: ${modulesPath} is a symbolic link -> ${target}. Remove the link first (rm node_modules, not its contents) before running npm ci.`,
    );
  }

  const disk = diskCheck(cwd);
  if (!disk.ok) throw new Error(`Refusing dependency install: ${disk.message}`);

  const run =
    runner ??
    ((program, cmdArgs, options) =>
      spawnSync(program, cmdArgs, {
        ...options,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      }));

  const result = run('npm', ['ci', ...args], { cwd });
  if (result.error) throw result.error;
  if (typeof result.status === 'number' && result.status !== 0) {
    throw new Error(`npm ci failed with exit code ${result.status}`);
  }
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  try {
    // The project root (the folder above tools/), wherever it is started, as the template's install-deps does.
    installDependencies({ cwd: fileURLToPath(new URL('..', import.meta.url)), args: process.argv.slice(2) });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
