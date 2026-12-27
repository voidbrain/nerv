/**
 * F-211-T01: one run's steps as spans, read from what a Misato turn and its coding jobs already log (the sortie's
 * events and its EVA job receipts). Nothing new is written: an event's `created` time is when its step ended and its
 * `durationMs` how long the step took, so the span starts `durationMs` earlier. A model call's step logs the tokens
 * its route reported (F-211-T03); a count not reported stays null, never estimated. docs/design/F-211-trace.md holds
 * the shape; Bricks draws it (bricks:F-050).
 */
import type { UsageObservation } from './model-usage.ts';

/** F-211-T03: the tokens a model call's route reported, as a logged step carries them; an unreported count is left out. */
export interface StepTokens {
  tokensIn?: number;
  tokensOut?: number;
}
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
export function stepTokens(
  o:
    | Pick<UsageObservation, 'inputTokens' | 'outputTokens' | 'estimated'>
    | { inputTokens?: unknown; outputTokens?: unknown; estimated?: unknown }
    | null,
): StepTokens {
  if (o?.estimated) return {};
  const tokensIn = count(o?.inputTokens),
    tokensOut = count(o?.outputTokens);
  return { ...(tokensIn !== null ? { tokensIn } : {}), ...(tokensOut !== null ? { tokensOut } : {}) };
}

export type TraceSpanKind = 'turn' | 'consult' | 'model' | 'vote' | 'action' | 'job';

export interface TraceSpan {
  id: string;
  /** The span this one runs inside; null for the turn itself. */
  parent: string | null;
  kind: TraceSpanKind;
  /** What ran: the tool, the pilot, the seat or the job's repository, in the log's own words. */
  label: string;
  start: string;
  /** null while it still runs. */
  end: string | null;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
}

/** One row of the sortie's events, as the ledger keeps it. */
export interface TraceEvent {
  sequence: number;
  kind: string;
  payload: Record<string, unknown>;
  created: string;
}

/** One EVA job receipt of the sortie (a coding job's `hash` is `agent:model`). */
export interface TraceJob {
  id: string;
  key: string;
  hash: string;
  started: string;
  ended: string | null;
}

const ms = (iso: string) => Date.parse(iso);
const earlier = (iso: string, durationMs: number) => new Date(ms(iso) - durationMs).toISOString();
const text = (v: unknown) => (typeof v === 'string' && v ? v : null);

export function traceSpans(sortieId: string, events: readonly TraceEvent[], jobs: readonly TraceJob[]): TraceSpan[] {
  if (!events.length) return [];
  const root = `turn-${sortieId}`;
  const span = (s: Omit<TraceSpan, 'parent' | 'tokensIn' | 'tokensOut'>): TraceSpan => ({
    ...s,
    parent: root,
    tokensIn: null,
    tokensOut: null,
  });
  const spans: TraceSpan[] = [];
  for (const e of events) {
    const p = e.payload;
    const took = typeof p.durationMs === 'number' && p.durationMs >= 0 ? p.durationMs : null;
    const at = (kind: TraceSpanKind, label: string, durationMs: number, model: string | null, suffix = '') =>
      spans.push({
        ...span({
          id: `${kind}-${e.sequence}${suffix}`,
          kind,
          label,
          start: earlier(e.created, durationMs),
          end: e.created,
          model,
        }),
        ...(kind === 'consult' || kind === 'model'
          ? { tokensIn: count(p.tokensIn), tokensOut: count(p.tokensOut) }
          : {}),
      });
    if (e.kind === 'misato.consult' && took !== null) {
      const pilot = p.pilot as { name?: unknown } | undefined;
      at('consult', text(pilot?.name) ?? 'consultant', took, text(p.model));
    } else if (['misato.step', 'misato.reply', 'misato.asked'].includes(e.kind) && took !== null) {
      const step = p.step as { tool?: unknown } | undefined;
      at('model', text(step?.tool) ?? e.kind.slice('misato.'.length), took, text(p.model));
    } else if (e.kind === 'ballot' && Array.isArray(p.verdicts)) {
      (p.verdicts as { seat?: unknown; durationMs?: unknown }[]).forEach((v, i) => {
        if (typeof v.durationMs === 'number') at('vote', text(v.seat) ?? 'seat', v.durationMs, null, `-${i}`);
      });
    } else if ((e.kind === 'action.done' || e.kind === 'action.failed') && took !== null) {
      at('action', text(p.tool) ?? e.kind, took, null);
    }
  }
  // A job runs inside the action that started it: the action whose time holds the job's start.
  const actions = spans.filter((s) => s.kind === 'action');
  for (const j of jobs) {
    const model = j.hash.slice(j.hash.indexOf(':') + 1);
    const by = actions.find((a) => ms(a.start) <= ms(j.started) && ms(j.started) <= ms(a.end!));
    spans.push({
      ...span({ id: j.id, kind: 'job', label: j.key, start: j.started, end: j.ended, model: model || null }),
      parent: by?.id ?? root,
    });
  }
  const starts = [events[0]!.created, ...spans.map((s) => s.start)];
  const ends = [events.at(-1)!.created, ...spans.map((s) => s.end ?? s.start)];
  const running = jobs.some((j) => j.ended === null);
  spans.sort((a, b) => ms(a.start) - ms(b.start) || a.id.localeCompare(b.id));
  return [
    {
      id: root,
      parent: null,
      kind: 'turn',
      label: sortieId,
      start: starts.reduce((a, b) => (ms(b) < ms(a) ? b : a)),
      end: running ? null : ends.reduce((a, b) => (ms(b) > ms(a) ? b : a)),
      model: null,
      tokensIn: null,
      tokensOut: null,
    },
    ...spans,
  ];
}
