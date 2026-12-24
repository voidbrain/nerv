import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { jobGitDirs } from './coding-job.ts';
import { killChild } from './kill-child.ts';

/**
 * B-493-T10: what an agy job left running, looked for before NERV reads its lent Git folder (docs/decisions/coding-jobs.md,
 * Antigravity). NERV ends only what it followed from agy's own start (`DescendantTracker`). Whatever else of the job
 * still runs is known by agy's sandbox, which it cannot leave: each job's carries a mark, one folder of NERV's that it
 * may not read beside one that it may. The mark is a way of looking and never a reason to end a process: a wrong one costs
 * a refused job and nothing else.
 */

/** The mark of one job: two folders with random names in a random folder, where the job can write nothing. */
export interface JobMark {
  /** The folder the job's rules close, with a file `file` in it. */
  closed: string;
  /** The folder beside it that they leave as it is, with a file `file` too. */
  open: string;
}

/** The first part of its folder's name holds the number of the NERV that made it. Outside the home folder, which agy's sandbox closes to reads, and the temp folders, which it lets a job write. */
const MARKS = process.platform === 'darwin' ? '/Users/Shared' : '/var/tmp';
const MARK = /^nerv-job-(\d+)-\w{6}$/;

type PlacedMark = JobMark & { remove: () => void };

function placeMark(closed: string, open: string): PlacedMark {
  for (const folder of [closed, open]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'file'), '');
  }
  utimesSync(dirname(closed), new Date(), new Date());
  return { closed, open, remove: () => rmSync(dirname(closed), { recursive: true, force: true }) };
}

/** Whether the NERV that made a mark's folder still runs. */
function ofLiveNerv(folder: string): boolean {
  try {
    process.kill(Number(MARK.exec(folder)![1]), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Longer than a look takes, which places the mark of a NERV that is gone again. */
const IN_USE_MS = 120_000;

/** Removes the marks of a NERV that was killed, at NERV's start and before a job, but none that a look may be using. */
export function clearMarks(): void {
  for (const name of readdirSync(MARKS).filter((n) => MARK.test(n))) {
    const found = lstatSync(join(MARKS, name), { throwIfNoEntry: false });
    if (!found?.isDirectory() || found.uid !== process.getuid?.() || Date.now() - found.mtimeMs < IN_USE_MS) continue;
    if (!ofLiveNerv(name)) rmSync(join(MARKS, name), { recursive: true, force: true });
  }
}

export function markJob(): PlacedMark {
  clearMarks();
  const dir = realpathSync(mkdtempSync(join(MARKS, `nerv-job-${process.pid}-`)));
  const name = () => join(dir, randomBytes(8).toString('hex'));
  return placeMark(name(), name());
}

/** Whether a folder is in a temp folder: agy lets every job write those, so another job could reach the folder. */
export function inTempFolder(path: string): boolean {
  const real = realpathSync(path) + sep;
  return ['/tmp', '/private/tmp', '/private/var/tmp', '/private/var/folders', realpathSync(tmpdir())].some((temp) =>
    real.startsWith(temp + sep),
  );
}

/**
 * How often in a row it must find none and the pause between those looks, how long it waits for a found one to end, and
 * how long it looks at most: at a load of 90 a look can take a second.
 */
const LOOK = { quiet: 10, pauseUs: 50_000, foundMs: 3000, forMs: 30_000 };

/**
 * Lists the processes and asks about them in one script, the new ones first, so that a job's process that keeps moving
 * on to a new child is met in the milliseconds it lives. It sends no signal. `sandbox_check` takes the path as a variable argument, which
 * Apple silicon passes on the stack: after eight others, so five are fillers. It says "refused" for
 * every path of a process that is gone, which so does not show the mark: programs that start and end all the time, as on
 * a busy Mac, keep no look from its end.
 */
const FIND = `ObjC.import('Foundation');
ObjC.bindFunction('proc_listallpids', ['int', ['void *', 'int']]);
ObjC.bindFunction('proc_listpids', ['int', ['unsigned int', 'unsigned int', 'void *', 'int']]);
ObjC.bindFunction('proc_name', ['int', ['int', 'void *', 'unsigned int']]);
ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'int', 'int', 'int', 'int', 'int', 'char *']]);
ObjC.bindFunction('usleep', ['int', ['int']]);
const MAX = 100000;
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digit = new Uint8Array(128);
for (let i = 0; i < 64; i++) digit[DIGITS.charCodeAt(i)] = i;
const data = $.NSMutableData.dataWithLength(4 * MAX);
// The first n numbers in data, read as base64: one call for all, where reading each number is a call of its own.
function numbers(n) {
  const text = data.subdataWithRange($.NSMakeRange(0, 4 * n)).base64EncodedStringWithOptions(0).js;
  const bytes = new Uint8Array(4 * n + 4);
  for (let i = 0, at = 0; i < text.length; i += 4) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => digit[text.charCodeAt(i + k)]);
    const three = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[at++] = three >> 16;
    bytes[at++] = three >> 8;
    bytes[at++] = three;
  }
  return Array.from(new Int32Array(bytes.buffer, 0, n));
}
function run([closed, open, control, bystander, only]) {
  // An empty list is none, never all.
  const groups = only === undefined ? null : only.split(',').filter(Boolean).map(Number);
  const list = () => {
    if (groups) return groups.flatMap((group) => numbers($.proc_listpids(2, group, data.mutableBytes, 4 * MAX) / 4));
    const n = $.proc_listallpids(data.mutableBytes, 4 * MAX);
    if (n <= 0 || n >= MAX) throw Error('macOS gave no list of processes');
    return numbers(n);
  };
  const refused = (pid, path) => $.sandbox_check(pid, 'file-read-data', 1, 0, 0, 0, 0, 0, path) !== 0;
  // The first again at the end: one that is gone, or a number another program got meanwhile, does not show it.
  const marked = (pid) => refused(pid, closed) && !refused(pid, open) && refused(pid, closed);
  const name = (pid) => {
    const n = $.proc_name(pid, data.mutableBytes, 64);
    if (n <= 0) return '';
    return $.NSString.alloc.initWithDataEncoding(data.subdataWithRange($.NSMakeRange(0, n)), 4).js || '';
  };
  const own = [Number(control), Number(bystander)];
  // A folder of the mark that is gone or closed to all is refused to every process with a sandbox.
  const checkMark = () => {
    if (!marked(own[0])) throw Error('its control does not show the mark');
    if (refused(own[1], closed) || refused(own[1], open)) throw Error('a process of its own outside the job cannot read the mark');
  };
  const start = Date.now();
  let before = new Set();
  let found = [];
  let quiet = 0;
  while (Date.now() - start < ${LOOK.forMs}) {
    checkMark();
    const pids = list().filter((pid) => pid > 0 && !own.includes(pid));
    const newFirst = [...pids.filter((pid) => !before.has(pid)), ...pids.filter((pid) => before.has(pid))];
    const now = newFirst.filter(marked).map((pid) => ({ pid, name: name(pid) }));
    checkMark();
    before = new Set(pids);
    if (now.length) {
      found = now;
      quiet = 0;
      if (Date.now() - start > ${LOOK.foundMs}) break;
    } else if (++quiet === ${LOOK.quiet}) return '[]';
    else $.usleep(${LOOK.pauseUs});
  }
  if (!found.length) throw Error('this Mac was too busy to finish looking');
  return JSON.stringify(found);
}`;

/** The control: what a job's process looks like to macOS. */
const CONTROL = '(version 1)(allow default)(deny file-read* (subpath (param "CLOSED")))';
/** The other control: a program with a sandbox that does not name the mark must be able to read both folders. */
const BYSTANDER = '(version 1)(allow default)';

export interface LeftProcess {
  pid: number;
  name: string;
}

/**
 * The processes whose sandbox carries the job's mark: none, after ten looks in a row that found none, or those still
 * there after 3 s (30 s at most). It ends nothing. Two processes of NERV's own are asked before and after each look: one with the mark
 * must show it, one with a sandbox of another kind must not. Otherwise this is an error and never "nothing is running". That
 * agy's sandbox carries the mark is seen by the self-check before the job. `groups`, for tests: the only process groups
 * it looks at.
 */
export async function findJobProcesses(mark: JobMark, groups?: readonly number[]): Promise<LeftProcess[]> {
  const cannotTell = (why: string) => new Error(`NERV could not check whether something of the job still runs: ${why}`);
  if (process.platform !== 'darwin') throw cannotTell('only macOS can be asked');
  const controls = [CONTROL, BYSTANDER].map((profile) =>
    spawn('/usr/bin/sandbox-exec', ['-D', `CLOSED=${mark.closed}`, '-p', profile, '/bin/cat'], {
      stdio: ['pipe', 'pipe', 'ignore'],
    }),
  );
  // B-586-T03: first of all: one that cannot start has no pid, may have no streams, and says so a moment later.
  for (const control of controls) control.on('error', () => undefined);
  try {
    if (controls.some((control) => control.pid === undefined)) throw new Error('its control did not start');
    await Promise.all(
      controls.map((control) => {
        control.stdin.on('error', () => undefined); // it ended: said below
        control.stdin.write('\n');
        return Promise.race([
          once(control.stdout, 'data'),
          once(control, 'close').then(() => Promise.reject(new Error('its control did not start'))),
        ]);
      }),
    );
    const paths = [join(mark.closed, 'file'), join(mark.open, 'file')];
    const pids = controls.map((control) => String(control.pid));
    const args = ['-l', 'JavaScript', '-e', FIND, ...paths, ...pids, ...(groups ? [groups.join()] : [])];
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', args, { timeout: LOOK.forMs + 20_000 });
    return JSON.parse(stdout) as LeftProcess[];
  } catch (e) {
    const { stderr, message } = e as { stderr?: string; message: string };
    throw cannotTell((stderr?.trim() || message).split('\n')[0]!);
  } finally {
    for (const control of controls) killChild(control, 'SIGKILL');
  }
}

/** Why nothing may be taken from the job or lent to it: something of it still runs, or NERV could not check. */
export async function stillRunning(mark: JobMark, find = findJobProcesses): Promise<string | undefined> {
  try {
    const left = await find(mark);
    if (!left.length) return undefined;
    // The job chose the names.
    const named = left
      .slice(0, 5)
      .map((p) => `${p.name.replace(/[^\w.+ -]/g, '?').slice(0, 32) || 'a program'} (pid ${p.pid})`);
    const more = left.length > 5 ? ` and ${left.length - 5} more` : '';
    return `something of the job still runs: ${named.join(', ')}${more}. NERV does not end it: end it yourself, or wait until it has ended`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Where NERV notes, in its own folder of the worktree, that the job's Git folder stays closed. */
const NOTE = 'nerv-job-runs.json';
const noteOf = (worktree: string) => join(jobGitDirs(worktree).admin, NOTE);

/**
 * Before agy starts: keeps the job's Git folder closed to a later job until a look finds nothing of this one, also when
 * NERV is killed meanwhile. A process with this mark can write at the folder's path.
 */
export function closeLentFolder(worktree: string, { closed, open }: JobMark): void {
  const note = noteOf(worktree);
  writeFileSync(`${note}.tmp`, JSON.stringify({ closed, open }));
  renameSync(`${note}.tmp`, note);
}

/** After the job: why nothing may be taken from it. The note goes with a look that finds nothing. */
export async function leftOfJob(worktree: string, mark: JobMark, find?: typeof findJobProcesses) {
  const why = await stillRunning(mark, find);
  if (!why)
    try {
      rmSync(noteOf(worktree), { force: true });
    } catch {
      // It stays: the next job looks once more.
    }
  return why;
}

/** Looks for what the job of an open note left, with its mark placed again; the note goes when that is nothing. */
async function lookFor(note: string, find?: typeof findJobProcesses): Promise<string | undefined> {
  const { closed, open } = JSON.parse(readFileSync(note, 'utf8')) as JobMark;
  if (![closed, open].every((path) => /^\/[\w/]+\/nerv-job-\d+-\w{6}\/[0-9a-f]{16}$/.test(path)))
    throw new Error(`${note} names no mark of NERV's`);
  const mark = placeMark(closed, open);
  try {
    const why = await stillRunning(mark, find);
    if (!why) rmSync(note, { force: true });
    return why;
  } finally {
    mark.remove();
  }
}

/** Throws while a run before this one keeps the folder closed; opens it once nothing of that run is left. */
export async function openLentFolder(worktree: string, find = findJobProcesses): Promise<void> {
  const note = noteOf(worktree);
  const why = existsSync(note) ? await lookFor(note, find) : undefined;
  if (why) throw new Error(why);
}

/**
 * At NERV's start: looks again for what the jobs left that a NERV did not end, and tells the owner what still runs. The
 * job of another NERV that runs is that one's own.
 */
export async function lookAgain(
  repositories: readonly string[],
  tell: (line: string) => void,
  find = findJobProcesses,
): Promise<void> {
  clearMarks();
  for (const repository of repositories) {
    const jobs = join(repository, '.git', 'worktrees');
    for (const job of existsSync(jobs) ? readdirSync(jobs) : []) {
      const note = join(jobs, job, NOTE);
      try {
        if (!existsSync(note)) continue;
        const { closed } = JSON.parse(readFileSync(note, 'utf8')) as JobMark;
        const maker = basename(dirname(closed));
        if (MARK.test(maker) && ofLiveNerv(maker)) continue;
        const why = await lookFor(note, find);
        if (why)
          tell(
            `Antigravity's ${job} in ${basename(repository)} was cut off: ${why}. No Antigravity or opencode job starts in its worktree until then.`,
          );
      } catch (e) {
        tell(
          `NERV could not look for what Antigravity's ${job} in ${basename(repository)} left: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
}
