import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { killChild } from './kill-child.ts';

/**
 * B-493-T10: ends what an agy job left running before NERV reads its lent Git folder (docs/decisions/coding-jobs.md,
 * Antigravity). Such a process can leave its group, session, folder and variables behind, but not agy's sandbox. So each
 * job's sandbox carries a mark: it may not read one folder of NERV's, and may read the one beside it.
 */

/** The mark of one job. No other process's sandbox names its random path, and the job can write nothing there. */
export interface JobMark {
  /** The folder the job's rules close, with a file `file` in it. */
  closed: string;
  /** The folder beside it that they leave as it is, with a file `file` too. */
  open: string;
  /** When it was made (epoch ms): no process of the job is older. */
  since: number;
}

/** Outside the home folder, which agy's sandbox closes to reads, and the temp folders, which it lets a job write. */
const MARKS = process.platform === 'darwin' ? '/Users/Shared' : '/var/tmp';
const MARK = /^nerv-job-\w{6}$/;
/** Longer than a job can take: what is older is of a NERV that was killed. */
const LEFT_AFTER_MS = 24 * 3_600_000;

export function markJob(): JobMark & { remove: () => void } {
  for (const name of readdirSync(MARKS).filter((n) => MARK.test(n))) {
    const found = lstatSync(join(MARKS, name), { throwIfNoEntry: false });
    if (found?.isDirectory() && found.uid === process.getuid?.() && Date.now() - found.mtimeMs > LEFT_AFTER_MS)
      rmSync(join(MARKS, name), { recursive: true, force: true });
  }
  const since = Date.now();
  const dir = realpathSync(mkdtempSync(join(MARKS, 'nerv-job-')));
  const [closed, open] = [join(dir, 'closed'), join(dir, 'open')];
  for (const folder of [closed, open]) {
    mkdirSync(folder);
    writeFileSync(join(folder, 'file'), '');
  }
  return { closed, open, since, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Whether a folder is in a temp folder: agy lets every job write those, so another job could reach the folder. */
export function inTempFolder(path: string): boolean {
  const real = realpathSync(path) + sep;
  return ['/tmp', '/private/tmp', '/private/var/tmp', '/private/var/folders', realpathSync(tmpdir())].some((temp) =>
    real.startsWith(temp + sep),
  );
}

/** How long it looks for them, how often in a row it must find none, and the pause between those looks. */
const LOOK = { forMs: 20_000, quiet: 10, pauseUs: 50_000 };

/**
 * Lists the processes, asks about them and ends the job's in one script, so that a job's process that keeps moving on
 * to a new child is met in the milliseconds it lives. `sandbox_check` takes the path as a variable argument, which
 * Apple silicon passes on the stack: after eight others, so five are fillers. It says "refused" for a process that is
 * gone, too: a look in which one was gone before it could be asked finds nothing out, and is made again.
 */
const END = `ObjC.import('Foundation');
ObjC.bindFunction('proc_listallpids', ['int', ['void *', 'int']]);
ObjC.bindFunction('proc_listpids', ['int', ['unsigned int', 'unsigned int', 'void *', 'int']]);
ObjC.bindFunction('proc_pidinfo', ['int', ['int', 'int', 'unsigned long long', 'void *', 'int']]);
ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'int', 'int', 'int', 'int', 'int', 'char *']]);
ObjC.bindFunction('getpgid', ['int', ['int']]);
ObjC.bindFunction('kill', ['int', ['int', 'int']]);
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
function run([closed, open, since, control, only]) {
  // An empty list is none, never all.
  const groups = only === undefined ? null : only.split(',').filter(Boolean).map(Number);
  const list = () => {
    if (groups) return groups.flatMap((group) => numbers($.proc_listpids(2, group, data.mutableBytes, 4 * MAX) / 4));
    const n = $.proc_listallpids(data.mutableBytes, 4 * MAX);
    if (n <= 0 || n >= MAX) throw Error('macOS gave no list of processes');
    return numbers(n);
  };
  const refused = (pid, path) => $.sandbox_check(pid, 'file-read-data', 1, 0, 0, 0, 0, 0, path) !== 0;
  // The first again at the end: a number that was free when first asked about is another program's by the second.
  const marked = (pid) => refused(pid, closed) && !refused(pid, open) && refused(pid, closed);
  const own = Number(control);
  const checkOwn = () => {
    if (!marked(own)) throw Error('macOS did not name its control');
  };
  // Seconds since 1970, in proc_bsdinfo.
  const startedAt = (pid) =>
    $.proc_pidinfo(pid, 3, 0, data.mutableBytes, 136) === 136 ? numbers(34)[30] : undefined;
  // Whether it is the job's for certain, asked just before the kill; false when it is gone.
  const certain = (pid) => {
    checkOwn();
    const at = startedAt(pid);
    if (!marked(pid)) return false;
    if (at === undefined || at < Number(since)) throw Error('process ' + pid + ' has the mark of the job and is older');
    checkOwn();
    return marked(pid) && startedAt(pid) === at;
  };
  const ended = new Set();
  const end = Date.now() + ${LOOK.forMs};
  // Asked just before and not the job's. Passed over only while the job's are being ended: a process can enter the
  // sandbox and keep its number, so a look that is to find none asks about every one.
  let others = new Set();
  let quiet = 0;
  let busy = false;
  while (Date.now() < end) {
    let none = true;
    const all = !busy;
    const asked = [];
    const still = new Set();
    for (const pid of list()) {
      if (pid <= 0 || pid === own) continue;
      if (all || !others.has(pid)) {
        if (marked(pid) && certain(pid)) {
          if (groups && !groups.includes($.getpgid(pid))) throw Error('process ' + pid + ' is not of the given groups');
          $.kill(pid, 9);
          ended.add(pid);
          none = false;
          continue;
        }
        if (!others.has(pid) && refused(pid, closed)) asked.push(pid);
      }
      still.add(pid);
    }
    others = still;
    checkOwn();
    busy = !none;
    if (asked.length) {
      const now = new Set(list());
      if (asked.some((pid) => !now.has(pid))) none = false;
    }
    quiet = none && all ? quiet + 1 : 0;
    if (quiet === ${LOOK.quiet}) return JSON.stringify({ ended: [...ended], all: true });
    if (none) $.usleep(${LOOK.pauseUs});
  }
  return JSON.stringify({ ended: [...ended], all: false });
}`;

/** The control: what a job's process looks like to macOS. */
const CONTROL = '(version 1)(allow default)(deny file-read* (subpath (param "CLOSED")))';

/**
 * Ends each process whose sandbox carries the job's mark and returns their numbers. A process of NERV's own with that
 * mark must be found every time, just before and after each kill too, so a macOS that answers otherwise is an error and
 * never "nothing is running". That agy's sandbox carries the mark is seen by the self-check before the job.
 * `groups`, for tests: the only process groups it looks at and may end.
 */
export async function endJobProcesses(mark: JobMark, groups?: readonly number[]): Promise<number[]> {
  const cannotTell = (why: string) => new Error(`NERV cannot tell whether the job left a process running: ${why}`);
  if (process.platform !== 'darwin') throw cannotTell('only macOS can be asked');
  const control = spawn('/usr/bin/sandbox-exec', ['-D', `CLOSED=${mark.closed}`, '-p', CONTROL, '/bin/cat'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  // B-586-T03: first of all: one that cannot start has no pid, may have no streams, and says so a moment later.
  control.on('error', () => undefined);
  let found: { ended: number[]; all: boolean };
  try {
    if (control.pid === undefined) throw new Error('its control did not start');
    control.stdin.on('error', () => undefined); // it ended: said below
    control.stdin.write('\n');
    await Promise.race([
      once(control.stdout, 'data'),
      once(control, 'close').then(() => Promise.reject(new Error('its control did not start'))),
    ]);
    const since = String(Math.floor(mark.since / 1000));
    const paths = [join(mark.closed, 'file'), join(mark.open, 'file')];
    const args = [
      '-l',
      'JavaScript',
      '-e',
      END,
      ...paths,
      since,
      String(control.pid),
      ...(groups ? [groups.join()] : []),
    ];
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', args, { timeout: LOOK.forMs + 20_000 });
    found = JSON.parse(stdout) as typeof found;
  } catch (e) {
    const { stderr, message } = e as { stderr?: string; message: string };
    throw cannotTell((stderr?.trim() || message).split('\n')[0]!);
  } finally {
    killChild(control, 'SIGKILL');
  }
  if (!found.all)
    throw new Error(
      `NERV could not see the job's last process end in ${LOOK.forMs / 1000} s (it ended ${found.ended.length})`,
    );
  return found.ended;
}
