/**
 * F-191-T01 (owner 2026-12-09: "an alert 'no agent running / available, ... xx not executed / since'"): what stalls
 * unseen, the pure parts. The stalls: ready agent steps with no agent running (said after 1 h, B-454-T04), green PRs
 * with no lander (30 min), a queue set for a time, or the night queue, that did not start (1 h), an overdue
 * procedure (at once), and a role that is late, stuck or not proven (90 min). Each names what waits and since when; the ledger (src/stall-watch.ts) says each once and drops
 * it when it no longer holds. Jobs a queue or a lane starts are NERV coding jobs: one running is an agent running.
 * Plain TypeScript.
 */
import type { StallsView } from './stalls-view.ts';
import { queueName } from './queue-runs.ts';
import { localClock } from './brief.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import { formatDate, nearWhen, type DateLanguage } from './dates.ts';
import type { ForecastSettings } from './forecast.ts';
import { nightLength } from './night-queue.ts';
import { agentCanStart, inProgress, liveClaim, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification } from './queues.ts';
import type { QueueHealth } from './queue-idle.ts';
import type { UpdaterStatus } from './updater-status.ts';
import { overdueDetail, overdueLines } from './overdue-words.ts';
import { projectName } from './running-agents.ts';
import { roleLine, roleStalls } from './role-stalls.ts';
import type { RoleTimes } from './role-times.ts';
import type { ProjectHealth } from './workshop-health.ts';

export type StallKind = 'idle' | 'no-lander' | 'queue' | 'overdue' | 'update' | 'role';

/**
 * The stall ledger (src/stall-watch.ts). F-191-T18: a replicated coordinator table, so every Store makes it: a new
 * main promoted from a standby keeps the stalls the old main already said.
 */
export const STALL_NOTICES_SCHEMA =
  'CREATE TABLE IF NOT EXISTS stall_notices(key TEXT PRIMARY KEY, kind TEXT NOT NULL, repo TEXT, ' +
  'what TEXT NOT NULL, night INTEGER NOT NULL, since TEXT NOT NULL, raised TEXT)';

export interface Stall {
  key: string;
  kind: StallKind;
  /** When it began, when the evidence says (a queue's start, a review's due day); else the ledger's first sight. */
  since?: string;
  /** What waits: step ids, PR numbers ("#12"), a review's kind. */
  what: string[];
  repo?: string;
  /** A queue stall of a night queue. */
  night?: boolean;
  /** B-441-T02: an idle queue's causes (src/queue-idle.ts): each is said once in its spell. */
  causes?: string[];
}

export interface StallInput {
  /** F-256-T15: the last run of each role; null when it could not be read. */
  roles?: RoleTimes | null;
  now: Date;
  timeZone: string;
  /** The work graph; null when it cannot be read. */
  nodes: readonly WorkGraphNode[] | null;
  jobs: readonly Pick<CodingJobSummary, 'state' | 'started'>[];
  /** The agents outside NERV's runner that said they run a queue's batch (`nerv queue N start`). */
  queueAgents: readonly { since: string; ended: string | null }[];
  /**
   * Each repository's green PRs that are not merge trains; a repository null when gh could not read it, all null when
   * the repositories are unknown (the graph unread).
   */
  green: ReadonlyMap<string, readonly number[] | null> | null;
  /** The repositories a lander holds now (its lock), or NERV's own landings wait or run in. */
  landers: ReadonlySet<string>;
  /** "repo#pr" of each PR already said: its Land or Add to train card waits, or NERV's lander reported it not landed. */
  landCards: ReadonlySet<string>;
  settings: Pick<ForecastSettings, 'nights' | 'runs'>;
  /** Each project's reviews and activities; null when the index cannot be read. */
  health: readonly ProjectHealth[] | null;
  /** B-441-T01: each queue's health from the supervisor (src/queue-idle.ts); an idle one is named with its cause. */
  queues?: readonly (Pick<QueueHealth, 'queue' | 'state' | 'wait' | 'since' | 'action'> &
    Partial<Pick<QueueHealth, 'causes'>>)[];
  /** B-441-T10: the last self-update (src/updater-status.ts); an uncertain one is said, never released by NERV (F-005). */
  updater?: Pick<UpdaterStatus, 'state' | 'at' | 'reasons' | 'recovery' | 'dismissed'> | null;
}

export interface StallScan {
  stalls: Stall[];
  /** Keys, or prefixes ending in ":", whose source could not be read: their notices stay as they are. */
  unread: string[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;
/** How long each stall lasts before it is said. */
export const STALL_AFTER_MS: Record<StallKind, number> = {
  // B-441-T02 (owner 2026-12-17: "stuck when supposed to work is inacceptable"): not 2 h; quiet hours hold it.
  // B-454-T04 (owner 2026-12-18: "15 minutes is too strict ... i would go 1h"): 1 h, not 10 or 15 min. Queue health
  // (src/queue-idle.ts) still shows idle after 10 min: only the notice waits.
  idle: 60 * MIN,
  'no-lander': 30 * MIN,
  queue: 60 * MIN,
  overdue: 0,
  // B-441-T10: an uncertain self-update is said at once; it already waited out the updater's silence.
  update: 0,
  // F-256-T15: the keepers look once an hour, so the next look can still bring its proof.
  role: 90 * MIN,
};
/** A queue agent that said it started this long ago and never ended is not taken as running. */
const QUEUE_AGENT_STALE_MS = 12 * HOUR;
/** A queue set for a time with no end is late for this long, then nothing more is said. */
const QUEUE_LATE_FOR_MS = 12 * HOUR;

/** The stalls that hold now, and the sources that could not be read. */
export function scanStalls(input: StallInput): StallScan {
  const { now } = input;
  const stalls: Stall[] = [];
  const unread: string[] = [];
  const t = now.getTime();
  const nodes = input.nodes ?? [];
  // When an agent started: jobs, queue agents and claims; a queue is started by any of them after its time.
  const starts = [
    ...input.jobs.map((j) => j.started),
    ...input.queueAgents.map((a) => a.since),
    ...nodes.flatMap((n) => (n.claim?.since ? [n.claim.since] : [])),
  ].map((s) => Date.parse(s));

  // Ready agent work: what an idle agent or a late queue leaves waiting. A running job means no idle notice at all, so
  // the steps jobs run need not be told apart here.
  const ready = nodes
    .filter((n) => n.kind === 'step' && agentCanStart(n) && !awaitsVerification(n) && !inProgress(n, new Set(), now))
    .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id));

  // F-260-T01: a queue that waits while GitHub is busy is no stall, nor is the ready work it leaves: its own notices stay
  // as they are. Another queue's night, and a queue set for a time (which the supervisor does not hold), are still said.
  const busy = new Set((input.queues ?? []).filter((q) => q.causes?.includes('github-busy')).map((q) => q.queue));
  const queues: Stall[] = [];
  const late = (start: number, end: number) => t >= start && t < end && !starts.some((s) => s >= start);
  // Without the graph, a claim that started the queue cannot be seen; with no ready step, nothing waits on it.
  if (input.nodes !== null && ready.length) {
    for (const run of input.settings.runs ?? []) {
      if (run.start === 'now') continue;
      const end = run.until && 'at' in run.until ? run.until.at : run.start + QUEUE_LATE_FOR_MS;
      if (late(run.start, end))
        queues.push({ key: `queue:${run.start}`, kind: 'queue', since: new Date(run.start).toISOString(), what: [] });
    }
    // F-170-T15: each night queue with a confirmed batch starts at its From; drafts wait for the owner's Confirm.
    for (const night of input.settings.nights ?? []) {
      if (!night.batch?.steps.length || busy.has(night.queue)) continue;
      const clock = localClock(now, input.timeZone);
      const intoMinute = t % MIN;
      const from = Number(night.from.slice(0, 2)) * 60 + Number(night.from.slice(3));
      const fromNight = clock.minutes - from;
      // Tonight's start, or last night's while its hours run past midnight.
      const back = fromNight >= 0 ? fromNight : clock.minutes + 24 * 60 - from;
      const start = t - back * MIN - intoMinute;
      const day = localClock(new Date(start), input.timeZone).date;
      if (late(start, start + nightLength(night) * HOUR))
        queues.push({
          key: `night:${night.queue}:${day}`,
          kind: 'queue',
          night: true,
          since: new Date(start).toISOString(),
          what: [],
        });
    }
  }

  // B-441-T01: each queue on with a batch and no job for 10 minutes, with the supervisor's wait reason and NERV's action.
  const idleQueues: Stall[] = (input.queues ?? [])
    .filter((q) => q.state === 'idle' && q.since)
    .map((q) => ({
      key: `idle:queue:${q.queue}`,
      kind: 'idle',
      since: q.since!,
      what: [q.wait ?? '', q.action ?? ''],
      ...(q.causes ? { causes: q.causes } : {}),
    }));
  stalls.push(...idleQueues);

  if (input.nodes === null) unread.push('idle', 'queue:', 'night:');
  if (busy.size) unread.push('idle', ...[...busy].flatMap((q) => [`night:${q}:`, `idle:queue:${q}`]));
  if (input.nodes !== null && !busy.size && !queues.length && !idleQueues.length) {
    // A late queue says it alone: no idle notice beside it.
    const agentRuns =
      input.jobs.some((j) => j.state === 'running') ||
      input.queueAgents.some((a) => a.ended === null && t - Date.parse(a.since) < QUEUE_AGENT_STALE_MS) ||
      nodes.some((n) => liveClaim(n.claim, now));
    if (ready.length && !agentRuns) stalls.push({ key: 'idle', kind: 'idle', what: ready.map((n) => n.id) });
  }

  if (input.green === null) unread.push('no-lander:');
  for (const [repo, prs] of [...(input.green ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
    if (prs === null) {
      unread.push(`no-lander:${repo}`);
      continue;
    }
    const waiting = prs.filter((pr) => !input.landCards.has(`${repo}#${pr}`)).sort((a, b) => a - b);
    if (waiting.length && !input.landers.has(repo))
      stalls.push({ key: `no-lander:${repo}`, kind: 'no-lander', repo, what: waiting.map((pr) => `#${pr}`) });
  }

  stalls.push(...queues);

  const { updater } = input;
  if (updater?.state === 'uncertain' && !updater.dismissed)
    stalls.push({
      key: 'update:uncertain',
      kind: 'update',
      since: updater.at,
      what: [...updater.reasons, ...updater.recovery],
    });

  if (input.roles === null) unread.push('role:');
  else stalls.push(...roleStalls(input.roles ?? { roles: {}, duties: {} }));

  if (input.health === null) unread.push('overdue:');
  else
    for (const p of input.health) {
      const overdue = [
        ...p.reviews.filter((r) => r.overdue).map((r) => ({ what: [r.kind], since: r.due })),
        // B-454-T03: CI overdue while a train or lander of that repository runs is not a stall.
        ...(p.activities ?? [])
          .filter((a) => a.state === 'overdue' && !(a.kind === 'ci' && input.landers.has(p.repo)))
          .map((a) => ({ what: [a.kind, ...overdueDetail(a)], since: a.since ?? a.runs?.[0]?.last ?? a.next })),
      ];
      for (const o of overdue)
        stalls.push({
          key: `overdue:${p.repo}:${o.what[0]}`,
          kind: 'overdue',
          repo: p.repo,
          ...(o.since ? { since: o.since } : {}),
          what: o.what,
        });
    }
  return { stalls, unread };
}

/** Whether a stall that began at `since` is due: its time has passed. Quiet hours hold it (src/stall-watch.ts). */
export function isDue(kind: StallKind, since: string, now: Date): boolean {
  return now.getTime() - Date.parse(since) >= STALL_AFTER_MS[kind];
}

const SHOWN = 3;
const list = (what: readonly string[], language: DateLanguage) =>
  what.length <= SHOWN
    ? what.join(', ')
    : `${what.slice(0, SHOWN).join(', ')} ${language === 'it' ? `e altri ${what.length - SHOWN}` : `and ${what.length - SHOWN} more`}`;

/** One stall in a line, naming what waits and since when; a late procedure's words are in src/overdue-words.ts. */
export function stallLine(
  stall: Stall & { since: string },
  language: DateLanguage,
  { now, timeZone }: { now: Date; timeZone: string },
): string {
  const it = language === 'it';
  const when = /^\d{4}-\d{2}-\d{2}$/.test(stall.since)
    ? formatDate(stall.since, language, { now, timeZone }).short
    : nearWhen(Date.parse(stall.since), now.getTime(), language, { timeZone });
  const n = stall.what.length;
  const what = list(stall.what, language);
  const project = projectName(stall.repo ?? '');
  switch (stall.kind) {
    case 'idle':
      if (stall.key.startsWith('idle:queue:')) {
        const [wait, action] = stall.what;
        const q = stall.key.slice('idle:queue:'.length);
        const does = action ? ` NERV ${action}.` : '';
        return it
          ? `${queueName(Number(q))} non avvia nulla da ${when}: ${wait || 'motivo sconosciuto'}.${does}`
          : `${queueName(Number(q))} starts nothing since ${when}: ${wait || 'no reason known'}.${does}`;
      }
      return it
        ? `Nessun agente al lavoro da ${when}: ${n} ${n === 1 ? 'passo pronto aspetta' : 'passi pronti aspettano'} (${what}).`
        : `No agent running since ${when}: ${n} ready ${n === 1 ? 'step waits' : 'steps wait'} (${what}).`;
    case 'no-lander':
      return it
        ? `${project}: ${n} ${n === 1 ? 'PR verde aspetta' : 'PR verdi aspettano'} un lander da ${when} (${what}).`
        : `${project}: ${n} green ${n === 1 ? 'PR waits' : 'PRs wait'} for a lander since ${when} (${what}).`;
    case 'queue':
      if (stall.night)
        return it ? `La coda notturna di ${when} non è partita.` : `The night queue of ${when} did not start.`;
      return it ? `La coda prevista per ${when} non è partita.` : `The queue set for ${when} did not start.`;
    case 'update':
      return it
        ? `L'aggiornamento di NERV è incerto da ${when}. NERV non lo rilascia da solo; per ripristinare: ${stall.what.join(' · ')}`
        : `NERV's self-update is uncertain since ${when}. NERV does not release it; to recover: ${stall.what.join(' · ')}`;
    case 'role':
      return roleLine(stall.what, when, language);
    case 'overdue':
      return overdueLines([stall], language, { now, timeZone })[0]!.line;
  }
}

/** B-648: the stalls' lines in their order; the late procedures with one reason are one line, at the place of the first. */
export function stallLines(
  stalls: readonly (Stall & { since: string })[],
  language: DateLanguage,
  options: { now: Date; timeZone: string },
): { key: string; line: string }[] {
  const late = stalls.filter((s) => s.kind === 'overdue');
  const other = (s: Stall & { since: string }) => ({ key: s.key, line: stallLine(s, language, options) });
  const first = stalls.findIndex((s) => s.kind === 'overdue');
  if (first < 0) return stalls.map(other);
  return [
    ...stalls.slice(0, first).map(other),
    ...overdueLines(late, language, options),
    ...stalls
      .slice(first)
      .filter((s) => s.kind !== 'overdue')
      .map(other),
  ];
}

/** F-191-T16: the stalls said, each in a line, as Your turn reads them (GET /api/stalls). */
export type { StallsView };

/**
 * B-441-T02: the stalls a moving-again notice is sent for, once said and then cleared; a night queue's cover lets them
 * speak in quiet hours. B-441-T10: an uncertain self-update too, so a night run does not hold it to morning.
 */
export const MOVES_AGAIN: ReadonlySet<StallKind> = new Set(['idle', 'queue', 'update']);

/** B-441-T02: a said idle or queue stall that cleared, in a line; B-454-T01: a queue's names the queue (B-448: as Q-NN, like stallLine). */
export function movedLine(
  stall: Pick<Stall, 'key' | 'kind' | 'night'> & { since: string },
  language: DateLanguage,
  { now, timeZone }: { now: Date; timeZone: string },
  /** F-185-T51: the job that started, by its step's title; an idle stall is told moving again only for one. */
  job?: string,
): string {
  const it = language === 'it';
  const when = nearWhen(Date.parse(stall.since), now.getTime(), language, { timeZone });
  if (stall.key.startsWith('idle:queue:')) {
    const q = stall.key.slice('idle:queue:'.length);
    const name = queueName(Number(q));
    if (job)
      return it
        ? `${name} è di nuovo al lavoro: ${job} è partito (nessun job da ${when}).`
        : `${name} runs again: ${job} started (none since ${when}).`;
    return it ? `${name} è di nuovo al lavoro (nessun job da ${when}).` : `${name} runs again (none since ${when}).`;
  }
  if (stall.kind === 'update')
    return it
      ? `L'aggiornamento di NERV non è più incerto (lo era da ${when}).`
      : `NERV's self-update is settled (uncertain since ${when}).`;
  if (stall.kind === 'idle' && job)
    return it
      ? `Un agente è di nuovo al lavoro: ${job} è partito (nessuno da ${when}).`
      : `An agent runs again: ${job} started (none since ${when}).`;
  if (stall.kind === 'idle')
    return it ? `Un agente è di nuovo al lavoro (nessuno da ${when}).` : `An agent runs again (none since ${when}).`;
  if (stall.night) return it ? `La coda notturna di ${when} è partita.` : `The night queue of ${when} started.`;
  return it ? `La coda prevista per ${when} è partita.` : `The queue set for ${when} started.`;
}

/** B-441-T02: the stalls that cleared in one check, in one message; B-454-T01: never the same line twice. */
export function movedMessage(lines: readonly string[], language: DateLanguage): string {
  return [language === 'it' ? 'Di nuovo in moto:' : 'Moving again:', ...[...new Set(lines)].map((l) => `• ${l}`)].join(
    '\n',
  );
}

/** Every stall said in one check, in one message: one push. B-648: `late` when it holds late procedures only. */
export function stallMessage(lines: readonly string[], language: DateLanguage, late = false): string {
  const it = language === 'it';
  return [
    late ? (it ? 'In ritardo:' : 'Late:') : it ? 'Niente si muove:' : 'Nothing is moving:',
    ...lines.map((l) => `• ${l}`),
  ].join('\n');
}
