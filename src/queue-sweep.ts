/**
 * F-185-T13 (docs/design/F-185-T05.md, build part 2): the closing sweep's proposal from evidence. Which done steps of
 * a batch close and which stay implemented, with the reason; never guessed. The evidence is read through gh by the
 * caller (`readSweepEvidence`); `sweepProposal` is pure. Plain TypeScript.
 */
import { queueName } from './queue-runs.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { decisionsIn } from './step-decisions.ts';
import { gitCommandEnv } from './coding-job.ts';
import type { QueueBatch } from './queue-store.ts';
import { countGh } from './github-spend.ts';

/** Categories a merge never verifies: the owner, a device, a purchase or a night run checks them. */
export const SWEEP_KEEP_CATEGORIES = ['owner-check', 'hardware', 'purchase', 'night-run'] as const;

/** Words of an acceptance line that names a live, visual, device or owner check. */
export const SWEEP_CHECK_WORDS = [
  'live check',
  'live test',
  'visual check',
  'visual test',
  'device check',
  'on a device',
  'on the phone',
  'owner check',
  'owner look',
  '🧑',
] as const;

/** An owner's answer recorded on a step: "Owner 2026-12-09 …" at the start of an acceptance line. */
const ANSWER = /^Owner \d{4}-\d{2}-\d{2}\b/;
const OWNER_QUESTION = /owner question/i;
/** Review of #2027: the wordings and the 🧑 mark that put a question to the owner (text-based: no other field says so). */
const OWNER_ASKS = /owner question|owner decides|owner decision|🧑/i;
const ASK_PREFIX = /^.*?(owner question|owner decides|owner decision)[^:]*:\s*/i;
const STEP_ID = /\b[A-Z]-\d{3}-T\d{2,3}\b/g;

export interface SweepTask {
  category?: string;
  /** The task's ownerKind; `decision` marks a step that waits on the owner's decision. */
  ownerKind?: string;
  /** F-185-T67: what its record on main says once its pull request merged. */
  status?: string;
  hoursLeft?: number;
  acceptance: string[];
}
const DECISION_ALONE = 'a decision of the owner stands only in its text: it needs its official page first';
/** How the reason of a step begins whose pull request merged and did only a part of it. */
export const LEFT = 'part of it is left: ';
const partLeft = ({ status, hoursLeft = 0 }: SweepTask): boolean =>
  hoursLeft > 0 && (status === 'planned' || status === 'ready');
export interface SweepPr {
  state: string;
  mergeCommit: string | null;
  mergedAt?: string | null;
}
/** F-185-T53: a look that NERV's own data may answer (src/own-look.ts): what a role, or a duty, last left. */
export interface Look {
  kind: 'role' | 'duty';
  id: string;
}
export interface SweepRun {
  databaseId: number;
  workflowName: string;
  status: string;
  conclusion: string | null;
  attempt: number;
  event: string;
  headBranch: string;
}
/** What the caller could read for one step; a string is why it could not. */
export interface StepEvidence {
  task: SweepTask | string;
  pr: SweepPr | string | null;
  runs: SweepRun[] | string | null;
}

export interface SweepItem {
  step: string;
  verdict: 'close' | 'keep';
  reason: string;
  pr: number | null;
  runs: number[];
  /** F-185-T53: all that keeps it: the looks its acceptance names. */
  looks?: Look[];
}

/** F-185-T53: the looks an acceptance names, by their exact mark (src/batch-brief.ts): "[look: role planner]". */
export const looksIn = (acceptance: readonly string[]): Look[] =>
  [...acceptance.join('\n').matchAll(/\[look: (role|duty) ([a-z0-9-]+)\]/g)].map((m) => ({
    kind: m[1] as Look['kind'],
    id: m[2]!,
  }));

/**
 * F-185-T37: the owner questions a step's acceptance asks with no answer recorded after them, as report lines. Review of #2027: an
 * "Owner <date> …" line answers the nearest open question above it, never the others; a question is a line worded
 * "owner question", "owner decides" or "owner decision", or marked 🧑. An ownerKind decision step with no question
 * line and no answer is named too. The check reads the text only.
 */
export function openOwnerQuestions(task: SweepTask): string[] {
  const open: string[] = [];
  let asked = false;
  let answered = false;
  for (const a of task.acceptance)
    if (ANSWER.test(a)) {
      answered = true;
      open.pop();
    } else if (OWNER_ASKS.test(a)) {
      asked = true;
      open.push(`open owner question: ${a.replace(ASK_PREFIX, '')}`);
    }
  if (!asked && !answered && task.ownerKind === 'decision') return ['open owner decision (no answer recorded)'];
  return open;
}

/** The words a line uses that name a check a merge cannot prove, if any. */
export function checkWordsIn(line: string): string | null {
  const lower = line.toLowerCase();
  return SWEEP_CHECK_WORDS.find((w) => lower.includes(w)) ?? null;
}

/**
 * For each done step of the batch: close when its PR merged and every CI run on the commit that reached main passed
 * on its first attempt, its category is not kept and its acceptance names no live, visual, device or owner check;
 * otherwise keep it implemented with the reason. An owner-question step whose answer is recorded on it closes with the
 * answer as evidence, with the steps that answer names.
 */
export function sweepProposal(batch: QueueBatch, evidence: ReadonlyMap<string, StepEvidence>): SweepItem[] {
  const items: SweepItem[] = [];
  for (const s of batch.steps) {
    const ev = evidence.get(s.step);
    const keep = (reason: string, runs: number[] = []) =>
      items.push({ step: s.step, verdict: 'keep', reason, pr: s.pr, runs });
    const close = (reason: string, runs: number[] = []) =>
      items.push({ step: s.step, verdict: 'close', reason, pr: s.pr, runs });
    if (!ev) {
      if (s.state === 'done') keep('evidence unreadable (not read)');
      continue;
    }
    if (typeof ev.task === 'string') {
      if (s.state === 'done') keep(`evidence unreadable (${ev.task})`);
      continue;
    }
    const answer = OWNER_QUESTION.test(ev.task.acceptance.join('\n'))
      ? ev.task.acceptance.find((a) => ANSWER.test(a))
      : undefined;
    // F-256-T86: check:work refuses the closing of such a step.
    const alone = decisionsIn(ev.task.acceptance).length > 0;
    if (answer && alone) {
      keep(DECISION_ALONE);
      continue;
    }
    if (answer) {
      close(`owner question answered: ${answer}`);
      const repo = s.step.slice(0, s.step.indexOf(':'));
      const own = s.step.slice(s.step.indexOf(':') + 1);
      for (const id of new Set(answer.match(STEP_ID) ?? []))
        if (id !== own)
          items.push({
            step: `${repo}:${id}`,
            verdict: 'close',
            reason: `settled by ${s.step}: ${answer}`,
            pr: null,
            runs: [],
          });
      continue;
    }
    if (s.state !== 'done') continue;
    if (s.pr === null) {
      keep('no PR named');
      continue;
    }
    if (ev.pr !== null && typeof ev.pr !== 'string' && ev.pr.state === 'MERGED' && partLeft(ev.task)) {
      keep(`${LEFT}${ev.task.hoursLeft} h`);
      continue;
    }
    if (ev.task.category && (SWEEP_KEEP_CATEGORIES as readonly string[]).includes(ev.task.category)) {
      keep(`category ${ev.task.category}: a merge does not check it`);
      continue;
    }
    const named = ev.task.acceptance.map(checkWordsIn).find((w) => w !== null);
    if (named) {
      keep(`its acceptance names a check a merge cannot prove ("${named}")`);
      continue;
    }
    if (ev.pr === null || typeof ev.pr === 'string') {
      keep(`evidence unreadable (${ev.pr ?? 'PR not read'})`);
      continue;
    }
    if (ev.pr.state !== 'MERGED' || !ev.pr.mergeCommit) {
      keep(`PR #${s.pr} is ${ev.pr.state.toLowerCase()}, not merged`);
      continue;
    }
    if (ev.runs === null || typeof ev.runs === 'string') {
      keep(`evidence unreadable (${ev.runs ?? 'CI runs not read'})`);
      continue;
    }
    const runs = ev.runs.filter((r) => r.headBranch === 'main' && r.event === 'push');
    const ids = runs.map((r) => r.databaseId);
    const looks = looksIn(ev.task.acceptance);
    if (!runs.length) keep(`evidence unreadable (no CI run on ${ev.pr.mergeCommit.slice(0, 9)} on main)`);
    else if (runs.some((r) => r.status !== 'completed')) keep('CI on main is still running', ids);
    else if (runs.some((r) => r.conclusion !== 'success' && r.conclusion !== 'skipped'))
      keep(
        `CI on main failed (${runs
          .filter((r) => r.conclusion !== 'success')
          .map((r) => r.workflowName)
          .join(', ')})`,
        ids,
      );
    else if (runs.some((r) => r.attempt > 1)) keep('rerun, possible flake', ids);
    else if (looks.length)
      items.push({
        step: s.step,
        verdict: 'keep',
        reason: `a look is left: ${looks.map((l) => `${l.kind} ${l.id}`).join(', ')}`,
        pr: s.pr,
        runs: ids,
        looks,
      });
    else if (alone) keep(DECISION_ALONE, ids);
    else close(`PR #${s.pr} merged as ${ev.pr.mergeCommit.slice(0, 9)}; CI on main passed on the first attempt`, ids);
  }
  return items;
}

/**
 * B-482: a kept step only the owner can check: its category (owner check, hardware, purchase, night run) or an
 * acceptance line naming a live, visual, device or owner check. A merge never closes it.
 */
export function ownerOnly(item: SweepItem): boolean {
  return item.verdict === 'keep' && (item.reason.startsWith('category ') || item.reason.startsWith('its acceptance'));
}

const execFileAsync = promisify(execFile);

/** B-482 review of #2169: gh read asynchronously, so a sweep never blocks the service's event loop. */
const gh = async (args: string[]): Promise<string> => {
  countGh('sweep', args);
  return (await execFileAsync('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;
};

/** Why a gh call failed, in one line. */
function why(e: unknown): string {
  if ((e as { code?: string }).code === 'ENOENT') return 'the GitHub CLI (gh) is not installed';
  return `gh failed: ${String((e as { stderr?: string }).stderr || (e as Error).message)
    .split('\n')[0]!
    .slice(0, 200)}`;
}

/**
 * The evidence for each step of the batch through gh: its task file on main (voidbrain/<repo>), its PR, and the CI
 * runs on the commit that reached main (a train's member PR carries the train's merge commit as its own). B-482 review
 * of #2169: read asynchronously.
 */
export async function readSweepEvidence(
  batch: QueueBatch,
  run: (args: string[]) => string | Promise<string> = gh,
): Promise<Map<string, StepEvidence>> {
  const out = new Map<string, StepEvidence>();
  for (const s of batch.steps) {
    if (s.state === 'open') continue;
    const repo = `voidbrain/${s.step.slice(0, s.step.indexOf(':'))}`;
    const id = s.step.slice(s.step.indexOf(':') + 1);
    let pr: SweepPr | string | null = null;
    let runs: SweepRun[] | string | null = null;
    if (s.pr !== null) {
      try {
        const v = JSON.parse(
          await run(['pr', 'view', String(s.pr), '--repo', repo, '--json', 'state,mergeCommit,mergedAt']),
        ) as {
          state: string;
          mergeCommit: { oid: string } | null;
          mergedAt?: string | null;
        };
        pr = {
          state: v.state,
          mergeCommit: v.mergeCommit?.oid ?? null,
          ...(v.mergedAt ? { mergedAt: v.mergedAt } : {}),
        };
      } catch (e) {
        pr = e instanceof SyntaxError ? 'gh answered something that is not a PR' : why(e);
      }
      if (typeof pr !== 'string' && pr.mergeCommit) {
        try {
          runs = JSON.parse(
            await run([
              'run',
              'list',
              '--repo',
              repo,
              '--commit',
              pr.mergeCommit,
              '--json',
              'databaseId,workflowName,status,conclusion,attempt,event,headBranch',
            ]),
          ) as SweepRun[];
          if (!Array.isArray(runs)) runs = 'gh answered something that is not a list of runs';
        } catch (e) {
          runs = e instanceof SyntaxError ? 'gh answered something that is not a list of runs' : why(e);
        }
      }
    }
    // After the pull request: one that merges between the two readings is never judged by its old record.
    let task: SweepTask | string;
    try {
      const raw = JSON.parse(
        await run([
          'api',
          '-H',
          'Accept: application/vnd.github.raw+json',
          `repos/${repo}/contents/docs/work/tasks/${id}.json?ref=main`,
        ]),
      ) as {
        category?: unknown;
        ownerKind?: unknown;
        acceptance?: unknown;
        status?: unknown;
        effort?: { agentHours?: unknown };
      };
      task = Array.isArray(raw.acceptance)
        ? {
            category: typeof raw.category === 'string' ? raw.category : undefined,
            ownerKind: typeof raw.ownerKind === 'string' ? raw.ownerKind : undefined,
            ...(typeof raw.status === 'string' ? { status: raw.status } : {}),
            ...(typeof raw.effort?.agentHours === 'number' ? { hoursLeft: raw.effort.agentHours } : {}),
            acceptance: raw.acceptance.map(String),
          }
        : 'the task file on main has no acceptance';
    } catch (e) {
      task = e instanceof SyntaxError ? 'the task file on main is not JSON' : why(e);
    }
    out.set(s.step, { task, pr, runs });
  }
  return out;
}

/** The proposal as `nerv queue N sweep` prints it. */
export function sweepProposalText(queue: number, batch: number, items: readonly SweepItem[]): string {
  if (!items.length) return `${queueName(queue)}, batch ${batch}: no done step to sweep.`;
  return [
    `${queueName(queue)}, batch ${batch}: closing sweep proposal`,
    ...items.map(
      (i) =>
        `${i.verdict === 'close' ? 'close' : 'keep implemented'} ${i.step}${i.pr ? ` · #${i.pr}` : ''} · ${i.reason}${i.runs.length ? ` · runs ${i.runs.join(', ')}` : ''}`,
    ),
  ].join('\n');
}
