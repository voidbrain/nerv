import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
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
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { jobGitDirs } from './coding-job.ts';
import { killChild } from './kill-child.ts';
import { processStarted, START_ENV } from './process-tree.ts';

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

/** A process by its number and its start: a number alone can be another program's by now. */
interface Run {
  pid: number;
  started: string;
}

/** Those of agy's own processes that still run, which no mark shows: agy is outside its sandbox. */
async function stillThere(runs: readonly Run[]): Promise<LeftProcess[]> {
  // One that was just ended is listed for a moment.
  for (const until = Date.now() + LOOK.foundMs; ; await wait(100)) {
    const left: LeftProcess[] = [];
    for (const { pid, started } of runs) {
      const now = await processStarted(pid);
      if (now === undefined)
        throw new Error("NERV could not check whether the job's agy still runs: ps did not answer");
      if (now === started) left.push({ pid, name: 'agy' });
    }
    if (!left.length || Date.now() > until) return left;
  }
}

/** Why nothing may be taken from the job or lent to it: something of it still runs, or NERV could not check. */
async function stillRunning(mark: JobMark, runs: readonly Run[], find = findJobProcesses): Promise<string | undefined> {
  try {
    // agy first: while it runs, it can start a command after the look for those.
    const agy = await stillThere(runs);
    const marked = await find(mark).catch((e: unknown) => {
      if (agy.length) return [];
      throw e;
    });
    const left = [...marked, ...agy];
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

/**
 * Where NERV notes, in its own folder of the worktree, that the worktree stays closed: the job's mark and the NERV that
 * runs it on the first line, then a line for each agy it started.
 */
const NOTE = 'nerv-job-runs.json';
const noteOf = (worktree: string) => join(jobGitDirs(worktree).admin, NOTE);

interface Note {
  mark: JobMark;
  nerv: Run;
  runs: Run[];
  text: string;
}

/** A whole line, as `NOTE_THEN_RUN` writes it: one that was cut off must not count as a run that is over. */
const RUN_LINE = /^(\d+) (\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) *$/;

/** The note as it is now; undefined: there is none. One that cannot be read is an error and never "nothing runs". */
function readNote(file: string): Note | undefined {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, 'utf8');
  const unknown = () => new Error(`NERV cannot read its note ${file}, so the worktree stays closed`);
  if (!text.endsWith('\n')) throw unknown();
  const [first, ...lines] = text.trimEnd().split('\n');
  let head: JobMark & { nerv: Run };
  try {
    head = JSON.parse(first!) as typeof head;
  } catch {
    throw unknown();
  }
  const { closed, open, nerv } = head;
  const marks = [closed, open].every((path) => /^\/[\w/]+\/nerv-job-\d+-\w{6}\/[0-9a-f]{16}$/.test(path));
  if (!marks || !Number.isInteger(nerv?.pid) || typeof nerv.started !== 'string') throw unknown();
  const runs = lines.map((line) => {
    const [, pid, started] = RUN_LINE.exec(line) ?? [];
    if (!pid) throw unknown();
    return { pid: Number(pid), started: started! };
  });
  return { mark: { closed, open }, nerv, runs, text };
}

let own: Promise<string | null | undefined> | undefined;

/**
 * Before agy first starts: keeps the worktree closed to a later job until a look finds nothing of this one, also when
 * NERV is killed meanwhile. A process with this mark can write at the path of the job's Git folder. Gives the note's
 * file, for `notedStart`.
 */
export async function closeLentFolder(worktree: string, { closed, open }: JobMark): Promise<string> {
  const started = await (own ??= processStarted(process.pid));
  if (!started) {
    own = undefined;
    throw new Error('this machine does not say when NERV started');
  }
  const note = noteOf(worktree);
  const text = `${JSON.stringify({ closed, open, nerv: { pid: process.pid, started } })}\n`;
  writeFileSync(`${note}.tmp`, text, { mode: 0o600 });
  renameSync(`${note}.tmp`, note);
  return note;
}

/**
 * The run writes its own number and start in the note, then becomes agy, which keeps both: a NERV killed at any moment
 * leaves no agy that is not noted. Without the note agy does not start. The words are fixed; the rest are arguments.
 */
const NOTE_THEN_RUN = `started=$(${Object.entries(START_ENV)
  .map(([name, value]) => `${name}=${value}`)
  .join(' ')} /bin/ps -o lstart= -p $$)
[ -n "$started" ] && [ -f "$1" ] && printf '%s %s\\n' "$$" "$started" >> "$1" || { echo 'NERV could not note this run' >&2; exit 1; }
shift
exec "$@"`;

/** The command that starts `file` as noted; as it is without a note. */
export const notedStart = (note: string | undefined, file: string, args: readonly string[]): [string, string[]] =>
  note === undefined ? [file, [...args]] : ['/bin/sh', ['-c', NOTE_THEN_RUN, 'sh', note, file, ...args]];

/** open(2)'s O_EXLOCK on macOS: the system frees the lock when its holder closes the file or is gone. */
const EXCLUSIVE = 0x20;

/**
 * One look per note at a time, in this NERV and any other: each places and removes the same mark, and would find the
 * other one's control. Only macOS has something to look with, and so something to hold back.
 */
async function inTurn<T>(note: string, look: () => Promise<T>): Promise<T> {
  if (process.platform !== 'darwin') return look();
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | EXCLUSIVE;
  let lock: number | undefined;
  for (const until = Date.now() + 2 * LOOK.forMs; lock === undefined;)
    try {
      lock = openSync(`${note}.lock`, flags, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e;
      if (Date.now() > until) throw new Error('NERV still looks for what an earlier job there left: try again later');
      await wait(100);
    }
  try {
    return await look();
  } finally {
    closeSync(lock);
  }
}

/** Looks for what the job of this note left, and again when a run was noted meanwhile. The note goes when that is nothing. */
async function lookFor(file: string, note: Note, find?: typeof findJobProcesses): Promise<string | undefined> {
  for (let looked = note; ;) {
    const why = await stillRunning(looked.mark, looked.runs, find);
    if (why) return why;
    const now = readNote(file);
    if (now?.text === looked.text) rmSync(file);
    if (!now || now.text === looked.text) return undefined;
    if (now.mark.closed !== looked.mark.closed) return 'another Antigravity job began there while NERV looked';
    looked = now;
  }
}

/** The same for a job that is over or was cut off, with its mark placed again. */
async function lookOnceMore(file: string, note: Note, find?: typeof findJobProcesses): Promise<string | undefined> {
  const folder = dirname(note.mark.closed);
  // A job that still goes on needs it afterwards.
  const inUse = existsSync(folder) && ofLiveNerv(basename(folder));
  const mark = placeMark(note.mark.closed, note.mark.open);
  try {
    return await lookFor(file, note, find);
  } finally {
    if (!inUse) mark.remove();
  }
}

/** After the job, with its mark still there: why nothing may be taken from it. */
export async function leftOfJob(file: string, find?: typeof findJobProcesses): Promise<string | undefined> {
  try {
    return await inTurn(file, async () => {
      const note = readNote(file);
      return note
        ? await lookFor(file, note, find)
        : "NERV's note of the job is gone, so it could not check what still runs";
    });
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Throws while a run before this one keeps the worktree closed; opens it once nothing of that run is left. */
export async function openLentFolder(worktree: string, find = findJobProcesses): Promise<void> {
  let file: string;
  try {
    file = noteOf(worktree);
  } catch {
    return; // No coding job's worktree, so none that agy ran in.
  }
  if (!existsSync(file)) return;
  const why = await inTurn(file, async () => {
    const note = readNote(file);
    return note && lookOnceMore(file, note, find);
  });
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
      const file = join(jobs, job, NOTE);
      if (!existsSync(file)) continue;
      try {
        const why = await inTurn(file, async () => {
          const note = readNote(file);
          if (!note) return undefined;
          const now = await processStarted(note.nerv.pid);
          if (now === undefined) throw new Error('ps did not answer');
          if (now === note.nerv.started) return undefined;
          return lookOnceMore(file, note, find);
        });
        if (why)
          tell(
            `Antigravity's ${job} in ${basename(repository)} was cut off: ${why}. No coding job starts in its worktree until then.`,
          );
      } catch (e) {
        tell(
          `NERV could not look for what Antigravity's ${job} in ${basename(repository)} left: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
}
