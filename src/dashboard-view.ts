/**
 * F-130-T01: framework-free feed parsing for the workspace dashboard. The Angular live feed (web/src/live-feed.ts)
 * maps the service's replies with these helpers and keeps unchanged values by identity, so a poll that changes
 * nothing changes no signal and touches no DOM (the live-view rule, docs/STYLE-GUIDE.md). live.js keeps its own copy
 * of mapStatus, toSortie and toApproval until its sections move (F-130-T02 to F-130-T12).
 */

/** A sortie as GET /api/sorties returns it (src/ledger.ts, SortieSummary). */
export interface FeedSortie {
  id: string;
  source: string;
  title: string;
  trust: string;
  status: string;
  created: string;
  closed: string | null;
  actions: number;
  waiting: number;
  patterns: string[];
  why: string;
  origin?: string;
  spent?: number;
  reply?: string;
  question?: { text: string; expires: string };
}

/** A pending approval as GET /api/approvals returns it (src/ledger.ts, Approval). */
export interface FeedApproval {
  id: string;
  card: {
    sortieId: string;
    actionId: string;
    tool: string;
    args: Record<string, unknown>;
    effect: string;
    pattern: string;
    reason: string;
    expires: string;
    sync?: { value: number; inputs: Record<string, unknown> };
    verdicts?: { seat: string; vote: string; reason: string; confidence?: number; shadow?: boolean }[];
  };
  expires: string;
  decision: string | null;
  created?: string;
  undo?: string | null;
}

export type SortieStatus = 'waiting' | 'active' | 'done' | 'failed' | 'stood-down';

export interface SortieRow {
  id: string;
  realId: string;
  title: string;
  pilot: 'misato' | 'owner';
  status: SortieStatus;
  trust: string;
  why: string;
  created: string;
  started: number;
  ended: number | null;
  actions: number;
  waiting: number;
  /** The pattern of each action the MAGI voted on: green, orange or blue. */
  patterns: readonly string[];
  /** F-130-T42: `telegram`, `terminal`, `page`, `brief` or `base:<id>`; and the last line of the reply. */
  origin?: string;
  /** B-405-T03: in dollars, when known. */
  spent?: number;
  reply?: string;
}

/** F-130-T49: the sortie the flow and the plan show, and who picked it: the page itself, a request just sent, or the owner. */
export interface SortiePick {
  readonly id: string | null;
  readonly by: 'page' | 'sent' | 'owner';
}

/**
 * F-130-T49 (live.js poll; owner 2026-11-05: by default the dashboard shows the real state): with nothing picked, the
 * sortie that runs, let go when it no longer does. After a request goes out (`before`: the sorties there were), its new
 * sortie. What the owner picked stays; what he let go stays so until the next request.
 */
export function nextPick(pick: SortiePick, sorties: readonly SortieRow[], before?: ReadonlySet<string>): SortiePick {
  if (before && !(pick.by === 'owner' && pick.id)) {
    const sent = sorties.find((s) => !before.has(s.realId) && (s.origin ?? 'page') === 'page');
    if (sent) return { id: sent.realId, by: 'sent' };
  }
  const active = sorties.filter((s) => s.status === 'active');
  if (pick.by !== 'page' || active.some((s) => s.realId === pick.id)) return pick;
  return { id: active[0]?.realId ?? null, by: 'page' };
}

export interface ApprovalRow {
  id: string;
  sortie: string;
  /** F-130-T05: the full sortie id, the action's arguments, its Sync Ratio and the MAGI votes, for the card. */
  sortieId: string;
  tool: string;
  args: Record<string, unknown>;
  effect: string;
  pattern: string;
  reason: string;
  expires: number;
  /** B-405: when NERV asked, and the tool that undoes the action (null: nothing does); undefined when not told. */
  created?: number;
  undo?: string | null;
  sync: { value: number; inputs: Record<string, unknown> } | null;
  verdicts: { seat: string; vote: string; reason: string; confidence?: number; shadow?: boolean }[];
}

export type HealthGlance = 'ok' | 'degraded' | 'issue' | 'unknown';

/** Same rule as live.js: an open sortie waits when it has a waiting card or an open question. */
export function mapStatus(s: Pick<FeedSortie, 'status' | 'waiting' | 'question'>): SortieStatus {
  if (s.status === 'open') return s.waiting || s.question ? 'waiting' : 'active';
  if (s.status === 'done') return 'done';
  if (s.status === 'failed') return 'failed';
  return 'stood-down';
}

/** The short sortie name the dashboard shows: S- and the first four characters of its id. */
export function shortId(id: string): string {
  return 'S-' + id.slice(0, 4).toUpperCase();
}

export function toSortie(s: FeedSortie): SortieRow {
  return {
    id: shortId(s.id),
    realId: s.id,
    title: s.title,
    pilot: s.source === 'misato' ? 'misato' : 'owner',
    status: mapStatus(s),
    trust: s.trust,
    why: s.why || '',
    created: s.created,
    started: Date.parse(s.created),
    ended: s.closed ? Date.parse(s.closed) : null,
    actions: s.actions,
    waiting: s.waiting,
    patterns: s.patterns,
    ...(s.origin ? { origin: s.origin } : {}),
    ...(s.spent ? { spent: s.spent } : {}),
    ...(s.reply ? { reply: s.reply } : {}),
  };
}

export function toApproval(a: FeedApproval): ApprovalRow {
  const c = a.card;
  return {
    id: a.id,
    sortie: shortId(c.sortieId),
    sortieId: c.sortieId,
    tool: c.tool,
    args: c.args,
    effect: c.effect,
    pattern: c.pattern,
    reason: c.reason,
    expires: Date.parse(c.expires),
    ...(a.created ? { created: Date.parse(a.created) } : {}),
    ...(a.undo === undefined ? {} : { undo: a.undo }),
    sync: c.sync ?? null,
    verdicts: c.verdicts ?? [],
  };
}

/** Same rule as live.js renderQuestions: a process down is an issue, a degraded check is degraded. */
export function healthGlance(doctor: unknown): HealthGlance {
  if (!doctor || typeof doctor !== 'object') return 'unknown';
  const d = doctor as { processes?: { nervous?: boolean; brainAlive?: boolean }; degraded?: unknown[] };
  const p = d.processes ?? {};
  if (!p.nervous || p.brainAlive === false) return 'issue';
  return Array.isArray(d.degraded) && d.degraded.length > 0 ? 'degraded' : 'ok';
}

const WORSE = ['ok', 'degraded', 'issue'];
/**
 * F-267-T03: whether a doctor's answer is only NERV's own update at work. From its stop on (`off`) its processes stop and start, so an answer
 * worse than the one before (or than none) says nothing until the update ended. What was wrong before stays shown.
 */
export function onlyTheUpdate(off: boolean, before: HealthGlance, doctor: unknown): boolean {
  return off && WORSE.indexOf(healthGlance(doctor)) > Math.max(0, WORSE.indexOf(before));
}

/** Structural equality for JSON values: what a poll returns. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((v, i) => sameValue(v, other[i]));
  }
  const ka = Object.keys(a),
    kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every(
      (k) => Object.hasOwn(b, k) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

/**
 * Keyed merge: each row of `next` that equals the row with the same key in `prev` is replaced by that previous
 * object, and when nothing was added, removed, moved or changed the previous list itself is returned. A signal set
 * with the result and `equal: Object.is` then does not notify, and `@for (…; track key)` keeps every row's DOM.
 */
export function keyed<T>(prev: readonly T[], next: readonly T[], key: (row: T) => string): readonly T[] {
  const before = new Map(prev.map((row) => [key(row), row]));
  let same = prev.length === next.length;
  const merged = next.map((row, i) => {
    const old = before.get(key(row));
    const kept = old !== undefined && sameValue(old, row) ? old : row;
    if (kept !== prev[i]) same = false;
    return kept;
  });
  return same ? prev : merged;
}

/** The longest notification the stream may leave unfinished, as in live.js. */
export const STREAM_BOUND = 8192;

/** B-300-T02: the pages a stream refresh can name; the doctor is named only when every page is. B-427: `trace` is the
 * open sorties' new events (no page of its own: the feed reads their events). */
export const DASHBOARD_PARTS = ['sorties', 'approvals', 'history', 'doctor', 'trace'] as const;
export type DashboardPart = (typeof DASHBOARD_PARTS)[number];

/** The parts one refresh's `data` names; an older server's `{}`, an unknown part or malformed data mean every part. */
function refreshParts(data: string | undefined): readonly DashboardPart[] {
  try {
    const parts = (JSON.parse(data ?? '') as { parts?: unknown } | null)?.parts;
    if (Array.isArray(parts) && parts.length && parts.every((p) => (DASHBOARD_PARTS as readonly unknown[]).includes(p)))
      return parts as DashboardPart[];
  } catch {
    /* malformed: every part */
  }
  return DASHBOARD_PARTS;
}

/**
 * Reads one chunk of GET /api/dashboard/stream: server-sent messages separated by a blank line. Returns what is
 * still unfinished and the union of the parts every `refresh` event named (none: no refresh). The stream only says
 * what changed; the feed then re-reads those pages, so a missed message costs one poll, never a wrong state.
 * F-267-T03: `updater` when an `updater` event came: NERV's own update began, moved a step or ended.
 * F-185-T21: `queues` when a `queues` event came: a queue started or ended a job, waits, or waits for something else.
 */
export function readStream(
  pending: string,
  chunk: string,
): { pending: string; parts: DashboardPart[]; updater?: true; queues?: true } {
  let rest = pending + chunk,
    end: number;
  const parts = new Set<DashboardPart>();
  let updater = false,
    queues = false;
  while ((end = rest.indexOf('\n\n')) >= 0) {
    const lines = rest.slice(0, end).split('\n');
    if (lines.includes('event: refresh'))
      for (const p of refreshParts(lines.find((l) => l.startsWith('data: '))?.slice(6))) parts.add(p);
    if (lines.includes('event: updater')) updater = true;
    if (lines.includes('event: queues')) queues = true;
    rest = rest.slice(end + 2);
  }
  if (rest.length > STREAM_BOUND) throw new Error('Dashboard notification exceeds bound.');
  return { pending: rest, parts: [...parts], ...(updater ? { updater } : {}), ...(queues ? { queues } : {}) };
}
