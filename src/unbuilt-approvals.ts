/**
 * F-256-T16: an owner's yes with nothing behind it. A page of ideas or decisions, or the step that asked for the
 * decision, says "ok" with a date; if no step of any project carries it out, it is a finding from that day, or from
 * the day its own condition ("once X has landed") was met. Plain code, no model: it reads what the pages say in the
 * forms they use, and naming the step beside the yes, or saying there why nothing is to be built, clears it.
 */
import type { Found } from './keeper.ts';

export interface PlanStep {
  project: string;
  id: string;
  title: string;
  goal: string;
  status: string;
  category: string;
  /** Asks the owner for a decision. */
  decision: boolean;
  dependsOn: string[];
  /** The lines that say what is wanted and what was done. */
  lines: string[];
  /** The last day it names; empty when it names none. */
  last: string;
}
export interface PlanPage {
  project: string;
  path: string;
  text: string;
}

const CLOSED = ['implemented', 'verified', 'closed', 'done'];
const DAY = /\b20\d\d-\d\d-\d\d\b/g;
const daysOf = (text: string): string[] => text.match(DAY) ?? [];

/** A step file as this check reads it; null when it is none. */
export function planStep(project: string, value: unknown): PlanStep | null {
  const v = (value ?? {}) as Record<string, unknown>;
  if (typeof v.id !== 'string' || typeof v.status !== 'string') return null;
  const words = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
  const text = (x: unknown) => (typeof x === 'string' ? x : '');
  const effort = (v.effort ?? {}) as { ownerKind?: unknown };
  const lines = words(v.acceptance);
  return {
    project,
    id: v.id,
    title: text(v.title),
    goal: text(v.goal),
    status: v.status,
    category: text(v.category),
    decision: effort.ownerKind === 'decision',
    dependsOn: words(v.dependsOn),
    lines,
    last: daysOf(lines.join(' ')).sort().at(-1) ?? '',
  };
}

const ID = /\b(?:([a-z][a-z0-9-]*):)?([BF]-\d{3})(-T\d{2})?\b/g;
interface Named {
  project: string;
  record: string;
  step: string | null;
}
const namedIn = (text: string, project: string): Named[] =>
  [...text.matchAll(ID)].map((m) => ({ project: m[1] ?? project, record: m[2]!, step: m[3] ? m[2]! + m[3] : null }));

/** "once X has landed": the yes counts from then. */
const CONDITION =
  /\b(?:once|as soon as|after|when)\s+(?:step\s+)?((?:[a-z][a-z0-9-]*:)?[BF]-\d{3}(?:-T\d{2})?)(?:\s+(?:has|have|is|are|was))?(?:\s+(?:landed|lands|merged|closed|done|finished|released|out))?/i;
/** The owner's own words, or a word that says he agreed. */
const SAID_YES =
  /["“](?:[^"”\n]{0,40}\b)?(?:ok|okay|yes|sì|approved?|accept(?:ed)?|do it|build it)\b[^"”]{0,200}["”]|\*\*(?:yes|approved|accepted)\b|\b(?:owner|he)(?:\s+then)?\s+(?:approved|accepted|said yes)|\b(?:approved|accepted)\s+(?:by the owner|20\d\d-)/i;
const BY_OWNER = /\bowner\b|\banswered\b/i;
const DECISIONS = /\b(?:owner|decisions?|decided|answers?)\b/i;
/** Asked, recommended or still ahead: nobody agreed. */
const NOT_YET =
  /\b(?:awaiting|recommend(?:ed|ation)?:?\s*\**(?:yes|ok)|until the owner|if the owner|waits for the owner)\b/i;
/** The yes itself says that nothing is to be built. */
const NOTHING_TO_BUILD =
  /\bnothing (?:to build|is to be built|else to build)\b|\bkeep (?:it |the [\w -]{1,40} )?as an? idea\b|\bkept as (?:an? )?ideas?\b|\bno step (?:is )?needed\b/i;

interface Approval {
  /** What the yes is about, when the page gives it a name. */
  name: string | null;
  text: string;
  day: string;
}

const plain = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The yeses of a page, each with its day: its own, that of its heading, or the last one named before it. */
export function approvalsOf(text: string): Approval[] {
  const out: Approval[] = [];
  let heading = '';
  let headingDay = '';
  for (const block of text.split(/\n\s*\n|\n(?=\s*[-*] |\s*\d+\. |#|\|)/)) {
    const head = /^\s*#+ (.*)/.exec(block);
    if (head) {
      heading = head[1]!;
      headingDay = daysOf(heading)[0] ?? '';
    }
    if (!SAID_YES.test(block) || NOT_YET.test(block)) continue;
    if (!BY_OWNER.test(block) && !DECISIONS.test(heading)) continue;
    const at = SAID_YES.exec(block)!.index;
    const before = daysOf(block.slice(0, at + 40)).at(-1);
    const day = before ?? daysOf(block)[0] ?? headingDay;
    if (!day) continue;
    const name = /^\s*(?:[-*]|\d+\.)?\s*\*\*(?:\d+\.\s*)?([^*"“]{4,80}?):?\*\*:?/.exec(block)?.[1];
    // A list of decisions names what each is about; in answers to a plan's questions the bold words are a part of it.
    const naming =
      name && /\bdecisions?\b/i.test(heading) && !/\?$/.test(name) && !SAID_YES.test(name) && !BY_OWNER.test(name);
    out.push({ name: naming ? name.trim() : null, text: plain(block), day });
  }
  return out;
}

const isClosed = (s: PlanStep) => CLOSED.includes(s.status);
const PREPARES = /^(?:🧑\s*)?(?:owner|decide|decision|evaluat|design|research|feasib)/i;
/** Asks, looks or draws: it does not carry the yes out. */
const prepares = (s: PlanStep) =>
  s.decision || ['owner-check', 'evaluation', 'research'].includes(s.category) || PREPARES.test(s.title);

/** The pages that can hold a yes: ideas, decisions, proposals, designs, records, and the steps that asked for one. */
export const APPROVAL_PAGES = ['docs/ideas', 'docs/decisions', 'docs/proposals', 'docs/design', 'docs/work/records'];
const ON_ITS_PAGE = /docs\/(?:ideas|decisions|proposals|design)\/[\w./-]+\.md/;

/** What a project's pages and decisions agreed to and no step of any project carries out. */
export function unbuiltApprovals(project: string, pages: readonly PlanPage[], steps: readonly PlanStep[]): Found[] {
  const stepsOf = (n: Named, whole = true) =>
    steps.filter(
      (s) => s.project === n.project && (whole || !n.step ? s.id.startsWith(`${n.record}-`) : s.id === n.step),
    );
  const own = pages.filter((p) => p.project === project);
  // A decision that is written on its page is read there.
  const asked = steps
    .filter((s) => s.project === project && s.decision && isClosed(s) && !s.lines.some((l) => ON_ITS_PAGE.test(l)))
    .map((s) => ({ path: `docs/work/tasks/${s.id}.json`, text: s.lines.join('\n\n') }));
  return [...own, ...asked].flatMap(({ path, text }) => {
    const file = path.split('/').at(-1)!;
    const about = namedIn(`${file} ${text.slice(0, 1500)}`, project).filter((n) => n.project === project);
    const forgotten: { a: Approval; from: string }[] = [];
    let waiting = false;
    for (const a of approvalsOf(text)) {
      if (NOTHING_TO_BUILD.test(a.text)) continue;
      let from = a.day;
      let rest = a.text;
      const condition = CONDITION.exec(a.text)?.[1];
      if (condition) {
        const first = stepsOf(namedIn(condition, project)[0]!, false);
        // It still waits, or nobody can tell: then nothing on this page is late.
        if (!first.length || !first.every(isClosed)) {
          waiting = true;
          continue;
        }
        const met = first
          .map((s) => s.last)
          .sort()
          .at(-1)!;
        if (met > from) from = met;
        rest = a.text.replaceAll(condition, '');
      }
      /** Still in hand, or built since the yes. */
      const behind = (s: PlanStep) => !isClosed(s) || (!prepares(s) && (!s.last || s.last >= from));
      const byName = a.name?.toLowerCase();
      if (
        namedIn(rest, project).some((n) => stepsOf(n).some(behind)) ||
        (byName
          ? steps.some((s) => behind(s) && `${s.title} ${s.goal}`.toLowerCase().includes(byName))
          : about.some((n) => stepsOf(n).some(behind)) ||
            steps.some((s) => behind(s) && s.lines.some((l) => l.includes(file))))
      )
        continue;
      forgotten.push({ a, from });
    }
    const finding = ({ a, from }: (typeof forgotten)[number]): Found => ({
      subject: `${path} ${a.name ?? 'the page'}`,
      what:
        `${path}: agreed on ${a.day}${from > a.day ? `, its condition met on ${from}` : ''}, and no step carries it out: ` +
        `${(a.name ?? a.text).slice(0, 160)}`,
      clears: 'The step that builds it is named beside the yes, or the page says there is nothing to build.',
      since: `${from}T00:00:00.000Z`,
    });
    // The yeses of one plan are one finding: the one whose condition was met says the most.
    const plan = forgotten.filter((f) => !f.a.name);
    const told = plan.find((f) => f.from > f.a.day) ?? plan[0];
    return [...forgotten.filter((f) => f.a.name), ...(told && !waiting ? [told] : [])].map(finding);
  });
}
