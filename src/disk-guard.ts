/**
 * B-440-T01: the two real calls behind the queue supervisor's disk guard: the free space of a volume and the worktree
 * sweep of a coding repository (the repository's own tools/worktree-sweep.mjs, with --apply).
 */
import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import { join } from 'node:path';

/** GB of free space (available to this user) on the volume that holds `path`. */
export function freeGB(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return (bavail * bsize) / 1024 ** 3;
}

/** Runs `node tools/worktree-sweep.mjs --apply` in the repository; a repository without the tool is left alone. */
export function sweepRepo(localPath: string): Promise<void> {
  const tool = join(localPath, 'tools', 'worktree-sweep.mjs');
  if (!existsSync(tool)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tool, '--apply'],
      { cwd: localPath, timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}
