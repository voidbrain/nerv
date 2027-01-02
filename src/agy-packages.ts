import { execFile } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { shown } from './agy-rules.ts';
import { CodingAgentError } from './coding-agent-error.ts';
import { gitCommandEnv } from './tool-path.ts';
import { committedFile } from './step-procedures.ts';

/** What a runner's `prepare` gets: the job's folders, and the landed commit its branch leaves the default branch at. */
export interface JobPreparation {
  repoPath: string;
  worktreePath: string;
  start: string | undefined;
  signal: AbortSignal;
}

const FILES = ['package.json', 'package-lock.json', '.npmrc'];
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** The text of a file in the worktree; null when there is nothing under that name. */
function fileText(path: string): string | null {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`${path} is not as it landed`);
  return readFileSync(path, 'utf8');
}

/**
 * B-493-T07: an agy job cannot read `~/.npm`, so NERV installs its packages before agy runs: `npm ci` from the cache,
 * with no install script and without the owner's npm settings. npm runs outside any sandbox, so it never runs in the
 * worktree, where an earlier job may have written: it gets the package files as they landed, in a folder of its own,
 * and a branch that changed them is refused. Only the finished node_modules moves to the worktree.
 */
export async function installAgyPackages(job: JobPreparation, env = process.env): Promise<void> {
  const { repoPath, worktreePath, start } = job;
  try {
    const landed = new Map<string, string | null>();
    for (const file of FILES) landed.set(file, start ? await committedFile(repoPath, start, file) : null);
    for (const file of FILES)
      if (fileText(join(worktreePath, file)) !== landed.get(file)) throw new Error(`${file} is not as it landed`);
    const target = join(worktreePath, 'node_modules');
    const present = lstatSync(target, { throwIfNoEntry: false });
    if (present && !present.isDirectory()) throw new Error('node_modules is not as it landed');
    const lock = landed.get('package-lock.json');
    if (present || !lock) return;
    const packages = Object.keys((JSON.parse(lock) as { packages?: object }).packages ?? {}).filter((path) => path);
    if (!packages.length) return;
    if (packages.some((path) => !path.startsWith('node_modules/')))
      throw new Error('a repository with npm workspaces is not supported');
    // Beside the worktree, so that the move stays on one disk.
    const dir = mkdtempSync(`${worktreePath}.packages-`);
    try {
      for (const [file, text] of landed) if (text !== null) writeFileSync(join(dir, file), text);
      const [user, global] = [join(dir, '.npm-user'), join(dir, '.npm-global')];
      for (const empty of [user, global]) writeFileSync(empty, '');
      await promisify(execFile)('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: dir,
        env: {
          PATH: gitCommandEnv().PATH,
          HOME: env.HOME || homedir(),
          npm_config_userconfig: user,
          npm_config_globalconfig: global,
          npm_config_update_notifier: 'false',
        },
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        signal: job.signal,
      });
      renameSync(join(dir, 'node_modules'), target);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    const why = (e as { stderr?: string }).stderr?.trim() || (e instanceof Error ? e.message : String(e));
    const message = `setup: the job's packages could not be installed: ${shown(why, 300)}`;
    throw new CodingAgentError(message, { tokens: 0, costUsd: 0 }, undefined, false, 'install-failed');
  }
}
