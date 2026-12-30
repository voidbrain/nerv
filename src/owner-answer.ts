/**
 * F-192-T04: whether a pull request waits for the owner's answer. A model's approval never stands in for it. The backlog
 * of its project says so (its step is the owner's, or depends on a step of his that is still open) or a line in its own
 * text: `Waits for the owner: …`. An owner step that comes after the merge depends on this one, so it holds nothing. The
 * main branch decides: a PR's own copy of the backlog can add such a step, never answer or remove one. The one exception
 * is his answer itself: a PR that changes nothing but records may bring the answer to the step it waits for. Plain
 * TypeScript.
 */
import type { GhRun } from './released-prerequisites.ts';
import type { ReviewPr } from './review-reads.ts';

interface Step {
  status?: unknown;
  category?: unknown;
  dependsOn?: unknown;
  effort?: { ownerKind?: unknown; ownerHours?: unknown };
}
const STEP = /(?<![a-z0-9])([bf]-\d{3}-t\d{2})(?![0-9])/gi;
const DEPENDS = /^(?:([a-z0-9][a-z0-9-]*):)?([BF]-\d{3}-T\d{2})$/i;
const MARK = /^Waits for the owner: *\S/m;

/** A step of the owner that he has not answered: built counts only once he has nothing left to do on it. */
function asksOwner(step: Step): boolean {
  if (!step.effort?.ownerKind && step.category !== 'owner-check') return false;
  if (step.status === 'implemented') return Number(step.effort?.ownerHours ?? 0) > 0;
  return step.status !== 'verified' && step.status !== 'closed';
}

/** Why the PR waits for the owner, or null. Throws when the backlog cannot be read: the caller then holds the PR. */
export async function waitsForOwner(
  gh: GhRun,
  pr: Pick<ReviewPr, 'repo' | 'title' | 'body' | 'branch' | 'head' | 'base'>,
  /** Whether it changes records alone, so that it may be the record of his answer. */
  records = false,
): Promise<string | null> {
  const say = (what: string) => `waits for the owner's answer: ${what}`;
  if (MARK.test(pr.body)) return say('its own text says so');
  const read = async (repo: string, id: string, ref?: string): Promise<Step | null> => {
    const path = `repos/voidbrain/${repo}/contents/docs/work/tasks/${id}.json${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`;
    try {
      return JSON.parse(await gh(['api', '-H', 'Accept: application/vnd.github.raw+json', path])) as Step;
    } catch (e) {
      if (/HTTP 404/.test(String((e as { stderr?: unknown }).stderr ?? ''))) return null;
      throw e;
    }
  };
  const own = [...`${pr.branch} ${pr.title}`.matchAll(STEP)].map((m) => m[1]!.toUpperCase());
  for (const id of new Set(own)) {
    const main = await read(pr.repo, id, pr.base);
    const here = await read(pr.repo, id, pr.head);
    const step = (records ? here : null) ?? main ?? here;
    if (step && asksOwner(step)) return say(id);
    const needs = [main, here].flatMap((s) => (Array.isArray(s?.dependsOn) ? (s.dependsOn as unknown[]) : []));
    for (const need of new Set(needs)) {
      const [, other, needed] = DEPENDS.exec(String(need)) ?? [];
      if (!needed) continue;
      const elsewhere = other && other.toLowerCase() !== pr.repo ? other.toLowerCase() : null;
      const [first, then] = records ? [pr.head, pr.base] : [pr.base, pr.head];
      const his = elsewhere
        ? await read(elsewhere, needed)
        : ((await read(pr.repo, needed, first)) ?? (await read(pr.repo, needed, then)));
      if (his && asksOwner(his)) return say(String(need));
    }
  }
  return null;
}
