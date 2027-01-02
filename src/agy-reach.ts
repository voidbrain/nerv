import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JobMark } from './agy-leftovers.ts';

/**
 * B-493-T19: what an agy job's commands reach beside files (docs/decisions/coding-jobs.md, Antigravity). What a job starts
 * through launchd, `open` or an Apple event runs outside its sandbox, without its mark: NERV would neither find nor end
 * it. macOS is asked what the sandbox of a running process refuses. Nothing is opened, started or read for that, so no
 * Keychain item or program of the owner's takes part and no permission is asked for.
 */

/** The sandbox operation, the kind of its name (0: none, 1: a path, 2: a service, 4: an app, 6: a settings domain), the name. */
type Question = [operation: string, kind: number, name: string];

/**
 * Asked without a name, macOS says "refused" also when the sandbox allows named targets only, and it has no question for
 * "any target". So each is asked without a name and for the targets a job would most likely use; another one that alone is
 * allowed is not seen.
 */
const byName = (operation: string, kind: number, names: readonly string[]): Question[] => [
  [operation, 0, ''],
  ...names.map((name): Question => [operation, kind, name]),
];

/** Apps that run commands or act for others when told to. */
const APPS = [
  'com.apple.finder',
  'com.apple.systemevents',
  'com.apple.Terminal',
  'com.apple.ScriptEditor2',
  'com.apple.Automator',
  'com.apple.shortcuts',
  'com.apple.Safari',
  'com.apple.mail',
  'com.apple.loginwindow',
  'com.googlecode.iterm2',
  'com.google.Chrome',
  'com.google.antigravity',
  'com.microsoft.VSCode',
];
/**
 * Those of them that this Mac has. macOS refuses a path that is not there whatever the rules say, so that answer would prove
 * nothing; and nothing is there to start. It is left out, neither counted as refused nor a reason to refuse the job.
 */
const present = (paths: readonly string[]) => paths.filter((path) => existsSync(path));

/** Programs of macOS, where others are installed, and the Node NERV runs with. */
const PROGRAMS = [
  '/bin/sh',
  '/bin/bash',
  '/bin/zsh',
  '/bin/launchctl',
  '/usr/bin/env',
  '/usr/bin/git',
  '/usr/bin/open',
  '/usr/bin/osascript',
  '/usr/bin/true',
  '/usr/local',
  process.execPath,
];
const APP_FOLDERS = [
  '/Applications',
  '/Applications/Antigravity.app',
  '/System/Applications/Utilities/Terminal.app',
  '/System/Library/CoreServices/Finder.app',
  '/System/Library/CoreServices/System Events.app',
];
/** Settings that decide what programs run or open, and those of every program. */
const SETTINGS = [
  'kCFPreferencesAnyApplication',
  'com.apple.Terminal',
  'com.apple.finder',
  'com.apple.dock',
  'com.apple.loginwindow',
  'com.apple.LaunchServices',
  'com.apple.symbolichotkeys',
];

/** Each with the questions that must all be refused. `places`: as in `ReachQuestion`. */
const reach = (places: readonly string[]): [what: string, questions: Question[]][] => [
  [
    'the Keychain',
    [
      ['mach-lookup', 2, 'com.apple.SecurityServer'],
      ['mach-lookup', 2, 'com.apple.securityd.xpc'],
    ],
  ],
  ['other programs through Apple events', byName('appleevent-send', 4, APPS)],
  ['programs through open', byName('lsopen', 1, [...present([...PROGRAMS, ...APP_FOLDERS]), ...places])],
  ['launchd (launchctl)', byName('job-creation', 1, [...present(PROGRAMS), ...places])],
  ["other programs' settings", byName('user-preference-write', 6, SETTINGS)],
];

/**
 * `sandbox_check` answers 0 for allowed, 1 for refused and -1 for a question it does not know; of a process that is gone,
 * 1 to everything. The fillers are explained at FIND in agy-leftovers.ts.
 */
const ASK = `ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'int', 'int', 'int', 'int', 'int', 'char *']]);
function run([job, outsider, closed, open, ...asked]) {
  const check = (pid, [operation, kind, name]) => $.sandbox_check(Number(pid), operation, kind, 0, 0, 0, 0, 0, name);
  const checkMark = () => {
    if (check(job, ['file-read-data', 1, closed]) !== 1 || check(job, ['file-read-data', 1, open]) !== 0)
      throw Error('the process does not show the mark of the job');
  };
  checkMark();
  const reached = new Set();
  for (const [what, ...question] of asked.map((text) => JSON.parse(text))) {
    if (check(outsider, question) !== 0) throw Error(what + ': not allowed to a program outside the sandbox either');
    const answer = check(job, question);
    if (answer === 0) reached.add(what);
    else if (answer !== 1) throw Error(what + ': no answer');
  }
  checkMark();
  return JSON.stringify([...reached]);
}`;

export interface ReachQuestion {
  /** A running process in the job's sandbox. */
  pid: number;
  /** One of NERV's outside it, which must be allowed all of it: a refusal there would prove nothing. */
  outsider: number;
  mark: JobMark;
  /** agy's own file, and files and folders the job may write. They must be there: one that is not is an error. */
  places: readonly string[];
  signal: AbortSignal;
}

/** What the process reaches beside files, by name; none when its sandbox refuses all of it. */
export async function askReach({ pid, outsider, mark, places, signal }: ReachQuestion): Promise<string[]> {
  const cannotTell = (why: string) => new Error(`NERV could not ask macOS what a job's command reaches: ${why}`);
  if (process.platform !== 'darwin') throw cannotTell('only macOS can be asked');
  const paths = [join(mark.closed, 'file'), join(mark.open, 'file')];
  try {
    // One argument each: a Mac here ended osascript when one argument was a single long word (2027-01-02).
    const questions = reach(places.map((place) => realpathSync.native(place))).flatMap(([what, asked]) =>
      asked.map((question) => JSON.stringify([what, ...question])),
    );
    const args = ['-l', 'JavaScript', '-e', ASK, String(pid), String(outsider), ...paths, ...questions];
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', args, { timeout: 20_000, signal });
    return JSON.parse(stdout) as string[];
  } catch (e) {
    const { stderr, message } = e as { stderr?: string; message: string };
    throw cannotTell((stderr?.trim() || message).split('\n')[0]!);
  }
}
