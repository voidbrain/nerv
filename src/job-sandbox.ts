import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { jobGitEnv, jobSandbox } from './job-commands.ts';
import { endAgent } from './process-tree.ts';
import { gitCommandEnv } from './tool-path.ts';

const SEATBELT = '/usr/bin/sandbox-exec';

/**
 * F-258-T07: the sandbox of a job's commands (`jobSandbox`, which Claude Code applies) as a Seatbelt profile, for what
 * NERV runs in the job's worktree itself: the scripts there are the job's to write, so they get no more than the job
 * does. The network is this machine only; writes go to the worktree, the job's own Git files and `temp`; the home folder
 * is closed but for the worktree and the toolchain; of the Mac's services only the one that names users answers.
 */
function jobProfile(worktree: string, temp: string, env: NodeJS.ProcessEnv, lock: string | undefined): string {
  const { allowWrite, denyWrite, denyRead, allowRead } = jobSandbox(worktree, env).filesystem;
  const quoted = (p: string) => `"${p.replace(/[\\"]/g, '\\$&')}"`;
  const rule = (verb: string, kind: string, paths: readonly string[]) =>
    paths.length ? [`(${verb} ${paths.map((p) => `(${kind} ${quoted(p)})`).join(' ')})`] : [];
  // Node's realpath looks at every folder above a file: only that it is there, never what is in it.
  const above = new Set<string>();
  for (const p of allowRead) for (let d = dirname(p); d !== dirname(d); d = dirname(d)) above.add(d);
  return [
    '(version 1)',
    '(allow default)',
    // Never `network*` by the local address: a socket that has none yet passes it, wherever it goes.
    '(deny network*)',
    '(allow network-bind (local ip "localhost:*"))',
    '(allow network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    '(deny file-write*)',
    ...rule('allow file-write*', 'subpath', [...allowWrite, temp]),
    '(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))',
    ...rule('deny file-write*', 'subpath', denyWrite),
    ...rule('deny file-read*', 'subpath', denyRead),
    ...rule('allow file-read*', 'subpath', allowRead),
    ...rule('allow file-read-metadata', 'literal', [...above]),
    // Who could open it could hold it.
    ...rule('deny file-read* file-write*', 'literal', lock ? [lock] : []),
    '(deny mach-lookup)',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    '(deny mach-register)',
    '(deny user-preference-write)',
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny job-creation)',
    '(deny signal (with no-log))',
    '(allow signal (target same-sandbox))',
  ].join('\n');
}

/**
 * The first program in a run's sandbox: it starts the command and, when that ends or NERV says so or is gone, ends every
 * other process of the sandbox. What a script started can leave its parent, group, folder and environment behind, never
 * its sandbox, and only from inside it can a process be asked whether it is there: a signal to any other is refused. It
 * tries every number, in order, until a whole pass finds none, and says so on a channel that no script has.
 */
const KEEPER = `
const { spawn } = require('node:child_process'), { writeSync } = require('node:fs'), { Socket } = require('node:net');
const [nerv, ...command] = process.argv.slice(1);
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});
const say = (word) => { try { writeSync(4, word + '\\n'); } catch {} };
const reaches = (pid) => { try { return process.kill(pid, 0); } catch { return false; } };
if (reaches(Number(nerv))) { say('no sandbox'); process.exit(1); }
say('up');
const pass = () => {
  let found = 0;
  for (let pid = 2; pid < 100000; pid++)
    if (pid !== process.pid && reaches(pid)) { found++; try { process.kill(pid, 'SIGKILL'); } catch {} }
  return found;
};
let ending = false;
const end = async (code) => {
  if (ending) return;
  ending = true;
  for (let none = 0; none < 2; ) {
    none = pass() ? 0 : none + 1;
    await new Promise((done) => setTimeout(done, 10));
  }
  say('over ' + code);
  process.exit();
};
const child = spawn(command[0], command.slice(1), { stdio: 'inherit' });
child.on('error', () => end(127));
child.on('exit', (code) => end(code ?? 1));
// A socket: a file's read would hold the exit until it is answered.
const orders = new Socket({ fd: 3, readable: true, writable: false });
orders.on('data', () => end(1)).on('close', () => end(1)).on('error', () => end(1));
`;

/** NERV runs a job's scripts itself on macOS only: elsewhere a job does it all by hand, as before. */
export const canRunForJobs = (): boolean => process.platform === 'darwin';

/** The most that is kept of what a script prints: its end. */
const MAX_OUTPUT = 256 * 1024;
/** How long a check waits for the one that runs. */
const TURN_SECONDS = 5 * 60;
/** How long the end of a run may take on a busy Mac. */
const KEEPER_MS = 15_000;

export interface JobRun {
  code: number | null;
  /** All it printed, in the order it came. */
  output: string;
  /** Its standard output alone: git's answer, without its warnings. */
  answer: string;
  /**
   * Why it says nothing about the job: stopped or out of time, or another check held the Mac too long. `left`: something
   * of it may still run, so nothing the job can write is safe to take.
   */
  cut?: 'over' | 'busy' | 'left';
}

/**
 * Runs one command in a job's worktree, in the job's sandbox; when it answers, nothing of the run is left, or it says so.
 * `lock`: a heavy command, at a low priority and one at a time on this Mac: a lock of the system's own (`lockf`), since a
 * `claude` job's checks run in a process of their own, and it is free again however that process ends.
 */
export async function runForJob(
  worktree: string,
  command: readonly string[],
  { signal, limitMs, lock, input, nervHome }: RunOptions,
): Promise<JobRun> {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-run-')));
  try {
    const { HOME, USER, NERV_HOME, NODO_HOME } = process.env;
    const home = nervHome ?? NERV_HOME ?? NODO_HOME;
    const own = { ...process.env, ...(home ? { NERV_HOME: home } : {}) };
    // As the sandbox names it: with every link resolved.
    const turn = lock && join(realpathSync(dirname(lock)), basename(lock));
    const line = [SEATBELT, '-p', jobProfile(worktree, temp, own, turn)];
    line.push(process.execPath, '-e', KEEPER, String(process.pid), ...command);
    if (turn) line.unshift('/usr/bin/lockf', '-k', '-t', String(TURN_SECONDS), turn, '/usr/bin/nice', '-n', '10');
    const over = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, limitMs))]);
    if (over.aborted) return { code: null, output: '', answer: '', cut: 'over' };
    return await new Promise<JobRun>((done, failed) => {
      const child = spawn(line[0]!, line.slice(1), {
        cwd: worktree,
        env: {
          ...{ PATH: gitCommandEnv().PATH, HOME, USER, LANG: 'en_US.UTF-8', SHELL: '/bin/sh', TMPDIR: temp },
          ...jobGitEnv(worktree),
          // The owner's npm settings can hold a token, and the sandbox closes them.
          ...{ npm_config_userconfig: '/dev/null', npm_config_logs_max: '0', npm_config_update_notifier: 'false' },
          ...{ npm_config_audit: 'false', npm_config_fund: 'false' },
        },
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'],
      });
      const [stdin, stdout, stderr, orders, told] = child.stdio as [Writable, Readable, Readable, Writable, Readable];
      let output = '';
      const hear = (text: string) => (output = (output + text).slice(-MAX_OUTPUT));
      let answer = '';
      stdout.setEncoding('utf8').on('data', (text: string) => {
        answer = (answer + text).slice(-MAX_OUTPUT);
        hear(text);
      });
      stderr.setEncoding('utf8').on('data', hear);
      stdin.on('error', () => undefined).end(input);
      orders.on('error', () => undefined);
      let words = '';
      told.setEncoding('utf8').on('data', (text: string) => (words += text));
      let late: NodeJS.Timeout | undefined;
      const stop = () => {
        orders.end('end\n');
        // Still waiting for its turn, or not yet in its sandbox: the keeper says `up` before it starts anything.
        if (!words && child.pid !== undefined && child.exitCode === null && child.signalCode === null)
          process.kill(-child.pid, 'SIGTERM');
        late ??= setTimeout(giveUp, KEEPER_MS);
      };
      // The keeper does not answer: what can still be found by its parent is ended, and the run is not taken for over.
      const giveUp = () =>
        void endAgent(child, 0).finally(() => {
          for (const stream of [stdout, stderr, told]) stream.destroy();
        });
      over.addEventListener('abort', stop, { once: true });
      told.once('close', () => {
        // Its last word is said, or it is gone: then something may hold the output open.
        if (!/^over /m.test(words)) late ??= setTimeout(giveUp, 500);
      });
      child.once('error', failed);
      child.once('close', (exit) => {
        clearTimeout(late);
        over.removeEventListener('abort', stop);
        const ended = /^over (\d+)$/m.exec(words);
        const started = /^up$/m.test(words);
        // Without a first word nothing of the job's ran.
        if (!started && !over.aborted && !(turn && exit === 75))
          return failed(new Error('the sandbox of the run did not start'));
        const cut = started && !ended ? 'left' : over.aborted ? 'over' : started ? undefined : 'busy';
        done({ code: ended ? Number(ended[1]) : null, output, answer, ...(cut ? { cut } : {}) });
      });
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

interface RunOptions {
  signal: AbortSignal;
  limitMs: number;
  lock?: string | undefined;
  input?: string;
  nervHome?: string | undefined;
}
