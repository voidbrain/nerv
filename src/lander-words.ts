/** What NERV's lander (src/lander.ts) says of a pull request and of a run, in fixed words. Plain TypeScript. */
import { exitWords } from './lander-exit.ts';
import type { LandingState } from './lander.ts';
import type { PrState } from './pr-state.ts';

/** B-538: how the reason of a PR that did not land begins when its own checks were green: the landing sent it back. */
const NOT_LANDED_GREEN = 'still not landed with its own checks green';

/** B-538: the landing sent the PR back on this head (its train failed or conflicts, or no train could give a full run). */
export function sentBackOnHead(code: number | null | undefined, reason: string | null | undefined): boolean {
  return [3, 8, 11].includes(code ?? 0) && !!reason?.startsWith(NOT_LANDED_GREEN);
}

/** A PR's row after the lander exited, read from GitHub: merged, closed, new head, conflict, failed or not ready. */
export function landingOutcome(
  pr: PrState,
  expectHead: string,
  checks: { name: string; url: string }[],
  lastLine: string,
): { state: LandingState; reason: string } {
  if (pr.state === 'merged') return { state: 'merged', reason: 'landed' };
  if (pr.state === 'closed') return { state: 'closed', reason: 'closed without merging' };
  if (pr.head !== expectHead)
    return { state: 'new-head', reason: `a new head (${pr.head.slice(0, 8)}) since the card` };
  if (pr.status === 'conflict') return { state: 'conflict', reason: 'conflicts with its base' };
  if (pr.status === 'failed')
    return {
      state: 'failed',
      reason: `check failed: ${checks.map((c) => (c.url ? `${c.name} (${c.url})` : c.name)).join(', ')}`,
    };
  const how = pr.checks === 'passed' ? NOT_LANDED_GREEN : 'still not landed';
  return { state: 'not-ready', reason: `${how}${lastLine ? `: ${lastLine}` : ''}` };
}

/** The inbox line for a PR that did not land: the coding job whose PR it is (or none), and why. */
export function landingNotice(row: { repo: string; pr: number; reason: string }, job: string | null): string {
  const whose = job ? `coding job ${job}` : 'no coding job owns it';
  return `Landing ${row.repo}#${row.pr} (${whose}) did not land: ${row.reason}.`;
}

/** F-191-T12: the fixed prompt of the follow-up card: fix or rerun the check, or merge the base; never rebase. */
export function followupPrompt(row: { repo: string; pr: number; reason: string }): string {
  return (
    `Pull request ${row.repo}#${row.pr} did not land: ${row.reason}. ` +
    'Fix the failed check or rerun it (its log link is in the reason), and for a conflict merge the base into the branch: ' +
    "never rebase or force-push, keep both sides' changes, run the checks."
  );
}

/** The run's own line: what landed, or that nothing did, and the exit in words. */
export function runNotice(repo: string, code: number | null, landed: number[], back: number[]): string {
  const words = `exit ${code ?? 'signal'}: ${exitWords(code)}`;
  if (!landed.length) return `Lander for ${repo} ended with nothing landed (${words}).`;
  const rest = back.length ? `; not landed: ${back.map((n) => `#${n}`).join(', ')}` : '';
  return `Lander for ${repo} landed ${landed.map((n) => `#${n}`).join(', ')}${rest} (${words}).`;
}
