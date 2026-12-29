/**
 * F-276-T02: who worked and who waited over a stretch of time, one lane per queue, per agent outside the queues and per
 * Antigravity job. Every time is one NERV recorded: a stretch with no record is "not known" (`unknown`), never idle and
 * never guessed. No prompt, output or secret is read: only the times, the names and the words of a reason.
 */
import type { DatabaseSync } from 'node:sqlite';
import { queueState, type QueueState, type QueueStateInput, type Words } from './queue-health.ts';

/** The longest stretch one answer covers. */
export const MAX_LANE_DAYS = 7;
const DAY = 24 * 3600_000;
const ANTIGRAVITY = /antigravity|agy/i;

/** A run of the coding job history, as the lanes read it. */
export interface LaneRun {
  runId: string;
  project: string;
  step: string | null;
  agent: string;
  model: string | null;
  queue: number | null;
  started: string;
  ended: string | null;
  result: string;
}
/** A record of an agent outside the queues (outside_agent_runs). */
export interface LaneAgent {
  name: string;
  step: string | null;
  since: string;
  heard: string;
  ended: string | null;
  how: string;
}
/** A queue's state when it changed, and why. */
export interface StateChange {
  queue: number;
  at: string;
  state: QueueState;
  reason: Words | null;
}

export interface LanePiece {
  project: string | null;
  step: string | null;
  agent: string;
  model: string | null;
  start: string;
  /** Null: open. */
  end: string | null;
  /** `running` while open; `lost`: the beat stopped; `next`: the same name went on to its next work. */
  result: string;
  /** An open piece: since when, and its last sign of life (null: NERV has none beyond its start). */
  open?: { since: string; lastSeen: string | null };
}
export interface LaneWait {
  state: Exclude<QueueState, 'running' | 'idle'>;
  start: string;
  end: string | null;
  reason: Words | null;
}
export interface Lane {
  id: string;
  kind: 'queue' | 'agent' | 'antigravity';
  label: string;
  pieces: LanePiece[];
  waits: LaneWait[];
  /** The parts of the stretch NERV has no record for. */
  unknown: { from: string; to: string }[];
}
export interface WorkLanes {
  from: string;
  to: string;
  lanes: Lane[];
}

export interface LaneInput {
  from: Date;
  to: Date;
  now: Date;
  runs: readonly LaneRun[];
  agents: readonly LaneAgent[];
  /** Per queue, in any order: the newest change before `from` and every change up to `to`. */
  changes: readonly StateChange[];
}

type Span = [number, number];
const ms = (iso: string) => Date.parse(iso);
const iso = (t: number) => new Date(t).toISOString();

/** What `from` and `to` of a request say, or the reason it is refused. */
export function laneStretch(params: URLSearchParams, now: Date): { from: Date; to: Date } {
  for (const k of params.keys())
    if (k !== 'from' && k !== 'to') throw new Error('Unknown lanes query: from and to only.');
  const at = (k: string) => {
    const v = params.get(k);
    if (v === null) return null;
    const t = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
    if (Number.isNaN(t)) throw new Error(`${k} is a time such as 2026-12-28T09:00:00Z.`);
    return t;
  };
  const to = at('to') ?? now.getTime();
  const from = at('from') ?? to - DAY;
  if (from >= to) throw new Error('from is before to.');
  if (to - from > MAX_LANE_DAYS * DAY) throw new Error(`A stretch is at most ${MAX_LANE_DAYS} days.`);
  return { from: new Date(from), to: new Date(to) };
}

/** The lanes of a stretch: a pure function of the rows. A time NERV did not record is absent, never filled in. */
export function workLanes(input: LaneInput): WorkLanes {
  const from = input.from.getTime();
  const to = input.to.getTime();
  // Nothing after `now` is known.
  const known = Math.min(to, input.now.getTime());
  const overlaps = (start: number, end: number | null) => start < to && (end ?? Infinity) > from;
  const lanes = new Map<string, { lane: Lane; spans: Span[] }>();
  const laneOf = (id: string, kind: Lane['kind'], label: string) => {
    let l = lanes.get(id);
    if (!l) lanes.set(id, (l = { lane: { id, kind, label, pieces: [], waits: [], unknown: [] }, spans: [] }));
    return l;
  };
  const piece = (id: string, kind: Lane['kind'], label: string, p: LanePiece, lastSeen: string | null) => {
    const start = ms(p.start);
    const end = p.end === null ? null : ms(p.end);
    if (!overlaps(start, end)) return;
    const l = laneOf(id, kind, label);
    l.lane.pieces.push(p.end === null ? { ...p, open: { since: p.start, lastSeen } } : p);
    // A lost one is known to its last beat only: nobody knows when it ended.
    l.spans.push([start, end ?? (p.result === 'lost' && lastSeen ? Math.max(start, ms(lastSeen)) : known)]);
  };

  for (const r of input.runs) {
    const mine = { project: r.project, step: r.step, agent: r.agent, model: r.model, start: r.started, end: r.ended };
    if (r.queue !== null) piece(`queue-${r.queue}`, 'queue', `Queue ${r.queue}`, { ...mine, result: r.result }, null);
    else if (ANTIGRAVITY.test(r.agent))
      piece(`antigravity-${r.runId}`, 'antigravity', r.agent, { ...mine, result: r.result }, null);
  }
  for (const a of input.agents) {
    const [project = null, step = null] = a.step?.split(':') ?? [];
    const who = a.name || a.step || 'agent';
    // Lost: nobody knows when it ended; it stays open, with the last beat.
    piece(
      `agent-${who}`,
      'agent',
      who,
      {
        project,
        step,
        agent: a.name || 'external',
        model: null,
        start: a.since,
        end: a.ended,
        result: a.how === 'lost' ? 'lost' : a.how === 'running' ? 'running' : a.how,
      },
      a.heard,
    );
  }

  const byQueue = new Map<number, StateChange[]>();
  for (const c of input.changes) byQueue.set(c.queue, [...(byQueue.get(c.queue) ?? []), c]);
  for (const [queue, list] of byQueue) {
    list.sort((a, b) => ms(a.at) - ms(b.at));
    list.forEach((c, i) => {
      const start = ms(c.at);
      const end = list[i + 1] ? ms(list[i + 1]!.at) : null;
      if (!overlaps(start, end)) return;
      const l = laneOf(`queue-${queue}`, 'queue', `Queue ${queue}`);
      l.spans.push([start, end ?? known]);
      if (c.state === 'waiting' || c.state === 'paused' || c.state === 'stuck')
        l.lane.waits.push({ state: c.state, start: c.at, end: end === null ? null : iso(end), reason: c.reason });
    });
  }

  const out = [...lanes.values()].map(({ lane, spans }) => {
    lane.unknown = unknownOf(spans, from, known).map(([a, b]) => ({ from: iso(a), to: iso(b) }));
    lane.pieces.sort((a, b) => ms(a.start) - ms(b.start));
    return lane;
  });
  const order = { queue: 0, agent: 1, antigravity: 2 };
  out.sort((a, b) => order[a.kind] - order[b.kind] || a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { from: input.from.toISOString(), to: input.to.toISOString(), lanes: out };
}

/** The parts of [from, to] that no span covers. */
function unknownOf(spans: Span[], from: number, to: number): Span[] {
  const gaps: Span[] = [];
  let at = from;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a > at) gaps.push([at, Math.min(a, to)]);
    at = Math.max(at, b);
  }
  if (at < to) gaps.push([at, to]);
  return gaps.filter(([a, b]) => b > a && a < to);
}

/** Made as the Store opens (OutsideAgents), with the other tables of the lanes. */
export function queueStateTable(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS queue_state_changes(id INTEGER PRIMARY KEY, queue INTEGER NOT NULL, at TEXT NOT NULL, ' +
      'state TEXT NOT NULL, reason_en TEXT, reason_it TEXT);' +
      'CREATE INDEX IF NOT EXISTS queue_state_changes_at ON queue_state_changes(queue, at);',
  );
}

/** F-276-T02: when a queue's state changed and why, one row a change, kept 30 days (src/retention.ts). */
export class QueueStateLog {
  private readonly db: DatabaseSync;
  private readonly last = new Map<number, string>();

  constructor(db: DatabaseSync) {
    this.db = db;
    queueStateTable(db);
  }

  /** Writes a row when the state differs from the queue's last one, also after a restart of NERV. */
  record(queue: number, state: QueueState, reason: Words | null, at: Date): void {
    let before = this.last.get(queue);
    if (before === undefined) {
      const row = this.db
        .prepare('SELECT state FROM queue_state_changes WHERE queue = ? ORDER BY id DESC LIMIT 1')
        .get(queue) as { state: string } | undefined;
      before = row?.state ?? '';
    }
    this.last.set(queue, state);
    if (before === state) return;
    this.db
      .prepare('INSERT INTO queue_state_changes(queue, at, state, reason_en, reason_it) VALUES(?, ?, ?, ?, ?)')
      .run(queue, at.toISOString(), state, reason?.en ?? null, reason?.it ?? null);
  }

  /** The newest change of each queue before `from` and all in [from, to]. */
  between(from: Date, to: Date): StateChange[] {
    const rows = this.db
      .prepare(
        'SELECT queue, at, state, reason_en, reason_it FROM queue_state_changes WHERE at <= ? AND (at >= ? OR id IN ' +
          '(SELECT MAX(id) FROM queue_state_changes WHERE at < ? GROUP BY queue)) ORDER BY at, id',
      )
      .all(to.toISOString(), from.toISOString(), from.toISOString()) as {
      queue: number;
      at: string;
      state: QueueState;
      reason_en: string | null;
      reason_it: string | null;
    }[];
    return rows.map((r) => ({
      queue: r.queue,
      at: r.at,
      state: r.state,
      reason: r.reason_en === null ? null : { en: r.reason_en, it: r.reason_it ?? r.reason_en },
    }));
  }
}

const logs = new WeakMap<DatabaseSync, QueueStateLog>();
/**
 * The supervisor's pass: a queue's state, Stuck when its hold passed the limit, goes in the log with the reason queueState
 * gave. Returns that state. A failed write never stops the pass.
 */
export function recordQueueState(
  db: DatabaseSync,
  st: { queue: number; heldStuck?: unknown; control: unknown },
  now: Date,
  log: ((line: string) => void) | undefined,
  input: QueueStateInput,
): QueueState {
  const q = queueState(input);
  const held = st.heldStuck && st.control === null;
  const state = held ? 'stuck' : q.state;
  try {
    let own = logs.get(db);
    if (!own) logs.set(db, (own = new QueueStateLog(db)));
    own.record(
      st.queue,
      state,
      held ? { en: 'Held past its limit.', it: 'Trattenuta oltre il limite.' } : q.reason,
      now,
    );
  } catch (e) {
    log?.(`queue ${st.queue}: its state change was not recorded: ${(e as Error).message}`);
  }
  return state;
}
