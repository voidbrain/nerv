import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactOutput } from './coding-job-output.ts';
import {
  adoptJobCommits,
  CodingAgentError,
  detachJobHeadAsync,
  type CodingJobAgentOutput,
  type CodingJobAgentRunner,
} from './coding-job.ts';
import { needsInstall } from './job-commands.ts';
import { byNerv, END_SCRIPTS, handsOf, keepHands, type JobHands } from './job-hands.ts';
import { canRunForJobs, runForJob, type JobRun } from './job-sandbox.ts';
import { keepJobTools } from './job-tools.ts';
import { committedFile } from './step-procedures.ts';

/** F-258-T07: the part of a job that is the same every time, done by NERV: before its agent starts and when it ends. */

const INSTALL_MS = 3 * 60_000;
/** All of one end's checks, the wait for their turn included. */
export const END_MS = 12 * 60_000;
/** What an agent needs at least of its time to act on what comes back; the checks end before it. */
const RESERVE_MS = 2 * 60_000;
/** How often one run's agent is sent back to its work. */
const MAX_RETURNS = 2;

/** Whether a step says that it changes only texts: it needs no packages. */
export function onlyTexts(task: unknown): boolean {
  const resources = (task as { resources?: unknown } | undefined)?.resources;
  return (
    Array.isArray(resources) &&
    resources.length > 0 &&
    resources.every((r) => typeof r === 'string' && /^docs\/|\.(md|txt)$/.test(r))
  );
}

/** Whether the lockfile was written after the install, as NERV does for an approved package (F-228). */
function outOfDate(worktree: string): boolean {
  const written = (file: string) => statSync(join(worktree, file), { throwIfNoEntry: false })?.mtimeMs;
  const [lock, installed] = [written('package-lock.json'), written('node_modules/.package-lock.json')];
  return lock !== undefined && installed !== undefined && lock > installed;
}

interface Starting {
  repoPath: string;
  worktree: string;
  start: string | undefined;
  task: unknown;
  signal: AbortSignal;
  tell?: ((text: string) => void) | undefined;
}

/** Installs what the job needs; false when it has no packages after that. */
async function install({ worktree, task, signal, tell }: Starting): Promise<boolean> {
  const missing = needsInstall(worktree);
  if (!missing && !outOfDate(worktree)) return true;
  if (missing && onlyTexts(task)) return false;
  const modules = join(worktree, 'node_modules');
  // An install through a link would empty the folder it names.
  if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  const run = await runForJob(worktree, ['npm', 'ci', '--offline', '--ignore-scripts'], {
    signal,
    limitMs: INSTALL_MS,
  });
  if (run.code === 0 && !run.cut) {
    tell?.('NERV installed the packages.\n');
    return true;
  }
  // Half an install would read as a whole one.
  await rm(modules, { recursive: true, force: true });
  tell?.(`NERV could not install the packages; the agent does it: ${redactOutput(run.output).slice(-600)}\n`);
  return false;
}

/** What NERV does for this job; undefined: nothing, and the job does it by hand. */
async function handsFor(job: Starting): Promise<JobHands | undefined> {
  if (!canRunForJobs() || !job.start) return undefined;
  // As committed at the job's start: which scripts run is not the job's to say.
  const text = await committedFile(job.repoPath, job.start, 'package.json');
  if (!text || !(await install(job))) return undefined;
  const scripts = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {};
  const nervHome = process.env.NERV_HOME ?? process.env.NODO_HOME;
  return {
    start: job.start,
    scripts: END_SCRIPTS.filter((name) => typeof scripts[name] === 'string'),
    notes: mkdtempSync(join(tmpdir(), 'nerv-job-notes-')),
    ...(nervHome ? { nervHome } : {}),
  };
}

/**
 * Makes a job's worktree ready for its agent and keeps what its command line is built from. The answer ends that, and
 * says on a line of its own what NERV's checks still found.
 */
export async function readyJob(job: Starting): Promise<() => string> {
  const hands = await handsFor(job).catch((e: unknown) => {
    job.tell?.(`NERV could not prepare the job: ${e instanceof Error ? e.message : String(e)}\n`);
    return undefined;
  });
  if (job.signal.aborted) {
    if (hands) rmSync(hands.notes, { recursive: true, force: true });
    throw new Error('Stopped before the agent started.');
  }
  const over = [keepJobTools(job.worktree, job.task), ...(hands ? [keepHands(job.worktree, hands)] : [])];
  return () => {
    for (const forget of over) forget();
    const left = hands && note(hands, 'left');
    if (hands) rmSync(hands.notes, { recursive: true, force: true });
    return left ? `\n${left}` : '';
  };
}

const note = ({ notes }: JobHands, name: string): string => {
  try {
    return readFileSync(join(notes, name), 'utf8');
  } catch {
    return '';
  }
};

const MAX_PART = 4000;

/**
 * The part of a script's output that failed: npm names each script as it starts it, and a bundle stops at the first
 * that fails, so it is what follows the last name.
 */
export function failingPart(output: string, script: string): { script: string; text: string } {
  const last = [...output.matchAll(/^> \S+@\S+ (\S+)\n> .*\n/gm)].at(-1);
  const whole = redactOutput(last ? output.slice(last.index + last[0].length) : output)
    .replace(/^npm error.*\n?/gm, '')
    .trim();
  const half = MAX_PART / 2;
  const text = whole.length > MAX_PART ? `${whole.slice(0, half)}\n[…]\n${whole.slice(-half)}` : whole;
  return { script: last?.[1] ?? script, text };
}

/** The same failure, whatever time it took. */
const untimed = (text: string) => text.replace(/\d+(\.\d+)?\s?m?s\b/g, '');

/**
 * What the agent that is about to end must still do, or undefined when it may end: `format`, whose changes to the job's
 * own files NERV commits, then `check:fast`. A check that cannot run never holds a job up: the job's result says it, and
 * CI runs it. Nothing runs for a job that changed nothing or that stops to ask for a package.
 */
export async function jobEnd(
  ended: { last_assistant_message?: string | undefined },
  worktree: string,
  hands: JobHands | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!hands?.scripts.length || /NERV-PACKAGE-REQUEST/.test(ended.last_assistant_message ?? '')) return undefined;
  const leave = (text: string) => writeFileSync(join(hands.notes, 'left'), text);
  try {
    const failed = await endChecks(worktree, hands, signal);
    if (!failed) {
      leave('');
      return undefined;
    }
    if ('cut' in failed) {
      const why = failed.cut === 'busy' ? 'another check held this Mac' : 'the time was over';
      leave(`NERV did not finish npm run ${failed.script}: ${why}. CI runs it.`);
      return undefined;
    }
    const before = JSON.parse(note(hands, 'returns') || '[]') as string[];
    const part = untimed(`${failed.script}\n${failed.text}`);
    leave(`npm run ${failed.script} still fails.`);
    if (before.length >= MAX_RETURNS || before.at(-1) === part) return undefined;
    writeFileSync(join(hands.notes, 'returns'), JSON.stringify([...before, part]));
    return (
      `NERV ran ${hands.scripts.map((s) => `npm run ${s}`).join(' and ')} on your work, and npm run ${failed.script} ` +
      `failed:\n\n${failed.text}\n\nRepair this, commit and end: NERV checks again. If your change is not the cause, ` +
      'change nothing, say so and end. Your last reply is the one that is kept: give the report of the whole step again.'
    );
  } catch (e) {
    leave(`NERV could not check the work: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}. CI does.`);
    return undefined;
  }
}

type Failed = { script: string; text: string } | { script: string; cut: NonNullable<JobRun['cut']> };

async function endChecks(worktree: string, hands: JobHands, signal: AbortSignal): Promise<Failed | undefined> {
  const { start, scripts, until = Infinity, nervHome } = hands;
  const limit = Math.min(Date.now() + END_MS, until - RESERVE_MS);
  const run = (command: string[], more: { turn?: boolean; input?: string } = {}) =>
    runForJob(worktree, command, { signal, limitMs: limit - Date.now(), nervHome, ...more });
  // In the job's sandbox as the agent's own git: the worktree names the Git folder, and the job may have written there.
  const git = async (args: string[], input?: string): Promise<string> => {
    const settings = ['core.hooksPath=/dev/null', 'core.quotePath=false', 'commit.gpgSign=false'];
    const r = await run(['git', ...settings.flatMap((s) => ['-c', s]), ...args], input === undefined ? {} : { input });
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.cut ? 'stopped' : redactOutput(r.output).trim()}`);
    return r.answer;
  };
  const changed = async (...since: string[]) =>
    (await git(['diff', '--name-only', '-z', '--no-renames', ...since])).split('\0').filter(Boolean);
  const failure = (script: string, r: JobRun): Failed | undefined =>
    r.cut ? { script, cut: r.cut } : r.code === 0 ? undefined : failingPart(r.output, script);

  const own = new Set(await changed(start));
  if (!own.size) return undefined;
  if (scripts.includes('format')) {
    const before = new Set(await changed('HEAD'));
    const failed = failure('format', await run(['npm', 'run', 'format'], { turn: true }));
    if (failed) return failed;
    const written = (await changed('HEAD')).filter((f) => !before.has(f));
    const only = (files: string[], ...args: string[]) =>
      files.length
        ? git([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], files.join('\0'))
        : Promise.resolve('');
    // A file the job did not touch is another step's to format.
    await only(
      written.filter((f) => !own.has(f)),
      'restore',
    );
    const mine = written.filter((f) => own.has(f));
    // What the agent left staged is not NERV's to commit.
    if (mine.length && !(await changed('--cached')).length) {
      await only(mine, 'add');
      await git(['commit', '-q', '-m', 'style: npm run format (NERV)']);
    }
  }
  if (!scripts.includes('check:fast')) return undefined;
  return failure('check:fast', await run(['npm', 'run', 'check:fast'], { turn: true }));
}

/** The Agent SDK's end hook for a job, as `jobCliSettings` gives the `claude` program: the same session goes on. */
export function sdkEndHook(worktree: string, signal: AbortSignal, until: number) {
  const hands = handsOf(worktree);
  if (!hands?.scripts.length) return {};
  hands.until = until;
  const hook = async (input: object) => {
    const back = await jobEnd(input, worktree, hands, signal);
    return back ? { decision: 'block' as const, reason: back } : {};
  };
  return { Stop: [{ hooks: [hook], timeout: END_MS / 1000 + 60 }] };
}

type Run = (...args: Parameters<CodingJobAgentRunner>) => Promise<CodingJobAgentOutput>;

/**
 * Runs an agent until NERV's checks let it end. `claude` hears what fails from its Stop hook, in the same session. The
 * others have no such hook: what fails goes to a new run in the same worktree, inside the first one's time, and the
 * tokens and cost are those of all of them.
 */
export async function runToEnd(kind: string, run: Run, until: number, job: Parameters<CodingJobAgentRunner>) {
  const [worktree, prompt, signal, ...heard] = job;
  const hands = handsOf(worktree);
  if (!hands) return run(...job);
  hands.until = until;
  if (kind === 'claude') return run(...job);
  const told = `${prompt}\n\n${byNerv(hands)}`;
  let out = await run(worktree, told, signal, ...heard);
  while (out.testPassed) {
    const back = await jobEnd({ last_assistant_message: out.report }, worktree, hands, signal);
    if (!back) break;
    const first = out;
    if (kind === 'opencode') {
      // Its Git folder is lent from the job's branch: without the first run's commits there, the next would drop them.
      // The shared Git config is as it was: its sandbox closes the repository's Git folder (B-491-T02).
      await adoptJobCommits(worktree);
      await detachJobHeadAsync(worktree);
    }
    const again = `${told}\n\nAn earlier run of yours did this work in this worktree and committed it: go on from it. ${back}`;
    try {
      out = together(first, await run(worktree, again, signal, ...heard));
    } catch (e) {
      if (!(e instanceof CodingAgentError)) throw e;
      throw new CodingAgentError(e.message, together(first, e.spend), e.answer, e.incomplete);
    }
  }
  return out;
}

type Spend = Pick<CodingJobAgentOutput, 'tokens' | 'costUsd' | 'usage' | 'tokensUnknown'>;
/** `later` with what `first` used added. */
function together<T extends Spend>(first: Spend, later: T): T {
  const usage = [...(first.usage ?? []), ...(later.usage ?? [])];
  const { tokensUnknown, ...rest } = later;
  const tokens = first.tokens + later.tokens;
  return {
    ...rest,
    ...(tokensUnknown && !tokens ? { tokensUnknown } : {}),
    ...(usage.length ? { usage } : {}),
    tokens,
    costUsd: first.costUsd + later.costUsd,
  } as T;
}
