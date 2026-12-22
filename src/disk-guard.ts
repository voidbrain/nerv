/**
 * B-440-T01: the two real calls behind the queue supervisor's disk guard: the free space of a volume and the worktree
 * sweep of a coding repository (the repository's own tools/worktree-sweep.mjs, with --apply).
 */
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { databasePath } from './config.ts';

/** GB of free space (available to this user) on the volume that holds `path`. */
export function freeGB(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return (bavail * bsize) / 1024 ** 3;
}

/** Beside the copies: npm's cache, the build and the journal. */
const UPDATE_MARGIN_GB = 1;

/**
 * B-555-T02: why an update has too little free space, or undefined. It needs three copies of the database (the backup and
 * the trial's two) and a second node_modules (the trial installs the new dependencies beside the installed ones). An
 * unreadable size holds nothing back: the update itself still fails safely.
 */
export function shortOfSpace(home: string, source: string, free = () => freeGB(source)): string | undefined {
  try {
    const size = (path: string) => (existsSync(path) ? lstatSync(path).size : 0);
    const database = databasePath(home),
      modules = join(source, 'node_modules');
    let bytes = 3 * (size(database) + size(`${database}-wal`));
    if (existsSync(modules))
      for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true }))
        if (entry.isFile()) bytes += size(join(entry.parentPath, entry.name));
    const needed = bytes / 1024 ** 3 + UPDATE_MARGIN_GB,
      available = free(),
      gb = (n: number) => `${n.toFixed(1)} GB`;
    return available < needed
      ? `The update needs about ${gb(needed)} of free disk space; ${gb(available)} is free, ${gb(needed - available)} is missing.`
      : undefined;
  } catch {
    return undefined;
  }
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
