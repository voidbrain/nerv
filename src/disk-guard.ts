/**
 * B-440-T01: the two real calls behind the queue supervisor's disk guard: the free space of a volume and the worktree
 * sweep of a coding repository (the repository's own tools/worktree-sweep.mjs, with --apply).
 */
import { execFile, type ExecFileException } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statfsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { repositoryGitEnvAsync } from './coding-job-git-env.ts';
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
const MAX_LINE = 2000;
const MAX_OUTPUT_MB = 16;

/** The repository's folder as given and as it really is; read before the sweep, since it can be gone after it. */
function foldersOf(localPath: string): string[] {
  try {
    return [localPath, realpathSync(localPath)];
  } catch {
    return [localPath];
  }
}

/**
 * What `text` says without a secret, a host, or a path that is not the repository's or its worktrees': from where such
 * a path starts the rest is left out, since nothing says where it ends.
 */
function withoutPaths(text: string, folders: readonly string[]): string {
  // The slashes of the project's own paths, kept apart meanwhile.
  const [slash, back] = ['\u0001', '\u0002'];
  let out = redactOutput(text).replace(/\p{Cc}/gu, ' ');
  // A JavaScript error writes a Windows path with each backslash doubled.
  for (const root of new Set(folders.flatMap((p) => [p, p.replaceAll('\\', '\\\\')]))) {
    const parts = out.split(root);
    out = parts.reduce((said, part) => {
      const own = /^(?:\.worktrees)?(?:[\\/][^\s'"`:]*)?/.exec(part)![0];
      const ours = !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(own) && (own !== '' || /^(?:[\s'"`:]|$)/.test(part));
      if (!ours) return said + root + part;
      return said + basename(folders[0]!) + own.replaceAll('/', slash).replaceAll('\\', back) + part.slice(own.length);
    });
  }
  return out
    .replace(/(?:[a-z][\w+.-]*:\/\/|\b[a-z]:(?=[\\/])|[\w.~-]*)[\\/].*$/is, 'another folder or address')
    .replace(/\S+@\S+|\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:[\da-f]*:){2,}[\da-f:.]*/gi, 'another host')
    .replace(/\b(host(?:name)?:?|ENOTFOUND|EAI_AGAIN|ECONNREFUSED)\s+(?!another host)\S+/gi, '$1 another host')
    .replaceAll(slash, '/')
    .replaceAll(back, '\\');
}

/** B-628: why a sweep failed: how it ended, and the error it wrote (a trace ends with lines that say nothing). */
function sweepFailure(error: ExecFileException, stderr: string, folders: readonly string[]): string {
  const lines = stderr.split(/[\r\n]+/).map((l) => l.trim());
  const line =
    lines.findLast((l) => /^\w*Error(?: \[\w+\])?: /.test(l)) ??
    lines.findLast((l) => l && !/^Node\.js v\d/.test(l)) ??
    '';
  const end =
    (error.code as unknown) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      ? `stopped: it wrote more than ${MAX_OUTPUT_MB} MB`
      : error.killed
        ? `stopped after ${SWEEP_MINUTES} minutes`
        : error.signal
          ? `ended by ${error.signal}`
          : typeof error.code === 'number'
            ? `exit code ${error.code}`
            : `not run (${error.code})`;
  let said = '';
  try {
    // A line can be megabytes long.
    said = withoutPaths(line.slice(0, 10 * MAX_WHY), folders);
  } catch {
    // How it ended is said all the same.
  }
  return end + (said && `: ${said.length > MAX_WHY ? `${said.slice(0, MAX_WHY - 1)}…` : said}`);
}

/** B-559-T02: a sweep that failed, with what it had said about leftovers until then. */
export class SweepFailed extends Error {
  readonly lines: readonly string[];
  constructor(why: string, lines: readonly string[]) {
    super(why);
    this.lines = lines;
  }
}

/**
 * B-559-T02: what a sweep printed about the leftovers in the temporary folder: every line after the worktrees' sum, a
 * path as its last name only. The lines that count one batch are left out, for the entry's own line follows; when none
 * does, because the sweep was stopped, they are added up.
 */
function leftoverLines(stdout: string): string[] {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  const sum = lines.findIndex((line) => /^\d+ worktree\(s\), /.test(line));
  const said: string[] = [];
  const batches = new Map<string, number>();
  for (const line of sum < 0 ? [] : lines.slice(sum + 1)) {
    const batch = /^(\S+\*): (\d+) removed$/.exec(line);
    if (batch) batches.set(batch[1]!, (batches.get(batch[1]!) ?? 0) + Number(batch[2]));
    else
      said.push(
        redactOutput(line.slice(0, MAX_LINE))
          .replace(/(?<![\w.~-])\/\S*\//g, '')
          .replace(/\p{Cc}/gu, ' '),
      );
  }
  for (const [name, removed] of batches)
    if (!said.some((line) => line.startsWith(`${name} `))) said.push(`${name}: ${removed} removed`);
  return said;
}

const NOT_JUDGED = /^\d+ worktrees? kept, not judged: /;
/** B-559-T02: why the sweep could not judge some worktrees, when `line` says so. */
export const notJudged = (line: string): string | undefined =>
  NOT_JUDGED.test(line) ? line.replace(NOT_JUDGED, '') : undefined;
/** The line that says how many worktrees the sweep kept because it could not judge them; none when it judged all. */
function unjudgedLine(stdout: string, folders: readonly string[]): string[] {
  const whys = stdout.split(/\r?\n/).flatMap((line) => {
    // "path  [branch]  size  state: kept"
    const state = /^.*? {2}\[[^\]]*\] {2}.*? {2}(.*): kept$/.exec(line)?.[1] ?? '';
    const unread =
      /^cannot be judged: |^whether .* links to it cannot be read|^processes cannot be |^the job database .* cannot be read/;
    return unread.test(state) ? [state.replace(/^cannot be judged: /, '')] : [];
  });
  if (!whys.length) return [];
  const why = [...new Set(whys)]
    .slice(0, 3)
    .map((w) => withoutPaths(w.slice(0, 10 * MAX_WHY), folders).slice(0, MAX_WHY));
  return [`${whys.length} worktree${whys.length === 1 ? '' : 's'} kept, not judged: ${[...new Set(why)].join('; ')}`];
}

const OTHER_COPY = 'its tools/worktree-sweep.mjs is not the one on origin/';
/** B-559-T02: the branch whose tool is another one than the copy that ran, when a line says so. */
export const otherCopy = (lines: readonly string[]): string | undefined =>
  lines.find((line) => line.startsWith(OTHER_COPY))?.slice(OTHER_COPY.length);
/**
 * A sweep runs from the repository's own folder, which can be far behind: its copy of the tool against the branch as
 * last fetched, by the names of the two blobs; nothing is fetched or written. What cannot be compared says nothing.
 */
async function otherCopyLine(localPath: string, tool: string, branch: string): Promise<string[]> {
  try {
    const bytes = readFileSync(tool);
    const env = await repositoryGitEnvAsync(localPath);
    const args = ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}:tools/worktree-sweep.mjs`];
    const theirs = (await promisify(execFile)('git', args, { cwd: localPath, env })).stdout.trim();
    const blob = (b: Buffer) =>
      createHash(theirs.length === 64 ? 'sha256' : 'sha1')
        .update(`blob ${b.length}\0`)
        .update(b)
        .digest('hex');
    // Windows can check a file out with its own line ends.
    const same = blob(bytes) === theirs || blob(Buffer.from(bytes.toString().replaceAll('\r\n', '\n'))) === theirs;
    return same ? [] : [OTHER_COPY + branch];
  } catch {
    return [];
  }
}

/**
 * Runs `node tools/worktree-sweep.mjs --apply` in the repository and gives what it said about leftovers, the worktrees
 * it could not judge, and whether its copy is not the one on origin's `branch`; undefined for a repository without the
 * tool, which is left alone. A sweep that fails rejects with why (SweepFailed).
 */
export async function sweepRepo(
  localPath: string,
  timeout = SWEEP_MINUTES * 60_000,
  branch = 'main',
): Promise<string[] | undefined> {
  const tool = join(localPath, 'tools', 'worktree-sweep.mjs');
  if (!existsSync(tool)) return undefined;
  const folders = foldersOf(localPath);
  const copy = await otherCopyLine(localPath, tool, branch);
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tool, '--apply'],
      { cwd: localPath, timeout, maxBuffer: MAX_OUTPUT_MB * 1024 * 1024 },
      (error, stdout, stderr) => {
        const lines = [...copy, ...unjudgedLine(stdout, folders), ...leftoverLines(stdout)];
        if (error) reject(new SweepFailed(sweepFailure(error, stderr, folders), lines));
        else resolve(lines);
      },
    );
  });
}
