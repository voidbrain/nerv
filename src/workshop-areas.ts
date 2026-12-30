/**
 * F-164-T25: the Workshop's areas panel, pure parts. The coordinator serves the areas in the solution area order
 * (`solution_areas`, coordinator:F-035-T02) and each work-graph node's `pinned` and `placement`
 * (coordinator:F-035-T06); NERV reads them, lists the Now lane and numbers the picked area's nodes. No framework, no I/O.
 */
import { isOwnersStep } from './live-index.ts';
import { toVerify } from './step-state.ts';
import { refLabel, repoMark, type RepoName } from './workshop-cards.ts';
import { readUpdatedErrors, unreadCountCell, type UnreadCell } from './workshop-health.ts';

export interface WorkshopArea {
  rank: number;
  /** "repo:area". */
  ref: string;
  repo: string;
  id: string;
  /** The project's title; the id when the area is not in the project's list. */
  title: string;
  known: boolean;
  done: number;
  /** F-166-T34: steps implemented and waiting for verification (coordinator:B-021); 0 from an older index. */
  implemented: number;
  open: number;
  hoursLeft: number;
  /** F-245-T09: why the index's last read of this area's project failed (`updated[].error`, at most 200 characters). */
  readError?: string;
}

export type LiveIndexAreasView =
  | { state: 'ready'; areas: WorkshopArea[]; problems: string[]; readErrors?: Record<string, string> }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const AREA_REF = /^[a-z][a-z0-9-]*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** A `solution_areas` answer read in its contract shape: areas in rank order and the problems it names. */
export function readSolutionAreasAnswer(value: unknown): {
  areas: WorkshopArea[];
  problems: string[];
  readErrors?: Record<string, string>;
} {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || !Array.isArray(a.items)) throw new Error('the live index sent no area list');
  if (a.problems !== undefined && !Array.isArray(a.problems)) throw new Error('the live index sent malformed problems');
  const errors = readUpdatedErrors(a.updated);
  const areas = a.items.slice(0, 200).map((raw) => {
    const item = raw as Record<string, unknown>;
    if (!item || typeof item.ref !== 'string' || !AREA_REF.test(item.ref))
      throw new Error('the live index sent a malformed area');
    const [repo, id] = item.ref.split(':') as [string, string];
    const readError = errors.get(repo);
    return {
      rank: count(item.rank),
      ref: item.ref,
      repo,
      id,
      title: typeof item.title === 'string' && item.title ? item.title.slice(0, 120) : id,
      known: item.known === true,
      done: count(item.done),
      implemented: count(item.implemented),
      open: count(item.open),
      hoursLeft: count(item.hoursLeft),
      ...(readError ? { readError } : {}),
    };
  });
  areas.sort((x, y) => x.rank - y.rank);
  const problems = ((a.problems as unknown[] | undefined) ?? [])
    .filter((p): p is string => typeof p === 'string')
    .slice(0, 50)
    .map((p) => p.slice(0, 300));
  return { areas, problems, ...(errors.size ? { readErrors: Object.fromEntries(errors) } : {}) };
}

/** F-245-T09: every project's read error from a `solution_areas` view, from `readErrors` and each area row. */
export function areaReadErrors(view: Extract<LiveIndexAreasView, { state: 'ready' }>): Map<string, string> {
  const out = new Map<string, string>(Object.entries(view.readErrors ?? {}));
  for (const a of view.areas) if (a.readError && !out.has(a.repo)) out.set(a.repo, a.readError);
  return out;
}

/** F-245-T09: one Areas table row per project whose last read failed and that has no area rows at all. */
export function unreadAreaRows(
  view: Extract<LiveIndexAreasView, { state: 'ready' }>,
  projectName: (repo: string) => string,
  cannotRead: string,
): { id: string; cells: Record<string, UnreadCell> }[] {
  const have = new Set(view.areas.map((a) => a.repo));
  return [...areaReadErrors(view)]
    .filter(([repo]) => !have.has(repo))
    .map(([repo, readError]) => {
      const unread = unreadCountCell(null, readError, cannotRead);
      return {
        id: `unread:${repo}`,
        cells: {
          order: '',
          macro: '',
          project: projectName(repo),
          area: unread,
          done: unread,
          percent: unread,
          hours: unread,
          start: '–',
          end: '–',
          open: '–',
        },
      };
    });
}

export interface NowNode {
  id: string;
  repo: string;
  title: string;
  area: string;
  pinned: boolean;
  placement: number | null;
  state?: string;
  status?: string;
}

/**
 * B-650: a step as the side column names it (owner 2026-12-30): its project's icon ('' when it has none) and name, its
 * area by the title in the areas list (the area's ID when the list has none) and its title; its reference only when it has no title.
 */
export function namedStep(
  node: { id: string; repo: string; area: string; title: string },
  repos: readonly RepoName[],
  areas: readonly Pick<WorkshopArea, 'repo' | 'id' | 'title'>[],
): { icon: string; project: string; area: string; title: string } {
  const { mark, name } = repoMark(repos, node.repo);
  return {
    icon: mark === name ? '' : mark,
    project: name,
    area: areas.find((a) => a.repo === node.repo && a.id === node.area)?.title ?? node.area,
    title: node.title || refLabel(repos, node.id),
  };
}

/**
 * The Now lane: pinned nodes in placement order. B-223: a step that only waits
 * to be verified is not active work, so it leaves the lane. B-284: nor is a done one, so Now counts open steps only.
 */
export function nowLane<T extends NowNode>(nodes: readonly T[]): T[] {
  return nodes
    .filter((n) => n.pinned && n.state !== 'done' && !toVerify({ state: n.state ?? '', status: n.status }))
    .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id));
}

/**
 * F-164-T66: the Done section: the steps closed or implemented on `today` or the 6 days before (the index's 7 days,
 * coordinator:F-033-T29), newest first; an implemented one waits to be verified.
 */
export function doneLane<
  T extends { id: string; kind: string; status: string; implementedOn: string | null; closedOn: string | null },
>(nodes: readonly T[], today: string): (T & { day: string; verify: boolean })[] {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  return nodes
    .filter((n) => n.kind === 'step')
    .map((n) => {
      const verify = n.status.toLowerCase() === 'implemented';
      return { ...n, day: (verify ? n.implementedOn : n.closedOn) ?? '', verify };
    })
    .filter((n) => n.day >= since && n.day <= today)
    .sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id));
}

/**
 * F-164-T36: each node's place inside its picked area ("repo:area"), in queue order (nodes the order does not name
 * follow by ID, as the cards do); empty without an area. The card keeps its number in the whole queue beside it.
 * B-208-T01: each place carries its area's count too (`of`), so the card reads "1/13".
 */
export function areaPositions(
  order: readonly string[],
  nodes: readonly { id: string; repo: string; area: string }[],
  areaRefs: readonly string[],
): Map<string, { n: number; of: number }> {
  const pos = new Map(order.map((id, i) => [id, i]));
  const out = new Map<string, { n: number; of: number }>();
  // F-164-T39: with several areas picked, each card keeps its place in its own area.
  for (const ref of areaRefs) {
    const mine = nodes.filter((n) => `${n.repo}:${n.area}` === ref);
    mine.sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id));
    mine.forEach((n, i) => out.set(n.id, { n: i + 1, of: mine.length }));
  }
  return out;
}

/**
 * F-164-T39 (owner 2026-12-04): a click picks one area, and the same click on the only picked area clears the pick;
 * with Shift (`add`) the area joins the pick or leaves it.
 */
export function pickAreas(current: readonly string[], picked: string | readonly string[], add: boolean): string[] {
  // an area several projects share is one card: its parts are picked and left together
  const refs = [picked].flat();
  const all = refs.every((r) => current.includes(r));
  if (add) return all ? current.filter((r) => !refs.includes(r)) : [...new Set([...current, ...refs])];
  return all && current.length === refs.length ? [] : refs;
}

/** An area as the panel shows it: one card, whatever number of projects hold a part of it. */
export interface AreaCard extends WorkshopArea {
  refs: string[];
  repos: string[];
}

/** One card for the areas of several projects with the same ID and title: the totals, at the first one's place. */
export function joinSameAreas(areas: readonly WorkshopArea[]): AreaCard[] {
  const cards = new Map<string, AreaCard>();
  for (const a of areas) {
    const key = `${a.id}\n${a.title}`;
    const card = cards.get(key);
    if (!card) {
      cards.set(key, { ...a, refs: [a.ref], repos: [a.repo] });
      continue;
    }
    card.refs.push(a.ref);
    card.repos.push(a.repo);
    card.known ||= a.known;
    if (a.readError && !card.readError) card.readError = a.readError;
    for (const k of ['done', 'implemented', 'open', 'hoursLeft'] as const) card[k] += a[k];
  }
  return [...cards.values()];
}

/** Counts open steps in the current view per area ("repo:area"); null when the view is not subsetted. */
export function areaHereCounts<
  T extends {
    repo: string;
    area: string;
    state: string;
    ownerKind?: string | null;
    category?: string | null;
    lane?: string | null;
    agentHours?: number | null;
    ownerHours?: number | null;
  },
>(
  nodes: readonly T[],
  opts: { todo: boolean; found: ReadonlySet<string> | null; matches: (node: T, found: ReadonlySet<string>) => boolean },
): Map<string, number> | null {
  if (!opts.todo && !opts.found) return null;
  const counts = new Map<string, number>();
  for (const n of nodes) {
    if (n.state === 'done') continue;
    if (opts.todo && !isOwnersStep(n)) continue;
    if (opts.found && !opts.matches(n, opts.found)) continue;
    const ref = `${n.repo}:${n.area}`;
    counts.set(ref, (counts.get(ref) ?? 0) + 1);
  }
  return counts;
}

/** Splits areas into active (open > 0) and finished (open === 0), keeping rank order in both groups. */
export function splitFinishedAreas<A extends WorkshopArea>(areas: readonly A[]): { active: A[]; finished: A[] } {
  const active: A[] = [];
  const finished: A[] = [];
  for (const a of areas) (a.open > 0 ? active : finished).push(a);
  return { active, finished };
}
