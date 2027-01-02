/**
 * B-467-T06: what a finished coding job's PR says, and whether its step's record fits the result. The title is the
 * step's, the text the job's own report with the files changed; what the job did not report is said, never guessed.
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { besideJobsGitEnv, jobBranchCommits, type AllowedCodingRepo, type CodingJobResult } from './coding-job.ts';
import { gitFailure } from './coding-job-end.ts';
import { settledLine, type CodingJobLine } from './coding-job-notice.ts';
import { redactOutput } from './coding-job-output.ts';
import type { CodingJobDeps } from './coding-job-runner.ts';
import type { JobsOnPrs } from './job-on-pr.ts';
import { MAX_ARGS_BYTES } from './ledger.ts';
import { MISFIT, WAITS_FOR_JOB } from './pr-roles.ts';

/** F-224: the `coding.push_pr` card a finished job proposes; the owner's approval still decides the push. */
export interface CodingPrProposal {
  jobId: string;
  args: {
    worktreePath: string;
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
    draft?: true;
    diffSummary: string;
    head: string;
    existingPrUrl?: string;
    prBranch?: string;
  };
  /**
   * B-450: the job's inbox line, written once its PR is known: its card waits, a queue grant opened it (or did not),
   * or the branch already had one.
   */
  line?: CodingJobLine;
}

const MAX_TITLE = 200;
/** What is read of a report: far more than a card holds, so no pattern below ever meets an endless text. */
const MAX_READ = 20_000;
const MAX_STAT_BYTES = 1_500;

/** Private words the output's own redaction does not know: they stay in NERV, but a PR can be public. */
const PRIVATE: readonly [RegExp, string][] = [
  [/(?:\/(?:Users|home)\/|\b[A-Za-z]:\\Users\\)[^\s/\\"'`]+/g, '~'],
  // A folder named after a path (-Users-jane-doe-Projects): where the name ends is not known, so all of it goes.
  [/(?<![\w-])-(?:Users|home)-[^\s/\\"'`]+/g, '-~'],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}\.[A-Za-z0-9.-]{1,190}/g, '[email]'],
  [/\b[A-Za-z0-9.-]{1,190}\.ts\.net\b/g, '[host]'],
  // A computer's name at home, not a file's (.env.local, settings.local.json).
  [/(?<![\w.-])[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,3}\.local\b(?!-|\.\w)/gi, '[host]'],
  [/(?<![0-9a-z])[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4,30}[0-9a-f]{2}(?![0-9a-z])/gi, '[address]'],
  // A public IPv6 address: with its "::", or all eight groups.
  [/(?<![\w:])[23][0-9a-f]{3}(?=[0-9a-f:]*::|(?::[0-9a-f]{1,4}){7})(?::[0-9a-f]{0,4}){2,8}/gi, '[address]'],
  [/\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)\d{1,3}(?:\.\d{1,3}){3}\b/g, '[address]'],
  [/\b(?:fe80|f[cd][0-9a-f]{2}):[0-9a-f:]{2,40}/gi, '[address]'],
];

/** Names that accounts and machines have by default: plain words. */
const PLAIN_NAMES = new Set(['root', 'runner', 'admin', 'user', 'home', 'ubuntu', 'node', 'localhost', 'mac', 'host']);

/** The names of this Mac's user, in the ways they are written (jane.doe, Jane Doe, jane-doe). */
function userNames(): RegExp | undefined {
  const names = [basename(homedir())];
  try {
    names.push(userInfo().username);
  } catch {
    // An account with no entry has no other name.
  }
  return spelled(names);
}

/** This Mac's own name, whole and its first part. */
const hostNames = (): RegExp | undefined => spelled([hostname(), hostname().split('.')[0]!]);

/** Finds the names however their parts are joined, but not inside another word. */
function spelled(names: readonly string[]): RegExp | undefined {
  const ways = names
    .filter((n) => n.length > 2 && !PLAIN_NAMES.has(n.toLowerCase()))
    .map((n) =>
      n
        .split(/[\s._-]+/)
        .map((part) => part.replace(/[^\p{L}\p{N}]/gu, '\\$&'))
        .join('[\\s._-]'),
    );
  return ways.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${ways.join('|')})(?![\\p{L}\\p{N}])`, 'giu') : undefined;
}

/**
 * Whether "acted by" says who acted, not how ("acted by design"): it opens its line, a colon or nothing follows it, or
 * what follows reads as a name (a capital, a digit, an @, or an agent NERV knows).
 */
function namesActor(before: string, after: string): boolean {
  // No letter before it, but for those in a tag.
  if (/^(?:<[^<>]*>|<(?![^<>]*>)|[^\p{L}<])*$/u.test(before)) return true;
  const lead = /^(?:<[^<>]*>|&nbsp;|[^\p{L}\p{N}@])*/u.exec(after)![0];
  const name = after.slice(lead.length);
  return (
    !name ||
    lead.includes(':') ||
    /^(?:[@\p{Lu}]|\S*\d)/u.test(name) ||
    /^(?:claude|codex|gpt|gemini|opencode|antigravity|agy|qwen|nerv)\b/i.test(name)
  );
}

/** The text with each line cut at its first "acted by" that names who acted. */
function dropActors(text: string): string {
  let done = 0;
  let out = '';
  for (const m of text.matchAll(/acted(?:[\s*_`]|&nbsp;){1,8}by\b/gi)) {
    if (m.index < done) continue; // On a line already cut.
    const from = m.index + m[0].length;
    const end = text.indexOf('\n', from) < 0 ? text.length : text.indexOf('\n', from);
    const after = text.slice(from, end);
    const next = after.search(/acted(?:[\s*_`]|&nbsp;){1,8}by\b/i);
    const line = text.slice(m.index ? text.lastIndexOf('\n', m.index - 1) + 1 : 0, m.index);
    if (!namesActor(line, next < 0 ? after : after.slice(0, next))) continue;
    out += text.slice(done, m.index);
    done = end;
  }
  return out + text.slice(done);
}

/**
 * The job's words, safe in a PR: no secret or private word; no word on who acted (F-173-T04: only NERV's line names it);
 * no HTML tag or entity, no @name GitHub would notify, no issue number it would link or close (a word joiner breaks each and shows nothing);
 * and no other step's ID the queues would read as taken or shipped by this PR (`shippedSteps`; a non-breaking hyphen,
 * which looks the same).
 */
function safe(text: string, stepId: string | undefined): string {
  let out = redactOutput(text.slice(0, MAX_READ)).replaceAll(homedir(), '~');
  for (const [pattern, word] of PRIVATE) out = out.replace(pattern, word);
  const host = hostNames();
  if (host) out = out.replace(host, '[host]');
  const user = userNames();
  if (user) out = out.replace(user, '[user]');
  return dropActors(out)
    .replace(/&(?=[A-Za-z#])/g, '&\u2060')
    .replace(/<(?=[A-Za-z!/?])/g, '<\u2060')
    .replace(/@(?=[A-Za-z0-9])/g, '@\u2060')
    .replace(/(#|\bGH-|\/(?:issues|pull)\/)(?=\d)/gi, '$1\u2060')
    .replace(/\b([A-Z]-\d{3})-(T\d{2})\b/g, (id, record: string, step: string) =>
      id === stepId ? id : `${record}\u2011${step}`,
    );
}

/** F-239-T11: what `JobNeighbours.strays` reads of an ended job. */
export interface Strays {
  /** Beyond those its step names; null when that could not be read. */
  files: readonly string[] | null;
  /** The running jobs its pull request waits for, each with the file; null: it, or that job's files, were not read. */
  heldBy: readonly { job: string; on: string; file: string | null }[];
}

/** A name on one line: no character that breaks, hides or turns text. */
const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 200);

/** F-239-T11: the line on the files no step named; null with nothing to say. */
function straysLine(files: Strays['files'], stepId: string | undefined): string | null {
  if (!files) return 'The files changed could not be held against those the step names.';
  if (!files.length) return null;
  const more = files.length > 10 ? `, and ${files.length - 10} more` : '';
  return safe(
    `Files changed that the step does not name: ${files.slice(0, 10).map(oneLine).join(', ')}${more}.`,
    stepId,
  );
}

/** F-239-T11: a job it waits for, by the end of its ID, which `waitsForJob` reads. */
const waitLine = (h: Strays['heldBy'][number], stepId: string | undefined): string =>
  safe(
    `job ${h.job.slice(-8)} (${h.on}), ${h.file === null ? 'whose files could not be compared' : `which names ${oneLine(h.file)}`}`,
    stepId,
  );

/** The bytes a text takes inside a card's JSON. */
const bytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;
const CUT = '\n… (cut by NERV)';

/** The longest start of `text` that takes at most `max` bytes in a card, its cut said. */
export function cut(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  let [low, high] = [0, text.length];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(text.slice(0, mid)) + bytes(CUT) <= max) low = mid;
    else high = mid - 1;
  }
  return low ? text.slice(0, low) + CUT : '';
}

/** The PR's title: the step's ID and title, or the job's name when the step has none. */
export function prTitle(stepId: string | undefined, title: string | undefined, jobId: string): string {
  const line = title?.replace(/\s+/g, ' ').trim();
  return stepId && line
    ? `${stepId}: ${safe(line, stepId)}`.slice(0, MAX_TITLE)
    : `${stepId ?? jobId}: coding job ${jobId}`;
}

/**
 * The PR's text, at most `max` bytes in its card. NERV's own part comes first, so nothing the job wrote hides it; the
 * report takes what is left. `misfits`: what in the step's record does not fit the job's result (`stepFit`).
 */
export function prBody(p: {
  stepId?: string | undefined;
  report: string;
  stat: string;
  actedBy: string;
  misfits: readonly string[];
  /** F-239-T11: files the job changed that its step does not name. */
  strays?: Strays['files'];
  /** F-239-T11: the running jobs it waits for. */
  waits?: Strays['heldBy'];
  max: number;
}): string {
  const report = safe(p.report.trim(), p.stepId);
  const missing = [
    ...(report ? [] : ['What changed']),
    ...(/\b(tests?|checks?|typecheck|lint)\b/i.test(report) ? [] : ['Tests run']),
    ...(/\b(not|left|remains?|skipped|untested|nothing)\b|n['’]t\b/i.test(report) ? [] : ['Not done or not tried']),
  ].map((part) => `- ${part}: not reported by the job.`);
  const strays = p.strays === undefined ? null : straysLine(p.strays, p.stepId);
  const own = [
    p.actedBy,
    // F-192-T04: src/owner-answer.ts reads this line, and nothing lands while it stands.
    ...(/^[^\S\r\n\u2028\u2029]*[^\w\r\n\u2028\u2029]{0,20}questions? for (you|the owner)\b/im.test(report)
      ? ["Waits for the owner: his answer to the questions in the job's report."]
      : []),
    ...(p.misfits.length ? [`${MISFIT}\n\n${p.misfits.map((m) => `- ${m}`).join('\n')}`] : []),
    ...(p.waits?.length ? [`${WAITS_FOR_JOB}\n\n${p.waits.map((h) => `- ${waitLine(h, p.stepId)}`).join('\n')}`] : []),
    ...(missing.length ? [missing.join('\n')] : []),
    ...(strays ? [strays] : []),
    ...(p.stat ? [`**Files changed**\n\n\`\`\`\n${cut(p.stat, MAX_STAT_BYTES)}\n\`\`\``] : []),
  ].join('\n\n');
  const heading = "\n\n**The job's report**, in its own words\n\n";
  const said = report && cut(report, p.max - bytes(own) - bytes(heading));
  return said ? own + heading + said : own;
}

/** Every status a step can have (tools/work-items.mjs). */
const STATUSES: readonly unknown[] = ['planned', 'ready', 'implemented', 'verified', 'closed'];

interface TaskFile {
  title?: unknown;
  parent?: unknown;
  status?: unknown;
  effort?: { agentHours?: unknown };
}

/** The step's title on the job's branch, and what in its record does not fit a job that says it is done. */
export async function stepFit(
  repo: AllowedCodingRepo,
  branch: string,
  stepId: string,
  signal: AbortSignal,
): Promise<{ title?: string; misfits: string[] }> {
  if (!/^[A-Z]-\d{3}-T\d{2}$/.test(stepId)) return { misfits: [] };
  const { base, head } = await jobBranchCommits(repo, branch, signal);
  const run = promisify(execFile);
  const git = async (...args: string[]) => {
    const { stdout } = await run('git', ['-C', resolve(repo.localPath), ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      signal,
      env: besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }),
    });
    return stdout;
  };
  const task = async (ref: string): Promise<TaskFile | undefined> => {
    try {
      return JSON.parse(await git('show', `${ref}:docs/work/tasks/${stepId}.json`)) as TaskFile;
    } catch {
      signal.throwIfAborted();
      return undefined; // No such file, or not JSON: nothing to compare.
    }
  };
  const now = await task(head);
  if (!now) return { misfits: [] };
  const before = await task(base);
  const title = typeof now.title === 'string' ? { title: now.title } : {};
  const misfits: string[] = [];
  const done = now.status === 'implemented' || now.status === 'closed';
  if (!STATUSES.includes(now.status)) misfits.push('the step has no known status');
  else if (!done) misfits.push(`the step still says ${String(now.status)}`);
  const hours = now.effort?.agentHours;
  if (done && before && before.status !== now.status && hours === before.effort?.agentHours && Number(hours) > 0)
    misfits.push(`the step still has its ${String(hours)} hours`);
  const parent = typeof now.parent === 'string' && /^[A-Z]-\d{3}$/.test(now.parent) ? now.parent : stepId.slice(0, 5);
  const [record, notes] = [`docs/work/records/${parent}.md`, `docs/work/notes/${parent}/`];
  const added = async (path: string, words: string) =>
    (await git('diff', '--no-ext-diff', '--no-textconv', `${base}...${head}`, '--', path))
      .split('\n')
      .some((l) => l.startsWith('+') && !l.startsWith('+++') && l.includes(words));
  if (!(await added(record, stepId)) && !(await added(notes, '')))
    misfits.push(`no note on ${stepId} from this job in ${record} or ${notes}`);
  return { ...title, misfits };
}

/**
 * F-224: a job that completed, whose agent reports success, with commits of its own proposes its Open PR card. A failed,
 * cancelled or limited run proposes none, and neither does a branch whose newest commit is NERV's WIP commit of a
 * stopped run (B-383): the owner opens that one from the job view if they want it. True when `line` is taken care of.
 */
export async function proposeJobPr(
  job: Omit<Parameters<typeof prCard>[0], 'branch' | 'strays'> & {
    /** F-239-T11: reads the files the job changed without naming them (src/job-neighbours.ts). */
    neighbours?: {
      strays: (repo: string, jobId: string, step: string | undefined, prBranch?: string) => Promise<Strays>;
    };
  },
  line: CodingJobLine,
  deps: Pick<CodingJobDeps, 'proposePr' | 'notify'> & { onPrs?: JobsOnPrs },
): Promise<boolean> {
  const { repo, jobId, res, signal, neighbours, ...card } = job;
  if (!deps.proposePr || res.status !== 'completed' || res.limit || !res.testResult.passed) return false;
  try {
    const branch = await jobBranchCommits(repo, res.branch, signal);
    if (branch.count < 1 || branch.tip.startsWith('WIP:')) return false;
    // F-191-T27: a job for an open PR adds to that PR; the PR's own commits are none of the job's.
    const onPr = await deps.onPrs?.card(repo, jobId, res.worktreePath, signal);
    if (onPr === undefined && deps.onPrs) return false;
    const strays = await neighbours?.strays(repo.id, jobId, card.stepId, onPr?.prBranch);
    // The PR is open already, so no draft can hold what is added to it: its card waits instead.
    if (onPr && strays?.heldBy.length)
      throw new Error(`it waits for ${strays.heldBy.map((h) => waitLine(h, card.stepId)).join('; ')} to end`);
    const more = onPr && strays ? straysLine(strays.files, card.stepId) : null;
    const args = onPr
      ? { ...onPr, ...(more ? { diffSummary: `${onPr.diffSummary}\n\n${more}` } : {}) }
      : await prCard({ ...card, repo, jobId, res, signal, branch, ...(strays ? { strays } : {}) });
    await deps.proposePr({ jobId, args, line }, signal);
  } catch (e) {
    deps.notify(
      ...settledLine(line, 'failed', {
        error: `Its Open PR card could not be proposed (${gitFailure(e, signal).slice(0, 200)}); open it from the job view.`,
      }),
    );
  }
  return true;
}

/** What a finished job's Open PR card holds; `judged`: whether the step's record is held against the result. */
export async function prCard(p: {
  repo: AllowedCodingRepo;
  jobId: string;
  stepId: string | undefined;
  res: CodingJobResult;
  branch: { stat: string; count: number; head: string };
  actedBy: string;
  judged: boolean;
  strays?: Strays;
  /** Ends git, which the job's repository waits for. */
  signal: AbortSignal;
}) {
  const { repo, jobId, stepId, res, branch, actedBy } = p;
  const fit = stepId ? await stepFit(repo, res.branch, stepId, p.signal) : { misfits: [] };
  const misfits = p.judged ? fit.misfits : [];
  // F-239-T11: a file another running job names: the PR stays a draft, which lands nothing, until that job ended.
  const waits = p.strays?.heldBy ?? [];
  const args = {
    worktreePath: res.worktreePath,
    branch: res.branch,
    baseBranch: repo.defaultBranch,
    title: prTitle(stepId, fit.title, jobId),
    body: '',
    ...(misfits.length || waits.length ? { draft: true as const } : {}),
    diffSummary: cut(branch.stat, 2_000) || `${branch.count} commit(s)`,
    head: branch.head,
  };
  // The ledger refuses a larger card: the job's report takes what the rest leaves.
  const max = MAX_ARGS_BYTES - Buffer.byteLength(JSON.stringify(args));
  args.body = prBody({
    stepId,
    report: res.testResult.report ?? '',
    stat: branch.stat,
    actedBy,
    misfits,
    ...(p.strays ? { strays: p.strays.files } : {}),
    waits,
    max,
  });
  return args;
}

/**
 * Whether a job's branch has its Open PR card already: one that waits or was approved (F-191-T27: onto an open PR,
 * approved for this very commit). Re-review of #1888: an approved card whose grant was revoked unused never pushed, so
 * it holds no branch.
 */
export function hasPrCard(db: DatabaseSync, args: { branch: string; worktreePath: string; head: string }): boolean {
  return !!db
    .prepare(
      "SELECT 1 FROM actions x JOIN approvals a ON a.action_id=x.id WHERE x.tool='coding.push_pr' AND (a.decision IS NULL OR a.decision='approve') AND json_extract(x.args,'$.branch')=? AND json_extract(x.args,'$.worktreePath')=? AND (a.decision IS NULL OR json_extract(x.args,'$.existingPrUrl') IS NULL OR json_extract(x.args,'$.head')=?) AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.action_id=x.id AND g.revoked IS NOT NULL AND g.used IS NULL) LIMIT 1",
    )
    .get(args.branch, args.worktreePath, args.head);
}
