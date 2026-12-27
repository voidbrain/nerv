/**
 * F-170-T02: the forecast behind the Workshop's Timeline (docs/decisions/forecast.md, model B, owner 2026-12-07).
 * Open steps are walked in the committed queue order (placement); each agent step goes to the queue that can start it
 * first, no earlier than its last prerequisite lands; the owner's steps go into 30-minute evening sessions. Every
 * landing is a range: once with the median ratio of actual to estimated hours, once with the 80th percentile. A step
 * with no estimate makes itself and everything after it on its queue "at least". Plain TypeScript, no I/O.
 */
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import type { WorkshopArea } from './workshop-areas.ts';
import { sessionAllowed } from './availability.ts';
import type { QueueRun } from './queue-runs.ts';
import { nightAfter, nightAt, nightLength, packNights, type NightPlan } from './night-queue.ts';
import { AllowanceBook, type AllowancePlan } from './provider-allowance.ts';

const DAY = 86_400_000;
/** The owner's evening session (owner decision 2, F-170-T08): starts at 19:00 local time, 30 minutes long. */
export const SESSION_HOUR = 19;
export const SESSION_MINUTES = 30;
/** With fewer than this many measured steps the ratios fall back to 1 and 1.5 and say so. */
const MIN_SAMPLES = 5;
/** Agent hours per queue per day when nothing was measured: an assumption the page labels as one. */
export const ASSUMED_HOURS_PER_DAY = 4;

export interface ForecastSettings {
  queues: number;
  /**
   * B-434-T02: the numbers of the queues that run, in order (queue 1 stopped of 3: [2, 3]); the forecast books their
   * allowances and labels their items by these numbers. Absent: 1..queues.
   */
  queueNumbers?: readonly number[];
  /** Agent hours one queue delivers per calendar day. */
  hoursPerDay: number;
  /**
   * F-170-T15: the night queues from NERV's queue state (GET /api/queues/nights), read beside the settings and never
   * saved with them: only their confirmed batch and their drafts run at night; no other step is placed on a night.
   */
  nights?: readonly NightPlan[];
  /**
   * B-612-T04: steps still held by queues above the saved number of queues, by queue number: read beside the settings
   * and never saved with them. They stay on their own queue, and no other step is placed there.
   */
  held?: Readonly<Record<number, readonly string[]>>;
  /** F-170-T03: the owner's own session days (YYYY-MM-DD) by step id: confirmed, never moved by the forecast. */
  confirmed?: Readonly<Record<string, string>>;
  /** F-170-T30: the time of day (HH:MM) a kept step's session starts, by step id; 19:00 when it has none. */
  times?: Readonly<Record<string, string>>;
  /** F-186-T02: days (YYYY-MM-DD) the owner marked off (true) or made available against the weekly pattern (false). */
  off?: Readonly<Record<string, boolean>>;
  /** F-186-T02: weekdays off every week, 0 Sunday to 6 Saturday. */
  weeklyOff?: readonly number[];
  /** F-186-T02: days marked a holiday (true) or a public holiday unmarked (false); shown, never off by themselves. */
  holidays?: Readonly<Record<string, boolean>>;
  /** F-186-T02: evenings the owner emptied by moving their session away: no session is proposed there again. */
  emptied?: readonly string[];
  /** F-185-T10: the queues added with their runner, model, start and length. */
  runs?: readonly QueueRun[];
  /**
   * F-170-T25: each queue's provider and each provider's weekly allowance, read beside the settings and never saved
   * with them: a week whose allowance runs out moves the queue's next step to the week after.
   */
  allowance?: AllowancePlan;
}

/** F-170-T32: a positions draft as the forecast reads it (owner 2026-12-14, "keep it"). */
export interface ForecastPlan {
  /** The order to walk, such as orderAfterPositions with a draft's area order; the placement when absent. */
  order?: readonly string[];
  /** The owner's queues (positions.queues, F-185-T02): a step in one runs on that queue, in that queue's order. */
  queues?: readonly (readonly string[])[];
}

export interface Speed {
  /** Agent hours per day of one queue: the last 14 days' total over the queues that ran; null when nothing landed. */
  hoursPerDay: number | null;
  /** B-283-T02: the average number of queues that ran in those 14 days, and their total; absent: one queue. */
  queuesRan?: number;
  measuredTotal?: number | null;
  medianRatio: number;
  highRatio: number;
  /** How many closed steps with both an estimate and actual hours the ratios come from. */
  samples: number;
  /** F-170-T24: the median hours a batch PR takes to land (open to merge); null when not served; absent: not asked. */
  landingHours?: number | null;
  /** F-170-T31: each repository's own median; null with fewer than 4 weeks of merges (it uses landingHours). */
  landingRepos?: Readonly<Record<string, number | null>>;
}

/** F-170-T24: a queue's batch (docs/agents/parallel-work.md): after this many steps its PR lands before the next. */
export const BATCH_STEPS = 10;

export interface ForecastItem {
  id: string;
  title: string;
  area: string;
  areaRank: number | null;
  pinned: boolean;
  lane: 'agent' | 'owner';
  /** 1-based queue for agent steps; 0 for the owner's sessions; -1 for a night queue (named by `night`). */
  queue: number;
  /** F-170-T15: the night queue that runs it, and whether it is still a draft waiting for the owner's Confirm. */
  night?: number;
  draft?: boolean;
  /** B-612-T04: held by a queue above the saved number of queues, not planned on any active queue. */
  held?: true;
  start: number;
  /** Landing with the median ratio, and with the 80th percentile. */
  end: number;
  endHigh: number;
  atLeast: boolean;
  critical: boolean;
  /** B-269: the day the owner kept for this step, when it passed with the step still open; the step moved on. */
  missed?: string;
}

export interface ForecastSession {
  day: string;
  /** F-170-T30: the start (HH:MM) of a session kept at another time than 19:00. */
  time?: string;
  items: string[];
  minutes: number;
  /** Every step in it was placed by the owner. */
  confirmed: boolean;
}

/** F-170-T15: one night of a night queue: its start, its steps (drafts among them) and the hours they fill. */
export interface ForecastNight {
  queue: number;
  day: string;
  /** The night's start (epoch ms) and its From and To, HH:MM; its length in hours. */
  start: number;
  from: string;
  to: string;
  length: number;
  model: string;
  items: string[];
  drafts: string[];
  hours: number;
}

export interface Forecast {
  items: ForecastItem[];
  sessions: ForecastSession[];
  nights: ForecastNight[];
  /** The last landing (high end); null with nothing open. */
  last: number | null;
}

/** A step's hours left: the owner's for an owner step, else the agent's. */
export const stepHours = (n: WorkGraphNode): number | null =>
  isOwnersStep(n) ? (n.ownerHours ?? n.remainingHours) : (n.remainingHours ?? n.agentHours);
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;

/** Speed and estimate ratios from the graph's own closed steps. */
export function measuredSpeed(
  nodes: readonly WorkGraphNode[],
  now: number,
  queuesRan?: number,
  landingHours?: number | null,
  landingRepos?: Readonly<Record<string, number | null>>,
): Speed {
  const since = now - 14 * DAY;
  let recent = 0;
  const ratios: number[] = [];
  for (const n of nodes) {
    if (n.kind !== 'step' || isOwnersStep(n)) continue;
    const landed = Date.parse(n.closedOn ?? n.implementedOn ?? '');
    const actual = n.actualHours;
    if (Number.isFinite(landed) && landed >= since && landed <= now) recent += actual ?? n.agentHours ?? 0;
    if (actual !== null && actual > 0 && (n.agentHours ?? n.estimate ?? 0) > 0)
      ratios.push(actual / (n.agentHours ?? n.estimate)!);
  }
  ratios.sort((a, b) => a - b);
  const enough = ratios.length >= MIN_SAMPLES;
  const total = recent > 0 ? Math.round((recent / 14) * 10) / 10 : null;
  return {
    hoursPerDay: total === null ? null : Math.round((recent / 14 / (queuesRan ?? 1)) * 10) / 10,
    ...(queuesRan === undefined ? {} : { queuesRan, measuredTotal: total }),
    medianRatio: enough ? quantile(ratios, 0.5) : 1,
    highRatio: enough ? Math.max(quantile(ratios, 0.8), quantile(ratios, 0.5)) : 1.5,
    samples: ratios.length,
    ...(landingHours === undefined ? {} : { landingHours }),
    ...(landingRepos === undefined ? {} : { landingRepos }),
  };
}

/** The next owner session that starts at or after `t` (19:00 local time). */
function sessionAt(t: number): number {
  const d = new Date(t);
  d.setHours(SESSION_HOUR, 0, 0, 0);
  return d.getTime() >= t ? d.getTime() : d.getTime() + DAY;
}

/** 19:00, or the kept `time` (HH:MM, F-170-T30), on a YYYY-MM-DD day, local time. */
function sessionOn(day: string, time?: string): number {
  const [y, m, d] = day.split('-').map(Number);
  const [h, min] = time ? time.split(':').map(Number) : [SESSION_HOUR, 0];
  return new Date(y!, m! - 1, d!, h, min).getTime();
}

/** F-170-T30: a session's start as HH:MM, local time. */
function timeOf(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

type Slot = {
  start: number;
  end: number;
  queue: number;
  atLeast: boolean;
  held?: true;
  session?: number;
  /** F-170-T15: the night queue and the night (its start) a step runs in. */
  night?: { queue: number; at: number; draft: boolean };
  missed?: string;
};

function schedule(
  open: readonly WorkGraphNode[],
  settings: ForecastSettings,
  ratio: number,
  now: number,
  landingMs: (repos: ReadonlySet<string>) => number,
  queueOf: ReadonlyMap<string, number>,
  heldOf: ReadonlyMap<string, number>,
): Map<string, Slot> {
  const out = new Map<string, Slot>();
  // F-170-T32: an owner's queue with an open step runs, even past the queues set; the other steps stay within the set.
  const set = Math.max(1, settings.queues);
  const free = Array.from({ length: Math.max(set, ...[...queueOf.values()].map((q) => q + 1)) }, () => ({
    at: now,
    atLeast: false,
  }));
  // F-170-T24: steps each queue ran (the night queue at -1); after every BATCH_STEPS its batch lands first.
  // F-170-T31: in the landing time of the repositories its steps belong to.
  const ran = new Map<number, number>();
  const batch = new Map<number, Set<string>>();
  const landed = (q: number, repo: string) => {
    ran.set(q, (ran.get(q) ?? 0) + 1);
    const repos = batch.get(q) ?? new Set<string>();
    batch.set(q, repos.add(repo));
    if (ran.get(q)! % BATCH_STEPS) return 0;
    batch.delete(q);
    return landingMs(repos);
  };
  // B-434-T02: slot i runs as the queue numbered numberOf(i); past the named numbers, the ones after the last.
  const named = settings.queueNumbers ?? [];
  const numberOf = (i: number) => named[i] ?? Math.max(0, ...named) + (i - named.length) + 1;
  const heldFree = new Map<number, { at: number; atLeast: boolean }>();
  const activeSlotOf = (queue: number): number | undefined => {
    for (let i = 0; i < set; i++) if (numberOf(i) === queue) return i;
    return undefined;
  };
  const sessionUsed = new Map<number, number>();
  const msPerHour = DAY / Math.max(0.1, settings.hoursPerDay);
  const book = new AllowanceBook(settings.allowance);
  // F-170-T15: first each night queue's confirmed batch, from the night running now, then its drafts, from the next
  // night not started, each in the first night with room for its hours (as Confirm batch packs them).
  const byId = new Map(open.map((n) => [n.id, n]));
  for (const plan of settings.nights ?? []) {
    const used = new Map<number, number>();
    const place = (ids: readonly string[], first: number, draft: boolean) => {
      const steps = ids.filter((id) => byId.has(id) && !out.has(id) && !isOwnersStep(byId.get(id)!));
      const hours = steps.map((id) => stepHours(byId.get(id)!));
      // F-170-T25 (owner 2026-12-14, "delay nights too"): a step whose week has no allowance left goes to the first
      // night after its provider's reset.
      steps.forEach((id, i) => {
        const work = (hours[i] ?? 0) * ratio;
        for (let from = first; ;) {
          const probe = new Map(used);
          const [p] = packNights([{ id, hours: hours[i]! }], plan, from, probe);
          const ok = book.start(plan.queue, p!.start, work);
          if (ok > p!.start) {
            from = nightAfter(plan, ok);
            continue;
          }
          probe.forEach((h, night) => used.set(night, h));
          book.book(plan.queue, p!.start, work);
          out.set(id, {
            start: p!.start,
            end: p!.start + work * 3_600_000,
            queue: -1,
            atLeast: hours[i] === null || byId.get(id)!.estimateMissing,
            night: { queue: plan.queue, at: p!.night, draft },
          });
          break;
        }
      });
    };
    // A batch confirmed while a night ran is for the next one (Confirm packs from the next night not started).
    const frozen = Date.parse(plan.batch?.frozen ?? '');
    place(
      plan.batch?.steps ?? [],
      Math.max(nightAt(plan, now), Number.isFinite(frozen) ? nightAfter(plan, frozen) : 0),
      false,
    );
    place(plan.drafts, nightAfter(plan, now), true);
  }
  for (const n of open) {
    if (out.has(n.id)) continue;
    let ready = now;
    let atLeast = false;
    for (const dep of n.dependsOn) {
      const d = out.get(dep);
      if (d) {
        ready = Math.max(ready, d.end);
        atLeast ||= d.atLeast;
      }
    }
    // B-311: a calendar wait (notBefore) holds the step itself to that day at the session hour, never the queue.
    const waitUntil = n.notBefore ? sessionOn(n.notBefore) : 0;
    const depsReady = ready;
    ready = Math.max(ready, waitUntil);
    const hours = stepHours(n);
    const unknown = hours === null || n.estimateMissing;
    if (isOwnersStep(n)) {
      const minutes = Math.max(1, Math.round((hours ?? 0) * 60));
      // B-269: a kept day that passed with the step still open is missed: the step goes to the next free session.
      const kept = settings.confirmed?.[n.id];
      const missed = kept !== undefined && kept < isoDay(now) ? kept : undefined;
      const fixed = missed ? undefined : kept;
      let session = fixed ? sessionOn(fixed, settings.times?.[n.id]) : sessionAt(ready);
      // F-186-T02: never on a day off or an evening the owner emptied (at most 6 weekdays are off, so one is free).
      if (!fixed)
        while (
          !sessionAllowed(settings, isoDay(session)) ||
          ((sessionUsed.get(session) ?? 0) > 0 && (sessionUsed.get(session) ?? 0) + minutes > SESSION_MINUTES)
        )
          session += DAY;
      sessionUsed.set(session, (sessionUsed.get(session) ?? 0) + minutes);
      out.set(n.id, {
        start: session,
        end: session + minutes * 60_000,
        queue: 0,
        atLeast: atLeast || unknown,
        session,
        ...(missed ? { missed } : {}),
      });
      continue;
    }
    const work = (hours ?? 0) * ratio;
    const heldQueue = heldOf.get(n.id);
    const activeHeld = heldQueue === undefined ? undefined : activeSlotOf(heldQueue);
    if (heldQueue !== undefined && activeHeld === undefined) {
      const slot = heldFree.get(heldQueue) ?? { at: now, atLeast: false };
      const start = Math.max(slot.at, ready);
      const end = start + work * msPerHour;
      const less = atLeast || unknown || slot.atLeast;
      const waiting = waitUntil > Math.max(slot.at, depsReady);
      heldFree.set(heldQueue, {
        at: waiting ? slot.at : end + landed(-heldQueue, n.repo),
        atLeast: waiting ? slot.atLeast : less,
      });
      out.set(n.id, { start, end, queue: heldQueue, atLeast: less, held: true });
      continue;
    }
    // F-170-T32: a step in an owner's queue stays on it; the rest take the first free queue.
    const kept = activeHeld ?? queueOf.get(n.id);
    // F-170-T25: a queue's start waits for a week with room in its provider's allowance.
    const startOn = (i: number) => book.start(numberOf(i), Math.max(free[i]!.at, ready), work);
    let q = kept ?? 0;
    if (kept === undefined) for (let i = 1; i < set; i++) if (startOn(i) < startOn(q)) q = i;
    const start = startOn(q);
    book.book(numberOf(q), start, work);
    const end = start + work * msPerHour;
    const less = atLeast || unknown || free[q]!.atLeast;
    // B-311: a step held only by its calendar wait leaves the queue free for the steps after it.
    const waiting = waitUntil > Math.max(free[q]!.at, depsReady);
    free[q] = { at: waiting ? free[q]!.at : end + landed(q, n.repo), atLeast: waiting ? free[q]!.atLeast : less };
    out.set(n.id, { start, end, queue: numberOf(q), atLeast: less });
  }
  return out;
}

/**
 * The forecast of every open step, in the committed order (placement; unplaced steps last, by id), blockers first.
 * F-170-T32: a plan's order replaces the placement (steps it does not name after, in theirs), and the steps of each
 * owner's queue take the places they hold in that order, in the queue's order.
 */
export function forecast(
  nodes: readonly WorkGraphNode[],
  settings: ForecastSettings,
  speed: Speed,
  now: number,
  plan: ForecastPlan = {},
): Forecast {
  const at = new Map(plan.order?.map((id, i) => [id, i]));
  const placed = nodes
    // F-170-T23: an implemented step has no work left (work_graph's rule, F-166-T34), so it is not scheduled.
    .filter((n) => n.kind === 'step' && n.state !== 'done' && n.status !== 'implemented')
    .sort(
      (a, b) =>
        (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size) ||
        (a.placement ?? Infinity) - (b.placement ?? Infinity) ||
        a.id.localeCompare(b.id),
    );
  const queueOf = new Map<string, number>();
  const openById = new Map(placed.map((n) => [n.id, n]));
  (plan.queues ?? []).forEach((queue, q) => {
    const members = queue.filter((id) => openById.has(id));
    members.filter((id) => !isOwnersStep(openById.get(id)!)).forEach((id) => queueOf.set(id, q));
    const slots = placed.flatMap((n, i) => (members.includes(n.id) ? [i] : []));
    slots.forEach((slot, k) => (placed[slot] = openById.get(members[k]!)!));
  });
  // B-612-T04: steps held by a queue above the saved number stay on that queue, in its batch's order.
  const heldOf = new Map<string, number>();
  for (const [q, list] of Object.entries(settings.held ?? {})) {
    const queue = Number(q);
    if (!Number.isInteger(queue) || queue < 1) continue;
    const members = list.filter((id) => openById.has(id) && !isOwnersStep(openById.get(id)!));
    if (!members.length) continue;
    members.forEach((id) => heldOf.set(id, queue));
    const slots = placed.flatMap((n, i) => (members.includes(n.id) ? [i] : []));
    slots.forEach((slot, k) => (placed[slot] = openById.get(members[k]!)!));
  }
  // B-282: a blocker placed after what waits on it takes that step's place (its own blockers before it), so no step is
  // scheduled before its blocker; the rest keeps the committed order.
  const byId = new Map(placed.map((n, i) => [n.id, { n, i }]));
  const open: WorkGraphNode[] = [];
  const seen = new Set<string>();
  const take = (n: WorkGraphNode) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    n.dependsOn
      .map((id) => byId.get(id))
      .filter((d) => d !== undefined)
      .sort((a, b) => a.i - b.i)
      .forEach((d) => take(d.n));
    open.push(n);
  };
  placed.forEach(take);
  // F-170-T31 (owner 2026-12-11, "per repository"): a batch lands in the longest of its repositories' own medians; a
  // repository with fewer than 4 weeks of merges, or none served, takes the all-repositories median.
  const landingMs = (repos: ReadonlySet<string>) =>
    Math.max(0, ...[...repos].map((r) => speed.landingRepos?.[r] ?? speed.landingHours ?? 0)) * 3_600_000;
  const low = schedule(open, settings, speed.medianRatio, now, landingMs, queueOf, heldOf);
  const high = schedule(open, settings, speed.highRatio, now, landingMs, queueOf, heldOf);
  const items = open.map((n): ForecastItem => {
    const l = low.get(n.id)!;
    return {
      id: n.id,
      title: n.title,
      area: n.area,
      areaRank: n.areaRank,
      pinned: n.pinned,
      lane: isOwnersStep(n) ? 'owner' : 'agent',
      queue: l.queue,
      ...(l.night ? { night: l.night.queue, ...(l.night.draft ? { draft: true } : {}) } : {}),
      ...(l.held ? { held: true as const } : {}),
      start: l.start,
      end: l.end,
      endHigh: Math.max(l.end, high.get(n.id)!.end),
      atLeast: l.atLeast,
      critical: n.onCriticalPath,
      ...(l.missed ? { missed: l.missed } : {}),
    };
  });
  const sessions = new Map<number, ForecastSession>();
  // F-170-T15: each night queue's next night shows even when empty: its free hours are a slot to fill.
  const nights = new Map<string, ForecastNight>();
  const nightOf = (queue: number, at: number): ForecastNight => {
    const key = `${queue}:${at}`;
    const plan = settings.nights!.find((p) => p.queue === queue)!;
    const night = nights.get(key) ?? {
      queue,
      day: isoDay(at),
      start: at,
      from: plan.from,
      to: plan.to,
      length: nightLength(plan),
      model: plan.model,
      items: [],
      drafts: [],
      hours: 0,
    };
    nights.set(key, night);
    return night;
  };
  for (const plan of settings.nights ?? []) nightOf(plan.queue, nightAt(plan, now));
  for (const n of open) {
    const l = low.get(n.id)!;
    if (l.session !== undefined) {
      const time = timeOf(l.session);
      const s = sessions.get(l.session) ?? {
        day: isoDay(l.session),
        ...(time === timeOf(sessionOn(isoDay(l.session))) ? {} : { time }),
        items: [],
        minutes: 0,
        confirmed: true,
      };
      s.items.push(n.id);
      s.minutes += Math.max(1, Math.round((stepHours(n) ?? 0) * 60));
      s.confirmed &&= !!settings.confirmed?.[n.id] && !l.missed;
      sessions.set(l.session, s);
    }
    if (l.night) {
      const night = nightOf(l.night.queue, l.night.at);
      night.items.push(n.id);
      if (l.night.draft) night.drafts.push(n.id);
      night.hours = Math.round((night.hours + (stepHours(n) ?? 0)) * 10) / 10;
    }
  }
  return {
    items,
    sessions: [...sessions.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s),
    nights: [...nights.values()].sort((a, b) => a.start - b.start || a.queue - b.queue),
    last: items.length ? Math.max(...items.map((i) => i.endHigh)) : null,
  };
}

/**
 * F-170-T18 (owner 2026-12-07, "2 queues what if 21 Feb, 3 queues what if 21 Feb?"): what sets the last landing, and
 * the last landing with one more queue (`more`, at `queues`). The queues, when that one more lands it a day sooner; else the
 * owner's sessions, when the last step or a prerequisite it waits on is the owner's (the evenings they take); else the
 * chain of prerequisites the last step waits on, first to last, with its hours.
 */
export type LandingReason = { queues: number; more: number } & (
  { kind: 'queues' } | { kind: 'sessions'; evenings: number } | { kind: 'chain'; chain: string[]; hours: number }
);

export function landingReason(
  nodes: readonly WorkGraphNode[],
  settings: ForecastSettings,
  speed: Speed,
  now: number,
  plan: ForecastPlan = {},
): LandingReason | null {
  const f = forecast(nodes, settings, speed, now, plan);
  if (f.last === null) return null;
  const queues = Math.max(1, settings.queues) + 1;
  const g = forecast(nodes, { ...settings, queues }, speed, now, plan);
  const more = g.last!;
  // By day, as the page says the landing: a few hours sooner on the same day is not brought in.
  if (isoDay(more) < isoDay(f.last)) return { kind: 'queues', queues, more };
  // In that forecast, where queues wait least: the last step, then each prerequisite it started on landing of (the
  // latest one), back to the first.
  const items = new Map(g.items.map((i) => [i.id, i]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let at = g.items.find((i) => i.endHigh === more)!;
  const chain = [at];
  for (;;) {
    const deps = byId.get(at.id)!.dependsOn.flatMap((d) => items.get(d) ?? []);
    const prev = deps.sort((a, b) => b.end - a.end)[0];
    if (!prev || prev.end < at.start) break;
    chain.unshift((at = prev));
  }
  if (chain.some((i) => i.lane === 'owner')) return { kind: 'sessions', queues, more, evenings: f.sessions.length };
  const hours = chain.reduce((t, i) => t + (stepHours(byId.get(i.id)!) ?? 0), 0);
  return { kind: 'chain', queues, more, chain: chain.map((i) => i.id), hours: Math.round(hours * 10) / 10 };
}

/**
 * F-170-T29 (owner 2026-12-10, "sure it's starting? starts now"): the steps sure to start: each is next in an agent
 * queue free now (the steps agents run take queues first, wherever they sit in the order) and that queue's hours left
 * today cover it (it lands before midnight, local time), with a known estimate. Every other step may wait.
 */
export function sureToStart(f: Forecast, queues: number, running: ReadonlySet<string>, now: number): Set<string> {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  let free = Math.max(1, queues) - f.items.filter((i) => !i.held && running.has(i.id)).length;
  const out = new Set<string>();
  for (const i of f.items) {
    if (free <= 0) break;
    if (i.held || running.has(i.id) || i.lane !== 'agent' || i.queue < 1 || i.start > now) continue;
    free--;
    if (!i.atLeast && i.end <= midnight.getTime()) out.add(i.id);
  }
  return out;
}

/** F-170-T17: the forecast's settings: one queue at the measured speed (or the stated assumption), then what is saved. */
export function forecastSettings(speed: Speed, saved: Partial<ForecastSettings>): ForecastSettings {
  return { queues: 1, hoursPerDay: speed.hoursPerDay ?? ASSUMED_HOURS_PER_DAY, ...saved };
}

/** B-283: what the forecast assumes: its queues, the agent hours a day each, their total, and where the hours come from. */
export interface ForecastBasis {
  queues: number;
  hoursPerDay: number;
  totalPerDay: number;
  /** measured: the last 14 days' total over the queues that ran; assumed: nothing measured; set: saved by the owner. */
  source: 'measured' | 'assumed' | 'set';
  /** The last 14 days of all queues together, a day; null when nothing landed. */
  measuredTotal: number | null;
  /** The average number of queues that ran in those 14 days. */
  queuesRan: number;
}

/**
 * B-283-T02 (owner 2026-12-09, "B-283: yes, split"): one queue's speed is the measured total over the average number of
 * queues that ran in the window; N queues run N times that. The forecast says so with its numbers.
 */
export function forecastBasis(speed: Speed, settings: ForecastSettings): ForecastBasis {
  const source =
    settings.hoursPerDay === speed.hoursPerDay
      ? 'measured'
      : speed.hoursPerDay === null && settings.hoursPerDay === ASSUMED_HOURS_PER_DAY
        ? 'assumed'
        : 'set';
  const totalPerDay = Math.round(settings.queues * settings.hoursPerDay * 10) / 10;
  return {
    queues: settings.queues,
    hoursPerDay: settings.hoursPerDay,
    totalPerDay,
    source,
    measuredTotal: speed.measuredTotal ?? speed.hoursPerDay,
    queuesRan: speed.queuesRan ?? 1,
  };
}

/**
 * F-170-T24: the landing time the forecast adds after each batch, in words: the measured median, or that it is not
 * served (no trend_stats read); empty when it was not asked for.
 */
export function landingText(
  speed: Speed,
  t: Record<'tlLanding' | 'tlLandingNone' | 'tlLandingRepos' | 'tlLandingFew' | 'tlLandingOthers', string>,
): string {
  const all = speed.landingHours;
  if (all === undefined) return '';
  if (all === null) return t.tlLandingNone;
  // F-170-T31: each repository's figure, and which ones use all repositories' median.
  const repos = Object.entries(speed.landingRepos ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!repos.length) return t.tlLanding.replace('{h}', String(all)).replace('{n}', String(BATCH_STEPS));
  const each = repos.map(([r, h]) => (h === null ? `${r} ${all} h ${t.tlLandingFew}` : `${r} ${h} h`));
  return t.tlLandingRepos
    .replace('{n}', String(BATCH_STEPS))
    .replace('{repos}', [...each, `${t.tlLandingOthers} ${all} h`].join(', '));
}

/** F-166-T28: an area's row in the Summary: steps done of all, hours left, and when its last open step lands. */
export interface AreaForecast {
  ref: string;
  repo: string;
  title: string;
  done: number;
  /** F-166-T34: implemented steps waiting for verification, counted in the total and as finished in the percent. */
  implemented: number;
  total: number;
  percent: number;
  hoursLeft: number;
  /** F-166-T39: the earliest start of its open steps; null with nothing open in the forecast. */
  start: number | null;
  /** The latest landing of its open steps, median and 80th percentile; null with nothing open in the forecast. */
  end: number | null;
  endHigh: number | null;
  atLeast: boolean;
  /** The step that lands last is the owner's: the area's end waits on an owner session. */
  owner: boolean;
}

/** F-166-T28: the areas in the given order, each with its forecast end from the same forecast as the Timeline. */
export function areaForecast(areas: readonly WorkshopArea[], f: Forecast): AreaForecast[] {
  const byArea = new Map<string, ForecastItem[]>();
  for (const i of f.items) {
    const ref = `${i.id.slice(0, i.id.indexOf(':'))}:${i.area}`;
    byArea.set(ref, [...(byArea.get(ref) ?? []), i]);
  }
  return areas.map((a) => {
    const items = byArea.get(a.ref) ?? [];
    const lastOne = items.reduce<ForecastItem | null>((m, i) => (m === null || i.endHigh > m.endHigh ? i : m), null);
    const total = a.done + a.implemented + a.open;
    return {
      ref: a.ref,
      repo: a.repo,
      title: a.title,
      done: a.done,
      implemented: a.implemented,
      total,
      // F-166-T34: an implemented step has no work left (work_graph's rule), so it counts as finished here.
      percent: total ? Math.round(((a.done + a.implemented) / total) * 100) : 100,
      hoursLeft: a.hoursLeft,
      start: items.length ? Math.min(...items.map((i) => i.start)) : null,
      end: items.length ? Math.max(...items.map((i) => i.end)) : null,
      endHigh: lastOne?.endHigh ?? null,
      atLeast: items.some((i) => i.atLeast),
      owner: lastOne?.lane === 'owner',
    };
  });
}

/** F-198-T04: a macro-area's areas in the Summary, with the subtotal row: counts and hours summed, the latest end. */
export interface MacroAreaForecast {
  macro: string;
  areas: AreaForecast[];
  total: Omit<AreaForecast, 'ref' | 'repo' | 'title'>;
}

/** F-198-T04: the areas grouped under their macro-area, macro-areas in the order of their first area. */
/** F-166-T33: with Show done off, an area whose steps are all done or implemented is left out. */
export function areasToShow(areas: readonly AreaForecast[], showDone: boolean): AreaForecast[] {
  return showDone ? [...areas] : areas.filter((a) => a.done + a.implemented < a.total);
}

export function macroAreaForecast(
  areas: readonly AreaForecast[],
  macroOf: (ref: string) => string,
): MacroAreaForecast[] {
  const groups = new Map<string, AreaForecast[]>();
  for (const a of areas) groups.set(macroOf(a.ref), [...(groups.get(macroOf(a.ref)) ?? []), a]);
  return [...groups].map(([macro, list]) => {
    const sum = (f: (a: AreaForecast) => number) => list.reduce((n, a) => n + f(a), 0);
    const total = sum((a) => a.total);
    const done = sum((a) => a.done);
    const implemented = sum((a) => a.implemented);
    const ends = list.filter((a) => a.endHigh !== null);
    const last = ends.reduce<AreaForecast | null>((m, a) => (m === null || a.endHigh! > m.endHigh! ? a : m), null);
    return {
      macro,
      areas: list,
      total: {
        done,
        implemented,
        total,
        percent: total ? Math.round(((done + implemented) / total) * 100) : 100,
        hoursLeft: sum((a) => a.hoursLeft),
        start: ends.length ? Math.min(...ends.map((a) => a.start!)) : null,
        end: ends.length ? Math.max(...ends.map((a) => a.end!)) : null,
        endHigh: last?.endHigh ?? null,
        atLeast: list.some((a) => a.atLeast),
        owner: last?.owner ?? false,
      },
    };
  });
}

/** F-198-T05: the value each sortable number or day column of the Summary areas table sorts by (no end: null). */
export const AREA_SORT_VALUES: Record<
  string,
  (a: Pick<AreaForecast, 'done' | 'implemented' | 'percent' | 'hoursLeft' | 'start' | 'endHigh'>) => number | null
> = {
  done: (a) => a.done + a.implemented,
  percent: (a) => a.percent,
  hours: (a) => a.hoursLeft,
  start: (a) => a.start,
  end: (a) => a.endHigh, // F-170-T37: the Timeline's bars and the Backlog end there too
};

/**
 * F-198-T05, B-337-T01: a value column orders the macro-areas by their subtotal and the areas inside each by theirs,
 * both in the given direction; no end (–) goes last either way. A text column or no sort keeps the fixed order.
 */
export function sortAreaGroups(
  groups: readonly MacroAreaForecast[],
  column: string | null,
  descending: boolean,
): MacroAreaForecast[] {
  // B-340-T01: the Order column: descending reverses the fixed order, the areas inside each macro-area too.
  if (column === 'order')
    return descending ? [...groups].reverse().map((g) => ({ ...g, areas: [...g.areas].reverse() })) : [...groups];
  const value = column === null ? undefined : AREA_SORT_VALUES[column];
  if (!value) return [...groups];
  const compare = (a: Parameters<typeof value>[0], b: Parameters<typeof value>[0]) => {
    const x = value(a),
      y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return descending ? y - x : x - y;
  };
  return groups.map((g) => ({ ...g, areas: [...g.areas].sort(compare) })).sort((a, b) => compare(a.total, b.total));
}

/** F-170-T17: an owner's step's session: its day, and whether the owner kept it (otherwise the forecast proposes it). */
export interface OwnerSession {
  day: string;
  kept: boolean;
  /** B-269: the kept day that passed with the step open; the forecast proposes `day` until the owner keeps one. */
  missed?: string;
}

/** F-170-T17: the one list Your turn and the calendar read: each owner's step with its session, by step id. */
export function ownerSessions(
  f: Forecast,
  confirmed: Readonly<Record<string, string>> = {},
): Map<string, OwnerSession> {
  const missed = new Map(f.items.flatMap((i) => (i.missed ? [[i.id, i.missed] as const] : [])));
  const out = new Map<string, OwnerSession>();
  for (const s of f.sessions)
    for (const id of s.items) {
      const day = missed.get(id);
      out.set(id, day ? { day: s.day, kept: false, missed: day } : { day: s.day, kept: !!confirmed[id] });
    }
  return out;
}

/**
 * F-170-T19 (owner 2026-12-09: "was landing time, about 12min, included in agent speed?"): the open steps whose PR is
 * still open, so their work is done but not on main: the measured speed counts them only once they merge. Their agent
 * hours, "at least" when one has no estimate.
 */
export function openPrWork(nodes: readonly WorkGraphNode[]): { steps: string[]; hours: number; atLeast: boolean } {
  const waiting = nodes.filter((n) => n.kind === 'step' && n.state !== 'done' && n.prs.some((p) => p.state === 'open'));
  const hours = waiting.map((n) => n.agentHours ?? n.remainingHours);
  return {
    steps: waiting.map((n) => n.id),
    hours: Math.round(hours.reduce<number>((t, h) => t + (h ?? 0), 0) * 10) / 10,
    atLeast: hours.some((h) => h === null),
  };
}

/** F-170-T09: when the goal lands: the high end of its last open step's landing; null without a goal or its steps. */
export function goalLanding(f: Forecast, goal: { openSteps: readonly string[] } | null): number | null {
  if (!goal) return null;
  const inGoal = new Set(goal.openSteps);
  const ends = f.items.filter((i) => inGoal.has(i.id)).map((i) => i.endHigh);
  return ends.length ? Math.max(...ends) : null;
}

/** A local calendar day as YYYY-MM-DD (the Gantt's day cells). */
export function isoDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
