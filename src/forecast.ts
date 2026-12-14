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
import type { Provider, ProviderAllowance } from './provider-allowance.ts';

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
  /** Agent hours one queue delivers per calendar day. */
  hoursPerDay: number;
  /** F-170-T03: the night queue: agent hours it runs each night from 23:00, and on which model; null when off. */
  night?: { hours: number; model: string } | null;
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
  /** F-170-T25: each queue's provider, queue 1 first; null or absent: none named, the queue runs at hours a day. */
  providers?: readonly (Provider | null)[];
  /** F-170-T25: a plan upgrade: the provider's allowance times `factor` for `weeks` weeks from the day `from`. */
  upgrade?: PlanUpgrade | null;
}

export interface PlanUpgrade {
  provider: Provider;
  factor: number;
  /** YYYY-MM-DD, local midnight. */
  from: string;
  weeks: number;
}

/** F-170-T03: night runs start at 23:00 local time. */
export const NIGHT_HOUR = 23;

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
  /** F-170-T25: each provider's weekly allowance in agent hours; absent: not read. */
  allowances?: Readonly<Partial<Record<Provider, ProviderAllowance>>>;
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
  /** 1-based queue for agent steps; 0 for the owner's sessions; -1 for the night queue. */
  queue: number;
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

export interface ForecastNight {
  day: string;
  items: string[];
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

/** When the night queue, free from `from`, finishes `hours` of work in nights of `perNight` hours from 23:00. */
function nightRun(from: number, hours: number, perNight: number, used: Map<number, number>) {
  let night = new Date(from);
  night.setHours(NIGHT_HOUR, 0, 0, 0);
  // Before 23:00, the night that began yesterday may still be running (03:00 is inside it).
  if (night.getTime() > from && from < night.getTime() - DAY + perNight * 3_600_000)
    night = new Date(night.getTime() - DAY);
  else if (night.getTime() + perNight * 3_600_000 <= from) night = new Date(night.getTime() + DAY);
  let left = hours;
  let start = -1;
  let end = night.getTime();
  const nights: { at: number; hours: number }[] = [];
  for (let guard = 0; guard < 400; guard++) {
    const at = night.getTime();
    const done = used.get(at) ?? 0;
    const room = perNight - done;
    if (room > 0) {
      const begin = Math.max(at + done * 3_600_000, from);
      const take = Math.min(room, left, (at + perNight * 3_600_000 - begin) / 3_600_000);
      if (take > 0) {
        if (start < 0) start = begin;
        used.set(at, done + take);
        nights.push({ at, hours: take });
        left -= take;
        end = begin + take * 3_600_000;
      }
    }
    if (left <= 1e-9) break;
    night = new Date(at + DAY);
  }
  return { start: start < 0 ? end : start, end, nights };
}

/** F-170-T25: the upgrade's weeks as [start, end) in epoch ms, local time; null without one. */
function upgradeSpan(settings: ForecastSettings): [number, number] | null {
  const u = settings.upgrade;
  if (!u) return null;
  const [y, m, d] = u.from.split('-').map(Number);
  return [new Date(y!, m! - 1, d!).getTime(), new Date(y!, m! - 1, d! + 7 * u.weeks).getTime()];
}

/**
 * F-170-T25 (owner 2026-12-14): the agent hours a day of queue `q` (1-based) at `at`. A queue on a provider whose
 * weekly allowance is known runs that allowance over 7 days, shared by every queue on the same provider, times the
 * upgrade in its weeks; any other queue runs at hours a day (today's speed).
 */
export function queueHoursPerDay(settings: ForecastSettings, speed: Speed, q: number, at: number): number {
  const provider = settings.providers?.[q - 1] ?? null;
  const week = provider ? speed.allowances?.[provider]?.weekHours : null;
  if (!provider || !week) return settings.hoursPerDay;
  const sharing = Array.from({ length: Math.max(1, settings.queues) }, (_, i) => settings.providers?.[i]).filter(
    (p) => p === provider,
  ).length;
  const span = upgradeSpan(settings);
  const up = span && settings.upgrade!.provider === provider && at >= span[0] && at < span[1];
  return (week * (up ? settings.upgrade!.factor : 1)) / 7 / sharing;
}

/** F-170-T25: when queue `q`, starting at `start`, has done `hours` of work, its pace changing where the upgrade does. */
function workEnd(settings: ForecastSettings, speed: Speed, q: number, start: number, hours: number): number {
  const span = upgradeSpan(settings);
  let t = start;
  let left = hours;
  for (;;) {
    const msPerHour = DAY / Math.max(0.1, queueHoursPerDay(settings, speed, q, t));
    const next = span?.find((s) => s > t) ?? Infinity;
    if (t + left * msPerHour <= next) return t + left * msPerHour;
    left -= (next - t) / msPerHour;
    t = next;
  }
}

type Slot = {
  start: number;
  end: number;
  queue: number;
  atLeast: boolean;
  session?: number;
  nights?: { at: number; hours: number }[];
  missed?: string;
};

function schedule(
  open: readonly WorkGraphNode[],
  settings: ForecastSettings,
  ratio: number,
  now: number,
  landingMs: (repos: ReadonlySet<string>) => number,
  speed: Speed,
): Map<string, Slot> {
  const out = new Map<string, Slot>();
  const free = Array.from({ length: Math.max(1, settings.queues) }, () => ({ at: now, atLeast: false }));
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
  const sessionUsed = new Map<number, number>();
  const nightUsed = new Map<number, number>();
  let nightFree = now;
  let nightAtLeast = false;
  for (const n of open) {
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
    let q = 0;
    for (let i = 1; i < free.length; i++) if (Math.max(free[i]!.at, ready) < Math.max(free[q]!.at, ready)) q = i;
    const start = Math.max(free[q]!.at, ready);
    const end = workEnd(settings, speed, q + 1, start, (hours ?? 0) * ratio);
    const night = settings.night;
    if (night && night.hours > 0) {
      // The night queue takes the step only when it lands it sooner; it never takes the owner's steps.
      const trial = new Map(nightUsed);
      const run = nightRun(Math.max(nightFree, ready), (hours ?? 0) * ratio, night.hours, trial);
      if (run.end < end) {
        for (const [k, v] of trial) nightUsed.set(k, v);
        const less: boolean = atLeast || unknown || nightAtLeast;
        nightFree = run.end + landed(-1, n.repo);
        nightAtLeast = less;
        out.set(n.id, { start: run.start, end: run.end, queue: -1, atLeast: less, nights: run.nights });
        continue;
      }
    }
    const less = atLeast || unknown || free[q]!.atLeast;
    // B-311: a step held only by its calendar wait leaves the queue free for the steps after it.
    const waiting = waitUntil > Math.max(free[q]!.at, depsReady);
    free[q] = { at: waiting ? free[q]!.at : end + landed(q, n.repo), atLeast: waiting ? free[q]!.atLeast : less };
    out.set(n.id, { start, end, queue: q + 1, atLeast: less });
  }
  return out;
}

/** The forecast of every open step, in the committed order (placement; unplaced steps last, by id), blockers first. */
export function forecast(
  nodes: readonly WorkGraphNode[],
  settings: ForecastSettings,
  speed: Speed,
  now: number,
): Forecast {
  const placed = nodes
    // F-170-T23: an implemented step has no work left (work_graph's rule, F-166-T34), so it is not scheduled.
    .filter((n) => n.kind === 'step' && n.state !== 'done' && n.status !== 'implemented')
    .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id));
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
  const low = schedule(open, settings, speed.medianRatio, now, landingMs, speed);
  const high = schedule(open, settings, speed.highRatio, now, landingMs, speed);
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
      start: l.start,
      end: l.end,
      endHigh: Math.max(l.end, high.get(n.id)!.end),
      atLeast: l.atLeast,
      critical: n.onCriticalPath,
      ...(l.missed ? { missed: l.missed } : {}),
    };
  });
  const sessions = new Map<number, ForecastSession>();
  const nights = new Map<number, ForecastNight>();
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
    for (const part of l.nights ?? []) {
      const night = nights.get(part.at) ?? { day: isoDay(part.at), items: [], hours: 0 };
      night.items.push(n.id);
      night.hours = Math.round((night.hours + part.hours) * 10) / 10;
      nights.set(part.at, night);
    }
  }
  return {
    items,
    sessions: [...sessions.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s),
    nights: [...nights.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n),
    last: items.length ? Math.max(...items.map((i) => i.endHigh)) : null,
  };
}

/**
 * F-170-T29 (owner 2026-12-10, "sure it's starting? starts now"): the steps sure to start: each is next in an agent
 * queue free now (the steps agents run take queues first, wherever they sit in the order) and that queue's hours left
 * today cover it (it lands before midnight, local time), with a known estimate. Every other step may wait.
 */
export function sureToStart(f: Forecast, queues: number, running: ReadonlySet<string>, now: number): Set<string> {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  let free = Math.max(1, queues) - f.items.filter((i) => running.has(i.id)).length;
  const out = new Set<string>();
  for (const i of f.items) {
    if (free <= 0) break;
    if (running.has(i.id) || i.lane !== 'agent' || i.queue < 1 || i.start > now) continue;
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

type AllowanceWords = Record<'tlAllowance' | 'tlAllowanceUnknown' | 'tlUpgraded', string>;

/**
 * F-170-T25: each queue's provider and what it runs at, in words: its weekly allowance in agent hours and how it was
 * found ("Q1 claude: 30 h landed in 7 days ÷ 40% of the week = 75 h a week, 10.7 h a day"), or that the allowance is
 * unknown and the queue keeps hours a day. Empty when no queue names a provider.
 */
export function allowanceText(speed: Speed, settings: ForecastSettings, now: number, t: AllowanceWords): string {
  const parts: string[] = [];
  for (let q = 1; q <= settings.queues; q++) {
    const p = settings.providers?.[q - 1];
    if (!p) continue;
    const a = speed.allowances?.[p];
    const perDay = Math.round(queueHoursPerDay(settings, speed, q, now) * 10) / 10;
    const head = `Q${q} ${p}`;
    if (!a?.weekHours) parts.push(`${head}: ${t.tlAllowanceUnknown.replace('{h}', String(perDay))}`);
    else
      parts.push(
        `${head}: ${t.tlAllowance
          .replace('{landed}', String(a.landed))
          .replace('{used}', String(a.used))
          .replace('{week}', String(a.weekHours))
          .replace('{h}', String(perDay))}`,
      );
  }
  if (!parts.length) return '';
  const u = settings.upgrade;
  return (
    parts.join(' · ') +
    (u
      ? ` · ${t.tlUpgraded.replace('{p}', u.provider).replace('{x}', String(u.factor)).replace('{n}', String(u.weeks)).replace('{from}', u.from)}`
      : '')
  );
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
  (a: Pick<AreaForecast, 'done' | 'implemented' | 'percent' | 'hoursLeft' | 'start' | 'end'>) => number | null
> = {
  done: (a) => a.done + a.implemented,
  percent: (a) => a.percent,
  hours: (a) => a.hoursLeft,
  start: (a) => a.start,
  end: (a) => a.end,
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
