/**
 * F-192-T04: whether a pull request waits for the owner's answer. A model's approval never stands in for it. The backlog
 * of its project says so (its step is the owner's, or depends on a step of his that is still open; or a file it changes
 * would answer, close or remove such a step) or a line in its own text: `Waits for the owner: …`. An owner step that
 * comes after the merge depends on this one, so it holds nothing. The main branch decides: a PR's own copy of the backlog
 * can add such a step, never answer or remove one, a PR of records alone neither. His answer is his card on the commit
 * (src/review-gate.ts). Plain TypeScript.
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

const FILE = /^docs\/work\/tasks\/([BF]-\d{3,}-T\d{2,})\.json$/;
/** Files asked for in one question. */
const AT_ONCE = 40;

/** The first step of his, open on the main branch, that asks him nothing any more once these files are merged; or null. */
async function answered(
  gh: GhRun,
  { repo, head, base }: Pick<ReviewPr, 'repo' | 'head' | 'base'>,
  files: readonly string[],
): Promise<string | null> {
  const ids = [...new Set(files.flatMap((f) => FILE.exec(f)?.[1] ?? []))];
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    const some = ids.slice(i, i + AT_ONCE);
    const file = (key: string, ref: string, id: string) =>
      `${key}: object(expression: ${JSON.stringify(`${ref}:docs/work/tasks/${id}.json`)}) { ... on Blob { text } }`;
    const asked = some.flatMap((id, n) => [file(`m${n}`, base, id), file(`h${n}`, head, id)]);
    const query = `query { repository(owner: "voidbrain", name: ${JSON.stringify(repo)}) { ${asked.join(' ')} } }`;
    const said = JSON.parse(await gh(['api', 'graphql', '-f', `query=${query}`])) as {
      data?: { repository?: Record<string, { text?: string | null } | null | undefined> };
    };
    const read = (key: string): Step | null => {
      const kept = said.data?.repository?.[key];
      if (kept === undefined || (kept && typeof kept.text !== 'string')) throw new Error('GitHub did not give a step');
      if (!kept) return null;
      try {
        return JSON.parse(kept.text!) as Step;
      } catch {
        return null; // no step can be read there
      }
    };
    for (const [n, id] of some.entries()) {
      const [main, here] = [read(`m${n}`), read(`h${n}`)];
      if (main && asksOwner(main) && !(here && asksOwner(here))) return id;
    }
  }
  return null;
}

/** Why the PR waits for the owner, or null. Throws when the backlog cannot be read: the caller then holds the PR. */
export async function waitsForOwner(
  gh: GhRun,
  pr: Pick<ReviewPr, 'repo' | 'title' | 'body' | 'branch' | 'head' | 'base'>,
  /** Every file it changes. */
  files: readonly string[],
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
    const step = main ?? here;
    if (step && asksOwner(step)) return say(id);
    const needs = [main, here].flatMap((s) => (Array.isArray(s?.dependsOn) ? (s.dependsOn as unknown[]) : []));
    for (const need of new Set(needs)) {
      const [, other, needed] = DEPENDS.exec(String(need)) ?? [];
      if (!needed) continue;
      const elsewhere = other && other.toLowerCase() !== pr.repo ? other.toLowerCase() : null;
      const his = elsewhere
        ? await read(elsewhere, needed)
        : ((await read(pr.repo, needed, pr.base)) ?? (await read(pr.repo, needed, pr.head)));
      if (his && asksOwner(his)) return say(String(need));
    }
  }
  const step = await answered(gh, pr, files);
  return step && say(step);
}
