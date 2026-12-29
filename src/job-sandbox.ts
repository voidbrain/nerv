import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { jobGitEnv, jobSandbox } from './job-commands.ts';
import { endAgent } from './process-tree.ts';
import { gitCommandEnv } from './tool-path.ts';

const SEATBELT = '/usr/bin/sandbox-exec';

/**
 * F-258-T07: the sandbox of a job's commands (`jobSandbox`, which Claude Code applies) as a Seatbelt profile, for what
 * NERV runs in the job's worktree itself: the scripts there are the job's to write, so they get no more than the job
 * does. The network is loopback only; writes go to the worktree, the job's own Git files and `temp`; the home folder is
 * closed but for the worktree and the toolchain.
 */
function jobProfile(worktree: string, temp: string, env: NodeJS.ProcessEnv): string {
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
    '(deny network*)',
    '(allow network* (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    '(deny file-write*)',
    ...rule('allow file-write*', 'subpath', [...allowWrite, temp]),
    '(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))',
    ...rule('deny file-write*', 'subpath', denyWrite),
    ...rule('deny file-read*', 'subpath', denyRead),
    ...rule('allow file-read*', 'subpath', allowRead),
    ...rule('allow file-read-metadata', 'literal', [...above]),
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
  ].join('\n');
}

/** NERV runs a job's scripts itself on macOS only: elsewhere a job does it all by hand, as before. */
export const canRunForJobs = (): boolean => process.platform === 'darwin';

/** The most that is kept of what a script prints: its end. */
const MAX_OUTPUT = 256 * 1024;
/** How long a check waits for the one that runs. */
const TURN_SECONDS = 5 * 60;

export interface JobRun {
  code: number | null;
  /** All it printed, in the order it came. */
  output: string;
  /** Its standard output alone: git's answer, without its warnings. */
  answer: string;
  /** Why it says nothing about the job: stopped or out of time, or another check held the Mac too long. */
  cut?: 'over' | 'busy';
}

/**
 * Runs one command in a job's worktree, in the job's sandbox. `turn`: a heavy one, at a low priority and one at a time
 * on this Mac: a lock of the system's own (`lockf`), since a `claude` job's checks run in a process of their own, and it
 * is free again however that process ends.
 */
export async function runForJob(
  worktree: string,
  command: readonly string[],
  { signal, limitMs, turn = false, input, nervHome }: RunOptions,
): Promise<JobRun> {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-run-')));
  try {
    const { HOME, USER, NERV_HOME, NODO_HOME } = process.env;
    const home = nervHome ?? NERV_HOME ?? NODO_HOME;
    const own = { ...process.env, ...(home ? { NERV_HOME: home } : {}) };
    const line = [SEATBELT, '-p', jobProfile(worktree, temp, own), ...command];
    if (turn) {
      const lock = join(tmpdir(), 'nerv-job-check.lock');
      line.unshift('/usr/bin/lockf', '-k', '-t', String(TURN_SECONDS), lock, '/usr/bin/nice', '-n', '10');
    }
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
        stdio: 'pipe',
      });
      let output = '';
      const hear = (text: string) => (output = (output + text).slice(-MAX_OUTPUT));
      let answer = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        answer = (answer + text).slice(-MAX_OUTPUT);
        hear(text);
      });
      child.stderr.setEncoding('utf8').on('data', hear);
      child.stdin.on('error', () => undefined).end(input);
      let endedAt: number | undefined;
      let ending: Promise<unknown> | undefined;
      // Also after its own end: a script may leave a server running, which would hold the output open.
      const end = () =>
        (ending ??= endAgent(child, 2000, undefined, () => endedAt).finally(() =>
          setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), 1000).unref(),
        ));
      child.once('exit', () => {
        endedAt = Date.now();
        if (turn) void end();
      });
      over.addEventListener('abort', end, { once: true });
      child.once('error', failed);
      child.once('close', (code) => {
        over.removeEventListener('abort', end);
        const busy = turn && code === 75 && /^lockf: .*already locked/m.test(output);
        const cut = over.aborted ? 'over' : busy ? 'busy' : undefined;
        void Promise.resolve(ending).then(() => done({ code, output, answer, ...(cut ? { cut } : {}) }));
      });
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

interface RunOptions {
  signal: AbortSignal;
  limitMs: number;
  turn?: boolean;
  input?: string;
  nervHome?: string | undefined;
}
