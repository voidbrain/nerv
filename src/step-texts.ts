/**
 * F-192-T04, F-258-T10: step files of a project as GitHub has them at a branch or commit, and how many steps have other
 * hours than on the branch they go to. The two versions of a step are compared as data. Plain TypeScript.
 */
import type { GhRun } from './released-prerequisites.ts';

const OWNER = 'voidbrain';
/** Files asked for in one question. */
const AT_ONCE = 80;
const STEP = /^docs\/work\/tasks\/([^/]+)\.json$/;
export const isStep = (file: string): boolean => STEP.test(file);
/** A pull request may change the hours of so many steps and still be records. */
export const MOST_NEW_HOURS = 5;
/** Every field of a step's effort that holds hours (`hourKeys` of tools/work-items.mjs). */
const HOURS = ['agentHours', 'ownerHours', 'baselineAgentHours', 'estimateAgentHours', 'actualAgentHours'] as const;

/** The text of each step file, in the order asked; null: it is not there. Throws when GitHub does not give one. */
export async function stepTexts(
  gh: GhRun,
  repo: string,
  files: readonly { ref: string; id: string }[],
): Promise<(string | null)[]> {
  const read: (string | null)[] = [];
  for (let i = 0; i < files.length; i += AT_ONCE) {
    const some = files.slice(i, i + AT_ONCE);
    const asked = some.map(
      ({ ref, id }, n) =>
        `f${n}: object(expression: ${JSON.stringify(`${ref}:docs/work/tasks/${id}.json`)}) { ... on Blob { text } }`,
    );
    const query = `query { repository(owner: "${OWNER}", name: ${JSON.stringify(repo)}) { ${asked.join(' ')} } }`;
    const said = JSON.parse(await gh(['api', 'graphql', '-f', `query=${query}`])) as {
      data?: { repository?: Record<string, { text?: string | null } | null | undefined> };
    };
    for (const n of some.keys()) {
      const kept = said.data?.repository?.[`f${n}`];
      if (kept === undefined || (kept && typeof kept.text !== 'string')) throw new Error('GitHub did not give a step');
      read.push(kept && kept.text!);
    }
  }
  return read;
}

/** A step on the branch it goes to and as the pull request has it; null: it is not there. */
export interface StepPair {
  before: string | null;
  after: string | null;
}

function read(text: string): { status: unknown; hours: unknown[] } | null {
  try {
    const step = JSON.parse(text) as { status?: unknown; effort?: Record<string, unknown> } | null;
    if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
    return { status: step.status, hours: HOURS.map((h) => step.effort?.[h]) };
  } catch {
    return null;
  }
}

/**
 * The steps whose hours a pull request changes. A new step has its first hours; a step that closes with none left for an
 * agent, its other hours as they were, is a closing. What cannot be read counts.
 */
export function hoursChanged(steps: readonly StepPair[]): number {
  return steps.filter(({ before, after }) => {
    if (before === null) return false;
    const was = read(before);
    if (!was) return after !== before;
    // One that goes takes the hours still left with it.
    if (after === null) return !!was.hours[0] || !!was.hours[1];
    const now = read(after);
    if (!now) return true;
    const changed = HOURS.filter((_, i) => JSON.stringify(now.hours[i]) !== JSON.stringify(was.hours[i]));
    if (!changed.length) return false;
    const closes = now.status === 'closed' && was.status !== 'closed';
    return !(closes && now.hours[0] === 0 && changed.length === 1 && changed[0] === 'agentHours');
  }).length;
}

/** How many steps have other hours than on `base`; `files` are those a pull request changes, one that moved with its old name. */
export async function newHours(
  gh: GhRun,
  at: { repo: string; base: string; head: string },
  files: readonly (readonly [name: string, before?: string])[],
): Promise<number> {
  const steps = files.flatMap(([name, before = name]) => {
    const [now, was] = [STEP.exec(name)?.[1], STEP.exec(before)?.[1]];
    return now || was ? [{ now, was }] : [];
  });
  if (steps.length <= MOST_NEW_HOURS) return 0;
  const ask = (ref: string, side: 'now' | 'was') => {
    const named = steps.map((s) => (s[side] ? { ref, id: s[side] } : null));
    return stepTexts(
      gh,
      at.repo,
      named.filter((s) => s !== null),
    ).then((texts) => {
      const left = [...texts];
      return named.map((s) => (s ? left.shift()! : null));
    });
  };
  const [before, after] = [await ask(at.base, 'was'), await ask(at.head, 'now')];
  return hoursChanged(steps.map((_, i) => ({ before: before[i]!, after: after[i]! })));
}
