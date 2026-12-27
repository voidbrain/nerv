/**
 * B-440-T01: the two real calls behind the queue supervisor's disk guard: the free space of a volume and the worktree
 * sweep of a coding repository (the repository's own tools/worktree-sweep.mjs, with --apply).
 */
import { execFile, type ExecFileException } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, statfsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { redactOutput } from './coding-job-output.ts';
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

const SWEEP_MINUTES = 30;
const MAX_WHY = 200;
const ELSEWHERE = 'another folder';

/** What `text` says without a secret, a sign-in in an address, and without a path outside the repository's folder and its worktrees. */
function withoutPaths(text: string, localPath: string): string {
  let out = redactOutput(text)
    .replaceAll('file://', '')
    .replace(/\/\/[^/\s@]+@/g, '//');
  // A JavaScript error writes a Windows path with each backslash doubled.
  for (const root of new Set([localPath, realpathSync(localPath)].flatMap((p) => [p, p.replaceAll('\\', '\\\\')])))
    for (const after of ['.worktrees', '/', '\\']) out = out.replaceAll(root + after, basename(localPath) + after);
  return (
    out
      .replace(/(['"`])(?:\/|[A-Za-z]:[\\/]).*?\1/g, `$1${ELSEWHERE}$1`)
      // Without quotes nothing says where a path with spaces ends.
      .replace(/(?<![\w.:/\\-])(?:\/|[A-Za-z]:[\\/])\S.*$/, ELSEWHERE)
  );
}

/** B-628: why a sweep failed: how it ended, and the error it wrote (a trace ends with lines that say nothing). */
function sweepFailure(error: ExecFileException, stderr: string, localPath: string): string {
  const lines = stderr.split('\n').map((l) => l.trim());
  const line =
    lines.findLast((l) => /^\w*Error(?: \[\w+\])?: /.test(l)) ??
    lines.findLast((l) => l && !/^Node\.js v\d/.test(l)) ??
    '';
  const end = error.killed
    ? `stopped after ${SWEEP_MINUTES} minutes`
    : error.signal
      ? `ended by ${error.signal}`
      : typeof error.code === 'number'
        ? `exit code ${error.code}`
        : `not run (${error.code})`;
  const said = withoutPaths(line, localPath);
  return end + (said && `: ${said.length > MAX_WHY ? `${said.slice(0, MAX_WHY - 1)}…` : said}`);
}

/**
 * Runs `node tools/worktree-sweep.mjs --apply` in the repository; a repository without the tool is left alone. A sweep
 * that fails rejects with why.
 */
export function sweepRepo(localPath: string): Promise<void> {
  const tool = join(localPath, 'tools', 'worktree-sweep.mjs');
  if (!existsSync(tool)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tool, '--apply'],
      { cwd: localPath, timeout: SWEEP_MINUTES * 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error, _stdout, stderr) => (error ? reject(new Error(sweepFailure(error, stderr, localPath))) : resolve()),
    );
  });
}
