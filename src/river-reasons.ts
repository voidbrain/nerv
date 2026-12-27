/**
 * F-238-T11 (the owner, 2026-12-22: "show on each line its one on hover", "will be not legend but motivation"): why each
 * line of the River is there, in one or two plain sentences, from what NERV knows. What it does not know is null, and
 * 🧱 Bricks then says that no reason is given: never a guess.
 * No Node import: the River uses it.
 */
import type { RiverPlanBatch } from './batch-river.ts';
import { redactOutput } from './coding-job-output.ts';
import type { BoardLander } from './landing-board.ts';

export interface ReasonWords {
  /** "one|many" pairs of steps. */
  rvWhyWaits: string;
  /** As rvWhyWaits, for a step in no batch. */
  rvWhyStepWaits: string;
  rvWhyNeeds: string;
  /** "one|many" more. */
  rvWhyMore: string;
  rvWhyStarts: string;
  rvWhyStartsAt: string;
  rvWhyHeld: string;
  rvWhyFailed: string;
  rvWhySentBack: string;
  rvWhyMoved: string;
  rvWhyInTrain: string;
  rvWhyCarries: string;
  rvNoteWaits: string;
  rvNoteThrough: string;
  /** "one|many" others. */
  rvNoteOthers: string;
}

/** The longest reason, and how many of several are named before "+ N more". */
const LONGEST = 200;
const NAMED = 2;

/** One plain line: a review's or a queue's words may hold line breaks, or a secret. */
export function reasonLine(text: string | null | undefined): string | null {
  const line = redactOutput(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line || null;
}

const fill = (words: string, values: Readonly<Record<string, string>>) =>
  words.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all);

function several(parts: readonly string[], words: ReasonWords, separator: string, named = NAMED): string {
  const more = parts.length - named;
  const [one, many] = words.rvWhyMore.split('|') as [string, string];
  return [
    parts.slice(0, named).join(separator),
    ...(more > 0 ? [fill(more === 1 ? one : many, { n: String(more) })] : []),
  ].join(' ');
}

/** What the tip's two lines hold in a wide font too (Linux, a phone), and the shortest cut title still worth reading. */
const TWO_LINES = 84;
const SHORTEST_TITLE = 12;

/**
 * Why a batch (or, with no label, a step in no batch) waits on each other batch, by its id: one pair of steps with as much of its title as fits, or as many
 * pairs by their IDs as fit whole, at least one, and the rest counted.
 */
export function needReasons(
  b: Pick<RiverPlanBatch, 'needs'>,
  label: string | null,
  of: (step: string) => { readonly id: string; readonly title: string },
  words: ReasonWords,
): Record<string, string> {
  const pairs = new Map<string, { said: string; title: string }[]>();
  for (const n of b.needs) {
    const needed = of(n.needs);
    const said = fill(words.rvWhyNeeds, { step: of(n.step).id, needs: needed.id });
    pairs.set(n.batch, [...(pairs.get(n.batch) ?? []), { said, title: needed.title }]);
  }
  const [one, many] = (label === null ? words.rvWhyStepWaits : words.rvWhyWaits).split('|') as [string, string];
  return Object.fromEntries(
    [...pairs].map(([batch, on]) => {
      const { said, title } = on[0]!;
      const waits = (why: string) => fill(on.length > 1 ? many : one, { batch: label ?? '', why });
      if (on.length > 1) {
        const pairsNamed = (n: number) =>
          waits(
            several(
              on.map((p) => p.said),
              words,
              '; ',
              n,
            ),
          );
        const two = pairsNamed(NAMED);
        return [batch, reasonLine(two.length > TWO_LINES ? pairsNamed(1) : two)!];
      }
      const room = TWO_LINES - waits(`${said} ()`).length;
      const short = title.length > room ? `${title.slice(0, Math.max(0, room - 1)).trimEnd()}…` : title;
      const fits = title.length <= room || room >= SHORTEST_TITLE;
      return [batch, reasonLine(waits(said + (title && fits ? ` (${short})` : '')))!];
    }),
  );
}

/** When a batch starts: after the one before it in its queue (`time`: when that ends), or what holds the queue. */
export function startReason(
  before: string,
  { hold, time }: { hold: string | null; time: string | null },
  words: ReasonWords,
): string {
  const why = hold
    ? fill(words.rvWhyHeld, { batch: before, why: hold })
    : fill(time ? words.rvWhyStartsAt : words.rvWhyStarts, { batch: before, time: time ?? '' });
  return reasonLine(why)!;
}

/** Why work goes back: the checks a PR failed on in its train, what a review found first, why a step was skipped. */
export function backReason(
  kind: 'failed' | 'sent-back' | 'moved',
  what: string,
  why: string | readonly string[] | null | undefined,
  words: ReasonWords,
): string | null {
  const line = reasonLine(typeof why === 'string' ? why : why?.length ? several(why, words, ', ') : null);
  const said = { failed: words.rvWhyFailed, 'sent-back': words.rvWhySentBack, moved: words.rvWhyMoved }[kind];
  return line && reasonLine(fill(said, { what, why: line }));
}

/** F-238-T12: a train's failed checks, each with the test that failed when its log names one. */
export function failedWhy(checks: readonly { name: string; test?: string }[], words: ReasonWords): string | null {
  const said = checks.map((c) => (c.test ? `${c.name}, ${c.test}` : c.name));
  return said.length ? several(said, words, checks.some((c) => c.test) ? '; ' : ', ') : null;
}

/** Which PRs a lander has from each queue and what each waits for, and what its next train carries or waits for. */
export function landerReasons(
  l: BoardLander,
  words: ReasonWords,
): { queues: Map<number, string>; train: string | null } {
  const said = new Map(l.waiting.map((w) => [w.number, `#${w.number}: ${w.why}`]));
  for (const x of l.trains)
    for (const n of x.members) said.set(n, fill(words.rvWhyInTrain, { pr: `#${n}`, n: String(x.number) }));
  const next = l.trains[0];
  return {
    queues: new Map(
      l.queues.flatMap((q) => {
        const prs = [...l.queuesOf].flatMap(([n, from]) => (from.includes(q) && said.has(n) ? [said.get(n)!] : []));
        return prs.length ? [[q, reasonLine(several(prs, words, ' · '))!] as const] : [];
      }),
    ),
    train: next
      ? reasonLine(
          fill(words.rvWhyCarries, { n: String(next.number), prs: next.members.map((n) => `#${n}`).join(', ') }),
        )
      : reasonLine(l.noTrainReason),
  };
}

type Waiting = Pick<RiverPlanBatch, 'id' | 'queue' | 'round' | 'dependsOn'>;
interface Edge {
  readonly from: string;
  readonly to: string;
}

/**
 * F-238-T13: the waits with no line of their own, each with the batch it is said through: by the rule 🧱 Bricks draws by
 * (`impliedNeeds`, `throughNeeds`), a wait that follows from the order of a queue or from other waits has none.
 */
export function waitsThrough(plan: readonly Waiting[]): (to: string, from: string) => string | null {
  const last = new Map<number, string>();
  const follows: Edge[] = [];
  for (const b of [...plan].sort((a, z) => a.round - z.round)) {
    const before = last.get(b.queue);
    if (before !== undefined) follows.push({ from: before, to: b.id });
    last.set(b.queue, b.id);
  }
  const has = (edges: readonly Edge[], from: string, to: string) => edges.some((l) => l.from === from && l.to === to);
  const before = (edges: readonly Edge[], id: string) => {
    const seen = new Set([id]);
    for (const at of seen) for (const l of edges) if (l.to === at) seen.add(l.from);
    return seen;
  };
  let edges: Edge[] = plan.flatMap((b) =>
    b.dependsOn.filter((from) => !has(follows, from, b.id)).map((from) => ({ from, to: b.id })),
  );
  for (const need of edges) {
    const rest = edges.filter((l) => l !== need);
    if (before([...rest, ...follows], need.to).has(need.from)) edges = rest;
  }
  const lines = [...edges, ...follows];
  return (to, from) =>
    has(lines, from, to) ? null : (lines.find((l) => l.to === to && before(lines, l.from).has(from))?.from ?? null);
}

/**
 * What a card says it waits on in other queues: "waits on Q-02·1; Q-03·1 through Q-01·3". With the lines drawn
 * (`through`, from `waitsThrough`), those with a line first, then the ones that follow from another batch, with that batch;
 * what two lines of the card do not hold is counted: "+ 3 others through Q-01·3"; `whole`: none is (F-238-T14).
 */
export function waitsNote(
  id: string,
  plan: readonly Waiting[],
  label: (id: string) => string,
  words: ReasonWords,
  through: ((to: string, from: string) => string | null) | null,
  whole = false,
): string | null {
  const byId = new Map(plan.map((b) => [b.id, b]));
  const b = byId.get(id)!;
  const on = b.dependsOn.filter((d) => byId.has(d) && byId.get(d)!.queue !== b.queue);
  if (!on.length) return null;
  const groups = new Map<string | null, string[]>();
  for (const d of on) {
    const by = through?.(id, d) ?? null;
    groups.set(by, [...(groups.get(by) ?? []), d]);
  }
  const parts = [...groups].sort(([a], [z]) => Number(a !== null) - Number(z !== null));
  const [other, others] = words.rvNoteOthers.split('|') as [string, string];
  const more = (n: number) => (n ? ` ${fill(n === 1 ? other : others, { n: String(n) })}` : '');
  /** The first groups with so many of their batches named; all others counted. */
  const say = (named: readonly number[]) => {
    const rest = parts.slice(named.length).reduce((sum, [, those]) => sum + those.length, 0);
    const own = named.length === 1 && parts[0]![0] === null;
    const said = named.map((n, i) => {
      const [by, those] = parts[i]!;
      const batches = those.slice(0, n).map(label).join(', ') + more(those.length - n + (own ? rest : 0));
      return by === null ? batches : fill(words.rvNoteThrough, { batches, through: label(by) });
    });
    return fill(words.rvNoteWaits, { batches: said.join('; ') + (own || !rest ? '' : `;${more(rest)}`) });
  };
  let note = say(parts.map(([, those]) => those.length));
  if (!through || whole) return note;
  // Fewer names first, then fewer groups, so that "through" is never what is cut off.
  for (let kept = parts.length; kept > 0; kept--) {
    const named = parts.slice(0, kept).map(([, those]) => those.length);
    for (;;) {
      note = say(named);
      if (onTwoLines(note)) return note;
      const most = Math.max(...named);
      if (most === 1) break;
      named[named.lastIndexOf(most)] = most - 1;
    }
  }
  return note;
}

/** B-529-T01: the parts of a band's note joined with " · ", a text said twice (the queue health's wait and the batch note) once. */
export function joinNote(parts: readonly string[]): string {
  return parts.filter((p, i) => parts.indexOf(p) === i).join(' · ');
}

/** The characters one line of a card holds in a wide font. */
const CARD_LINE = 26;

function onTwoLines(text: string): boolean {
  let lines = 1;
  let used = 0;
  for (const word of text.split(' ')) {
    if (used && used + 1 + word.length > CARD_LINE) {
      lines++;
      used = word.length;
    } else used += (used ? 1 : 0) + word.length;
  }
  return lines <= 2;
}
