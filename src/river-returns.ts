/**
 * F-238-T08: the work that goes back down the River (approved drawing docs/design/river-v2/return-lines-1440.png), from
 * what NERV knows: a PR that broke its train, to the batch that fixes it, and a skipped step, to the later batch that
 * took it; F-241-T08: a PR a review sent back, to the batch that has its step, or to nobody. What is not known says
 * nothing.
 * No Node import: the River uses it.
 */
import type { CodingJobSummary } from './coding-job-output.ts';
import type { LandingTrainView } from './landing-zone.ts';
import type { PrLanding } from './step-landing.ts';

export type ReturnTrain = Pick<LandingTrainView, 'repo' | 'number' | 'members' | 'checks' | 'landed'> & {
  failed: readonly { name: string }[];
};
/** A batch drawn under the now line, in the River's order, its steps with the PR each works on. */
export interface ReturnBatch {
  id: string;
  /** F-241-T08: only forecast, not frozen yet: it has no step's work now. */
  planned?: boolean;
  steps: readonly { id: string; done: boolean; skipped: boolean; pr: number | null }[];
}
/** F-241-T08: a step with an open PR, in the live index: `busy` when a job or a live claim is on it. */
export interface ReturnStep {
  id: string;
  prs: readonly number[];
  busy: boolean;
}
type ReturnPr = Pick<PrLanding, 'repo' | 'number' | 'failed' | 'sentBack'>;
type ReturnJob = Pick<CodingJobSummary, 'repoId' | 'stepId' | 'pr'> & { state: string };

export type RiverReturnLink =
  /** `pr` null: which PR broke the train is not known. `outside`: with no `to`, somebody works on it where no batch drawn has it. */
  | {
      kind: 'fix';
      repo: string;
      pr: number | null;
      train: number;
      to: string | null;
      outside?: true;
      reason: string | null;
    }
  /** From its repository's lander; `to` null and not `outside`: nobody is on it. */
  | { kind: 'sent-back'; repo: string; pr: number; to: string | null; outside?: true; reason: string | null }
  | { kind: 'carry'; step: string; from: string; to: string; reason: string | null };

/**
 * The PRs that can have broken a train: its only one, or those that fail a check of the same name on their own; all of
 * them when none does. With one left it is known.
 */
function brokenPrs(x: ReturnTrain, prs: readonly ReturnPr[]): readonly number[] {
  if (x.members.length === 1) return x.members;
  const names = new Set(x.failed.map((f) => f.name));
  const own = prs.filter(
    (p) => p.repo === x.repo && x.members.includes(p.number) && p.failed.some((name) => names.has(name)),
  );
  return own.length ? own.map((p) => p.number) : x.members;
}

const repoOf = (step: string) => step.slice(0, step.indexOf(':'));

/** `steps`: the steps with an open PR; null when they, the queues or the jobs were not all read. */
export function riverReturns(
  trains: readonly ReturnTrain[],
  prs: readonly ReturnPr[],
  batches: readonly ReturnBatch[],
  jobs: readonly ReturnJob[],
  steps: readonly ReturnStep[] | null = null,
): RiverReturnLink[] {
  const out: RiverReturnLink[] = [];
  const onPr = (repo: string, pr: number) => {
    const known = (steps ?? []).filter((s) => repoOf(s.id) === repo && s.prs.includes(pr));
    const ids = new Set(known.map((s) => s.id));
    const working = jobs.flatMap((j) => {
      if (j.state !== 'running' || j.repoId !== repo) return [];
      const id = j.stepId && (j.stepId.includes(':') ? j.stepId : `${repo}:${j.stepId}`);
      return j.pr === pr || (id && ids.has(id)) ? [id] : [];
    });
    const to = batches.find(
      (b) =>
        !b.planned &&
        b.steps.some(
          (s) =>
            working.includes(s.id) ||
            (!s.done && !s.skipped && (ids.has(s.id) || (s.pr === pr && repoOf(s.id) === repo))),
        ),
    );
    const outside = !to && steps !== null && (working.length > 0 || known.some((s) => s.busy));
    return { known, at: { to: to?.id ?? null, ...(outside ? { outside } : {}) } };
  };
  for (const x of trains) {
    if (x.landed || x.number === null || x.checks !== 'failed') continue;
    const broken = brokenPrs(x, prs);
    const pr = broken.length === 1 ? broken[0]! : null;
    // Not known: who works on the train itself, or the one that has every PR it can be.
    const onTrain = pr === null ? onPr(x.repo, x.number).at : null;
    const [at, ...others] = onTrain?.to || onTrain?.outside ? [onTrain] : broken.map((n) => onPr(x.repo, n).at);
    if (!at || others.some((o) => o.to !== at.to || o.outside !== at.outside)) continue;
    if (at.to || at.outside) out.push({ kind: 'fix', repo: x.repo, pr, train: x.number, ...at, reason: null });
  }
  for (const p of prs) {
    if (!p.sentBack || out.some((r) => r.kind === 'fix' && r.repo === p.repo && r.pr === p.number)) continue;
    const { known, at } = onPr(p.repo, p.number);
    // With the steps unread or none known, only a batch that has it is said.
    if (at.to || at.outside || known.length)
      out.push({ kind: 'sent-back', repo: p.repo, pr: p.number, ...at, reason: p.sentBack.reason });
  }
  for (const [i, b] of batches.entries())
    for (const s of b.steps) {
      if (!s.skipped) continue;
      const to = batches.slice(i + 1).find((n) => n.steps.some((x) => x.id === s.id && !x.done && !x.skipped));
      if (to) out.push({ kind: 'carry', step: s.id, from: b.id, to: to.id, reason: null });
    }
  return out;
}
