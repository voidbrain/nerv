/**
 * F-238-T08: the work that goes back down the River (approved drawing docs/design/river-v2/return-lines-1440.png), from
 * what NERV knows: a PR that broke its train, to the batch that fixes it, and a skipped step, to the later batch that
 * took it. A PR sent back needs its review verdict (F-241-T03) and draws nothing yet; what is not known says nothing.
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
  steps: readonly { id: string; done: boolean; skipped: boolean; pr: number | null }[];
}
type ReturnJob = Pick<CodingJobSummary, 'repoId' | 'stepId' | 'pr'> & { state: string };

export type RiverReturnLink =
  | { kind: 'fix'; repo: string; pr: number; train: number; to: string }
  | { kind: 'carry'; step: string; from: string; to: string };

/** The PR that broke a train: its only one, or the only one that fails a check of the same name on its own. */
function brokenPr(x: ReturnTrain, prs: readonly Pick<PrLanding, 'repo' | 'number' | 'failed'>[]): number | null {
  if (x.members.length === 1) return x.members[0]!;
  const names = new Set(x.failed.map((f) => f.name));
  const own = prs.filter(
    (p) => p.repo === x.repo && x.members.includes(p.number) && p.failed.some((name) => names.has(name)),
  );
  return own.length === 1 ? own[0]!.number : null;
}

export function riverReturns(
  trains: readonly ReturnTrain[],
  prs: readonly Pick<PrLanding, 'repo' | 'number' | 'failed'>[],
  batches: readonly ReturnBatch[],
  jobs: readonly ReturnJob[],
): RiverReturnLink[] {
  const out: RiverReturnLink[] = [];
  for (const x of trains) {
    if (x.landed || x.number === null || x.checks !== 'failed') continue;
    const pr = brokenPr(x, prs);
    if (pr === null) continue;
    const running = new Set(
      jobs.flatMap((j) => (j.state === 'running' && j.repoId === x.repo && j.pr === pr && j.stepId ? [j.stepId] : [])),
    );
    const to = batches.find((b) =>
      b.steps.some(
        (s) =>
          running.has(s.id) || (!s.done && !s.skipped && s.pr === pr && s.id.slice(0, s.id.indexOf(':')) === x.repo),
      ),
    );
    if (to) out.push({ kind: 'fix', repo: x.repo, pr, train: x.number, to: to.id });
  }
  for (const [i, b] of batches.entries())
    for (const s of b.steps) {
      if (!s.skipped) continue;
      const to = batches.slice(i + 1).find((n) => n.steps.some((x) => x.id === s.id && !x.done && !x.skipped));
      if (to) out.push({ kind: 'carry', step: s.id, from: b.id, to: to.id });
    }
  return out;
}
