import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, sep } from 'node:path';
import { promisify } from 'node:util';
import { killChild } from './kill-child.ts';

/**
 * B-493-T10: ends what an agy job left running before NERV reads its lent Git folder (docs/decisions/coding-jobs.md,
 * Antigravity). Such a process can leave its group, session, folder and variables behind, but not agy's sandbox, so NERV
 * asks macOS which processes a sandbox lets write that folder and not the one it is in: only that job's.
 */

/** A folder's name by its number, which still finds it when the job moves it or puts a link in its place. */
export function folderId(path: string): string {
  const { dev, ino } = statSync(path);
  return `/.vol/${dev}/${ino}`;
}

/**
 * Whether a folder is in a temp folder. agy lets every job write those, so a job's process there cannot be told by what
 * it may write, and another job's could reach the folder.
 */
export function inTempFolder(path: string): boolean {
  const real = realpathSync(path) + sep;
  return ['/tmp', '/private/tmp', '/private/var/tmp', '/private/var/folders', realpathSync(tmpdir())].some((temp) =>
    real.startsWith(temp + sep),
  );
}

/** How long it looks for them, how often in a row it must find none, and the pause between those looks. */
const LOOK = { forMs: 20_000, quiet: 6, pauseUs: 20_000 };

/**
 * Lists the processes, asks about them and ends the job's in one script, so that a job's process that keeps moving on
 * to a new child is met in the milliseconds it lives. `sandbox_check` takes the path as a variable argument, which
 * Apple silicon passes on the stack: after eight others, so five are fillers. It says "refused" for a process that is
 * gone, too: a look in which one was gone before it could be asked finds nothing out, and is made again.
 */
const END = `ObjC.import('Foundation');
ObjC.bindFunction('proc_listallpids', ['int', ['void *', 'int']]);
ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'int', 'int', 'int', 'int', 'int', 'char *']]);
ObjC.bindFunction('kill', ['int', ['int', 'int']]);
ObjC.bindFunction('usleep', ['int', ['int']]);
const MAX = 100000;
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digit = new Uint8Array(128);
for (let i = 0; i < 64; i++) digit[DIGITS.charCodeAt(i)] = i;
const data = $.NSMutableData.dataWithLength(4 * MAX);
// Read as base64: one call for all, where reading each number is a call of its own.
function list() {
  const n = $.proc_listallpids(data.mutableBytes, 4 * MAX);
  if (n <= 0 || n >= MAX) throw Error('macOS gave no list of processes');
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
function run([job, outside, control]) {
  const refused = (pid, path) => $.sandbox_check(pid, 'file-write-data', 1, 0, 0, 0, 0, 0, path) !== 0;
  // In this order: one that ends between the two is refused the second too, and so is not taken for the job's.
  const mine = (pid) => refused(pid, outside) && !refused(pid, job);
  const own = Number(control);
  const ended = new Set();
  const end = Date.now() + ${LOOK.forMs};
  // Asked before and not the job's. A process never enters the job's sandbox later: only its children are born in it.
  let others = new Set();
  let quiet = 0;
  while (Date.now() < end) {
    let none = true;
    const asked = [];
    const still = new Set();
    for (const pid of list()) {
      if (pid <= 0 || pid === own) continue;
      if (!others.has(pid)) {
        if (mine(pid)) {
          $.kill(pid, 9);
          ended.add(pid);
          none = false;
          continue;
        }
        if (refused(pid, job)) asked.push(pid);
      }
      still.add(pid);
    }
    others = still;
    if (!mine(own)) throw Error('macOS did not name its control');
    if (asked.length) {
      const now = new Set(list());
      if (asked.some((pid) => !now.has(pid))) none = false;
    }
    quiet = none ? quiet + 1 : 0;
    if (quiet === ${LOOK.quiet}) return JSON.stringify({ ended: [...ended], all: true });
    if (none) $.usleep(${LOOK.pauseUs});
  }
  return JSON.stringify({ ended: [...ended], all: false });
}`;

/** The control: what a job's process looks like to macOS. */
const CONTROL = '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath (param "JOB")))';

/**
 * Ends each process whose sandbox may write `gitDir` (`id`: its `folderId` from before the job) and returns their
 * numbers. A process of NERV's own in such a sandbox must be found every time, so a macOS that answers otherwise, or a
 * folder the job deleted or moved, is an error and never "nothing is running".
 */
export async function endJobProcesses(gitDir: string, id: string): Promise<number[]> {
  const cannotTell = (why: string) => new Error(`NERV cannot tell whether the job left a process running: ${why}`);
  if (process.platform !== 'darwin') throw cannotTell('only macOS can be asked');
  if (inTempFolder(dirname(gitDir))) throw cannotTell('its Git folder is in a temp folder');
  const control = spawn('/usr/bin/sandbox-exec', ['-D', `JOB=${gitDir}`, '-p', CONTROL, '/bin/cat'], {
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
    const args = ['-l', 'JavaScript', '-e', END, id, dirname(gitDir), String(control.pid)];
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
