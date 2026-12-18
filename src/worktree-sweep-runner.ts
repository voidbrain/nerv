import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** B-440-T01: the least free space (GB) among the disks the given paths live on; null when none can be read. */
export function minFreeGB(paths: readonly string[], statfs: typeof statfsSync = statfsSync): number | null {
  const free: number[] = [];
  for (const path of paths) {
    try {
      const { bavail, bsize } = statfs(path);
      free.push((Number(bavail) * Number(bsize)) / 1024 ** 3);
    } catch {
      // A path that cannot be read says nothing about the disk.
    }
  }
  return free.length ? Math.min(...free) : null;
}

const SWEEP_TIMEOUT_MS = 10 * 60_000;

/**
 * B-440-T01: `node tools/worktree-sweep.mjs --apply` in each coding repo's own checkout, one after another; a repo
 * without the tool, or whose sweep fails, is skipped (the sweep itself never touches a dirty, unpushed or busy worktree).
 */
export async function sweepRepos(
  repos: readonly { id: string; localPath: string }[],
  run: (file: string, args: string[], cwd: string) => Promise<unknown> = (file, args, cwd) =>
    promisify(execFile)(file, args, { cwd, timeout: SWEEP_TIMEOUT_MS, maxBuffer: 16 << 20 }),
  exists: (path: string) => boolean = existsSync,
): Promise<void> {
  for (const repo of repos) {
    const tool = join(repo.localPath, 'tools', 'worktree-sweep.mjs');
    if (!exists(tool)) continue;
    await run(process.execPath, [tool, '--apply'], repo.localPath).catch(() =>
      console.error(`Worktree sweep failed in ${repo.id}.`),
    );
  }
}
