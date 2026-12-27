import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JobMark } from './agy-leftovers.ts';

/**
 * B-493-T19: what an agy job's commands reach beside files (docs/decisions/coding-jobs.md, Antigravity). What a job starts
 * through launchd, `open` or an Apple event runs outside its sandbox, without its mark: NERV would neither find nor end
 * it. macOS is asked what the sandbox of a running process refuses. Nothing is opened, started or read for that, so no
 * Keychain item or program of the owner's takes part and no permission is asked for.
 */

/** Each with the questions that must all be refused: the sandbox operation, the kind of its name (2: a service), the name. */
const REACH: [what: string, questions: [operation: string, kind: number, name: string][]][] = [
  [
    'the Keychain',
    [
      ['mach-lookup', 2, 'com.apple.SecurityServer'],
      ['mach-lookup', 2, 'com.apple.securityd.xpc'],
    ],
  ],
  ['other programs through Apple events', [['appleevent-send', 0, '']]],
  ['programs through open', [['lsopen', 0, '']]],
  ['launchd (launchctl)', [['job-creation', 0, '']]],
];

/**
 * `sandbox_check` answers 0 for allowed, 1 for refused and -1 for a question it does not know; of a process that is gone,
 * 1 to everything. The fillers are explained at FIND in agy-leftovers.ts.
 */
const ASK = `ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'int', 'int', 'int', 'int', 'int', 'char *']]);
function run([job, outsider, closed, open, reach]) {
  const check = (pid, [operation, kind, name]) => $.sandbox_check(Number(pid), operation, kind, 0, 0, 0, 0, 0, name);
  const checkMark = () => {
    if (check(job, ['file-read-data', 1, closed]) !== 1 || check(job, ['file-read-data', 1, open]) !== 0)
      throw Error('the process does not show the mark of the job');
  };
  checkMark();
  const reached = [];
  for (const [what, questions] of JSON.parse(reach)) {
    if (questions.some((question) => check(outsider, question) !== 0))
      throw Error(what + ': not allowed to a program outside the sandbox either');
    const answers = questions.map((question) => check(job, question));
    if (answers.includes(0)) reached.push(what);
    else if (answers.some((answer) => answer !== 1)) throw Error(what + ': no answer');
  }
  checkMark();
  return JSON.stringify(reached);
}`;

export interface ReachQuestion {
  /** A running process in the job's sandbox. */
  pid: number;
  /** One of NERV's outside it, which must be allowed all of it: a refusal there would prove nothing. */
  outsider: number;
  mark: JobMark;
  signal: AbortSignal;
}

/** What the process reaches beside files, by name; none when its sandbox refuses all of it. */
export async function askReach({ pid, outsider, mark, signal }: ReachQuestion): Promise<string[]> {
  const cannotTell = (why: string) => new Error(`NERV could not ask macOS what a job's command reaches: ${why}`);
  if (process.platform !== 'darwin') throw cannotTell('only macOS can be asked');
  const paths = [join(mark.closed, 'file'), join(mark.open, 'file')];
  const args = ['-l', 'JavaScript', '-e', ASK, String(pid), String(outsider), ...paths, JSON.stringify(REACH)];
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', args, { timeout: 20_000, signal });
    return JSON.parse(stdout) as string[];
  } catch (e) {
    const { stderr, message } = e as { stderr?: string; message: string };
    throw cannotTell((stderr?.trim() || message).split('\n')[0]!);
  }
}
