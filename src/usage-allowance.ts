/**
 * F-170-T06: each agent provider's remaining allowance for the header's ring meters. The snapshots are the ones the
 * harness work-usage store keeps (project-harness:F-048: `allowances/<hash>.json`, one per observation, version 1); this
 * reads the newest per provider and turns each window into what a ring shows: the share used, the share an even pace
 * would have used by now, and a tone. Plain TypeScript, no framework.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { underTestRunner } from './slicer.ts';
import { isMonth } from './window-hold.ts';

/**
 * The harness work-usage store (project-harness:F-048): the server's usage rings and the queue supervisor read it.
 * B-583: under the test runner, unless a test names a store, it is a path that does not exist, never this machine's own.
 */
export const workUsageStore = (): string =>
  process.env.NERV_WORK_USAGE_STORE ??
  (underTestRunner()
    ? join(tmpdir(), 'nerv-test-no-usage-store')
    : join(homedir(), '.local', 'state', 'project-harness', 'work-usage'));

/** B-583: whether coding jobs write their usage: always, but in a test only to a store the test names. */
export const recordsWorkUsage = (): boolean => Boolean(process.env.NERV_WORK_USAGE_STORE) || !underTestRunner();

export interface AllowanceBucket {
  bucket: string;
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: string | null;
}
export interface AllowanceSnapshot {
  provider: string;
  observedAt: string;
  buckets: AllowanceBucket[];
  /** B-439-T09: windows the provider named without the share used: any of them may be used up. */
  unknown?: Omit<AllowanceBucket, 'usedPercent'>[];
  /** F-174-T05: readings of more than one account (`readAllowances`); which one this is of is not recorded. */
  mixed?: true;
}
export type UsageTone = 'ok' | 'warn' | 'danger';
export interface UsageWindow {
  bucket: string;
  /** S for the 5-hour session, W for the week, M for a month, else the bucket's first letter. */
  letter: string;
  windowMinutes: number | null;
  usedPercent: number;
  /** The share an even pace has used by now; null when the window or its reset is unknown. */
  expectedPercent: number | null;
  /** ok at or under the pace, warn up to 10 points over it, danger beyond (assumption, cheap to change). */
  tone: UsageTone;
  resetsAt: string | null;
  /** B-439-T01: the reading is older than its window or past its reset: unknown, not a current percentage. */
  stale: boolean;
}
/** B-439-T09: a window whose share the provider did not give, until its reset. */
export type UnknownWindow = Pick<UsageWindow, 'bucket' | 'letter' | 'windowMinutes' | 'resetsAt'>;
export interface UsageProvider {
  provider: string;
  observedAt: string;
  ageMinutes: number;
  /** Every window is stale: the header says "no reading since …" instead of rings. */
  stale: boolean;
  /** B-512-T01: instead of windows: a Codex job hit the usage limit (which window, and the share used, are not known). */
  limitHit?: CodexLimitHit;
  /** F-174-T05: more than one account writes readings, and none names its account. */
  mixed?: true;
  /** B-439-T06: the reading is over a day old while the provider ran jobs: the command that should write it. */
  silent?: string;
  windows: UsageWindow[];
  /** B-439-T09: Antigravity's Claude and GPT windows, told beside the rings, which are Gemini's. */
  others?: { windows: UsageWindow[]; unknown: UnknownWindow[] };
  /** B-439-T09: the windows named without a share. */
  unknown?: UnknownWindow[];
}

/** B-439-T06: the command that writes each provider's readings (docs/agents/work-usage-sources.md). */
const SOURCE_COMMAND: Record<string, string> = {
  claude:
    'the Claude Code statusLine in ~/.claude/settings.json (node <NERV checkout>/tools/work-usage.mjs claude-status)',
  codex: 'node <NERV checkout>/tools/work-usage.mjs collect-codex (NERV runs it every 30 minutes)',
  antigravity: 'agy usage --json (NERV runs it every 5 minutes)',
};
const DAY_MINUTES = 1440;

export interface SilentSource {
  provider: string;
  observedAt: string;
  ageMinutes: number;
  command: string;
}

/** The providers whose newest reading is over a day old although they started a job in the last day. */
export function silentSources(
  snapshots: AllowanceSnapshot[],
  lastJobStart: ReadonlyMap<string, string>,
  now: number,
): SilentSource[] {
  const out: SilentSource[] = [];
  for (const s of snapshots) {
    const ran = lastJobStart.get(s.provider);
    const ageMinutes = Math.max(0, Math.floor((now - Date.parse(s.observedAt)) / 60000));
    if (ageMinutes <= DAY_MINUTES || !ran || now - Date.parse(ran) > DAY_MINUTES * 60000) continue;
    out.push({
      provider: s.provider,
      observedAt: s.observedAt,
      ageMinutes,
      command: SOURCE_COMMAND[s.provider] ?? `the command that writes ${s.provider} readings`,
    });
  }
  return out;
}

/** B-439-T09: the provider name of Antigravity's Claude and GPT models, whose windows are apart from Gemini's. */
export const AGY_OTHERS = 'antigravity-others';
/** B-439-T09: why `agy usage` gave no limit: not found, signed out, no share for Gemini, or no readable answer. */
export type AgyNoReading = 'missing' | 'signed-out' | 'no-share' | 'failed';

/** B-439-T04: a runner with no allowance reading: 'local' has no quota at all, 'unknown' has a limit nobody reports. */
export interface NoLimit {
  provider: string;
  reason: 'local' | 'unknown';
  /** B-504-T01: 'cloud' = a cloud plan that has a quota whose kind is not read yet. */
  plan?: 'cloud';
  /** B-439-T09: why, when NERV asked Antigravity and got none. */
  why?: AgyNoReading;
}
/**
 * B-439-T05: one Console credit grant (config.json apiCredit.grants). `usedUsd` is what the Console showed spent at
 * `asOf` (UTC ISO); recorded claude-sdk spend after that counts on top. Here, not in config.ts, so the web bundle that
 * reads this module never pulls in config.ts and what it imports.
 */
export interface ApiCreditGrant {
  name: string;
  usd: number;
  /** The last day the grant is good, YYYY-MM-DD (UTC). */
  expires: string;
  usedUsd?: number;
  asOf?: string;
}
/** B-439-T05: one Console credit grant of the Claude API runner, with what is spent and left of it. */
export interface ApiGrantView {
  name: string;
  usd: number;
  expires: string;
  spentUsd: number;
  leftUsd: number;
  expired: boolean;
}
export type UsageView =
  | { state: 'ready'; providers: UsageProvider[]; noLimit: NoLimit[]; apiCredit: ApiGrantView[] }
  | { state: 'unavailable'; reason: string };

const cents = (n: number): number => Math.round(n * 100) / 100;

/**
 * B-439-T05: spent and left per grant, earliest expiry first. A grant starts from the Console figure the owner gave
 * (`usedUsd` at `asOf`); `spentSince(asOf)` is the recorded claude-sdk spend after that time (all of it for undefined).
 * A grant without `asOf` starts at the newest reading of any grant: what was spent before it is already inside that
 * figure; with no reading at all it counts all recorded spend.
 * Recorded spend fills the earliest-expiring grant first, then the next. An expired grant is left out and takes none.
 */
export function apiGrantView(
  grants: readonly ApiCreditGrant[],
  spentSince: (asOf?: string) => number,
  now: number,
): ApiGrantView[] {
  const live = grants
    .filter((g) => Date.parse(g.expires) + DAY_MINUTES * 60000 > now)
    .sort((a, b) => a.expires.localeCompare(b.expires));
  const newest = grants.reduce<string | undefined>(
    (n, g) => (g.asOf && (!n || Date.parse(g.asOf) > Date.parse(n)) ? g.asOf : n),
    undefined,
  );
  let allocated = 0;
  return live.map((g) => {
    const base = g.usedUsd ?? 0;
    const pool = Math.max(0, spentSince(g.asOf ?? newest) - allocated);
    const take = Math.min(pool, g.usd - base);
    allocated += take;
    const spentUsd = cents(base + take);
    return { name: g.name, usd: g.usd, expires: g.expires, spentUsd, leftUsd: cents(g.usd - spentUsd), expired: false };
  });
}

/** Runners the bar always names while they have no reading. */
const NO_LIMIT_RUNNERS: readonly NoLimit[] = [
  { provider: 'antigravity', reason: 'unknown' },
  { provider: 'qwen', reason: 'unknown', plan: 'cloud' }, // B-504-T01: the owner's Qwen is the cloud plan (F-232-T02)
];

/** B-512-T01: a Codex job that failed on the usage limit, with no later one through (src/queue-grants.ts codexLimitHit). */
export interface CodexLimitHit {
  at: string;
  /** null: not known. */
  resetAt: string | null;
}
/** Codex's shortest window: a limit hit with no known reset may be over after it. */
const CODEX_SHORTEST_MS = 300 * 60_000;

/** B-512-T01: whether the limit may still hold: until its reset, or with none known for the shortest window it could be. */
export const limitHolds = (hit: CodexLimitHit | null, now: number): hit is CodexLimitHit =>
  !!hit && (hit.resetAt ? Date.parse(hit.resetAt) : Date.parse(hit.at) + CODEX_SHORTEST_MS) > now;

const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const isStamp = (v: unknown): v is string => typeof v === 'string' && STAMP.test(v) && Number.isFinite(Date.parse(v));

/**
 * A version-1 allowance snapshot as the work-usage store writes it, or null when it is not one. The store wraps it as
 * {job, snapshot} (B-404); a bare snapshot is still read.
 */
export function readSnapshot(value: unknown): AllowanceSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const outer = value as Record<string, unknown>;
  const v = (Object.hasOwn(outer, 'snapshot') && Object.hasOwn(outer, 'job') ? outer.snapshot : outer) as Record<
    string,
    unknown
  >;
  if (!v || typeof v !== 'object') return null;
  if (v.version !== 1 || typeof v.provider !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(v.provider)) return null;
  if (!isStamp(v.observedAt) || !Array.isArray(v.buckets)) return null;
  const nameless = v.unknown ?? [];
  if (!Array.isArray(nameless) || !(v.buckets.length + nameless.length)) return null;
  const windowOf = (b: unknown) => {
    const x = (b ?? {}) as Record<string, unknown>;
    const minutes = x.windowMinutes;
    if (typeof x.bucket !== 'string' || !x.bucket || x.bucket.length > 64) return null;
    if (minutes !== null && (!Number.isSafeInteger(minutes) || (minutes as number) <= 0)) return null;
    if (x.resetsAt !== null && !isStamp(x.resetsAt)) return null;
    return { bucket: x.bucket, windowMinutes: minutes as number | null, resetsAt: x.resetsAt };
  };
  const buckets: AllowanceBucket[] = [];
  for (const b of v.buckets as unknown[]) {
    const window = windowOf(b);
    const used = (b as Record<string, unknown> | null)?.usedPercent;
    if (!window || typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return null;
    buckets.push({ ...window, usedPercent: used });
  }
  const unknown = nameless.map(windowOf);
  if (unknown.some((w) => !w)) return null;
  return {
    provider: v.provider,
    observedAt: v.observedAt,
    buckets,
    ...(unknown.length ? { unknown: unknown.map((w) => w!) } : {}),
  };
}

/** One account's window has one reset, give or take a rounding. */
const SAME_RESET_MS = 10 * 60_000;
/** Whether an older reading holds a window that still ran at the newest one, and ends at another time there. */
const otherAccount = (newest: AllowanceSnapshot, older: AllowanceSnapshot): boolean =>
  older.buckets.some((b) => {
    const same = newest.buckets.find((x) => x.bucket === b.bucket);
    // A window unused at that time had no reset of its own yet.
    if (!b.usedPercent) return false;
    if (!b.resetsAt || !same?.resetsAt || Date.parse(b.resetsAt) <= Date.parse(newest.observedAt)) return false;
    return Math.abs(Date.parse(b.resetsAt) - Date.parse(same.resetsAt)) > SAME_RESET_MS;
  });

/** B-436-T09: the readings already read, by file with its time and size: the store holds over a thousand. */
const readings = new Map<string, Map<string, { was: string; snap: AllowanceSnapshot | null }>>();

/** The newest snapshot per provider in the store's `allowances` folder; unreadable files are skipped. */
export function readAllowances(store: string): AllowanceSnapshot[] {
  const dir = join(store, 'allowances');
  const all: AllowanceSnapshot[] = [];
  const newest = new Map<string, AllowanceSnapshot>();
  const known = readings.get(dir);
  const current = new Map<string, { was: string; snap: AllowanceSnapshot | null }>();
  for (const name of readdirSync(dir)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const file = join(dir, name);
    let read = known?.get(name);
    try {
      const { mtimeMs, size } = statSync(file);
      const was = `${mtimeMs} ${size}`;
      if (read?.was !== was) read = { was, snap: readSnapshot(JSON.parse(readFileSync(file, 'utf8'))) };
    } catch {
      continue;
    }
    current.set(name, read);
    const { snap } = read;
    if (snap) all.push(snap);
    const seen = snap && newest.get(snap.provider);
    if (snap && (!seen || Date.parse(snap.observedAt) > Date.parse(seen.observedAt))) newest.set(snap.provider, snap);
  }
  readings.set(dir, current);
  return [...newest.values()]
    .map((s) => (all.some((x) => x.provider === s.provider && otherAccount(s, x)) ? { ...s, mixed: true as const } : s))
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

const letterOf = (b: Pick<AllowanceBucket, 'bucket' | 'windowMinutes'>): string => {
  if (b.windowMinutes === 300) return 'S';
  if (b.windowMinutes === 10080) return 'W';
  if (isMonth(b)) return 'M';
  return (/[a-z]/i.exec(b.bucket)?.[0] ?? '?').toUpperCase();
};

/** B-439-T01, B-439-T07: a reading older than its window, or past its reset, belongs to a window that is over. */
export function isStaleBucket(b: Omit<AllowanceBucket, 'usedPercent'>, observedAt: string, now: number): boolean {
  const ageMinutes = Math.max(0, Math.floor((now - Date.parse(observedAt)) / 60000));
  return (
    (b.windowMinutes !== null && ageMinutes > b.windowMinutes) || (b.resetsAt !== null && Date.parse(b.resetsAt) <= now)
  );
}

/** What one ring shows at `now` (ms). */
function usageWindow(b: AllowanceBucket, observedAt: string, now: number): UsageWindow {
  const stale = isStaleBucket(b, observedAt, now);
  let expected: number | null = null;
  if (b.windowMinutes !== null && b.resetsAt !== null) {
    const left = (Date.parse(b.resetsAt) - now) / 60000;
    expected = Math.round(Math.min(100, Math.max(0, (1 - left / b.windowMinutes) * 100)));
  }
  const over = expected === null ? 0 : b.usedPercent - expected;
  return {
    bucket: b.bucket,
    letter: letterOf(b),
    windowMinutes: b.windowMinutes,
    usedPercent: b.usedPercent,
    expectedPercent: expected,
    tone: over <= 0 ? 'ok' : over <= 10 ? 'warn' : 'danger',
    resetsAt: b.resetsAt,
    stale,
  };
}

/** The windows of a reading whose share is not known, while they last. */
const unknownWindows = (s: AllowanceSnapshot, now: number): UnknownWindow[] =>
  (s.unknown ?? [])
    .filter((b) => !isStaleBucket(b, s.observedAt, now))
    .map((b) => ({ bucket: b.bucket, letter: letterOf(b), windowMinutes: b.windowMinutes, resetsAt: b.resetsAt }));

/** What the header shows at `now` (ms). */
export function usageView(
  snapshots: AllowanceSnapshot[],
  now: number,
  lastJobStart: ReadonlyMap<string, string> = new Map(),
  grants: readonly ApiCreditGrant[] = [],
  spentSince: (asOf?: string) => number = () => 0,
  codexLimit: CodexLimitHit | null = null,
  agyState?: 'ok' | AgyNoReading,
): UsageView {
  const silent = new Map(silentSources(snapshots, lastJobStart, now).map((s) => [s.provider, s.command]));
  // B-512-T01: the newer of the Codex reading and a limit its job hit is what the header says.
  const reading = snapshots.find((s) => s.provider === 'codex');
  const hit =
    limitHolds(codexLimit, now) && !(reading && Date.parse(reading.observedAt) >= Date.parse(codexLimit.at))
      ? codexLimit
      : null;
  const others = snapshots.find((s) => s.provider === AGY_OTHERS);
  const mains = snapshots.filter((s) => s !== others);
  const shown = hit
    ? [...mains.filter((s) => s !== reading), { provider: 'codex', observedAt: hit.at, buckets: [] }]
    : mains;
  return {
    state: 'ready',
    apiCredit: apiGrantView(grants, spentSince, now),
    noLimit: NO_LIMIT_RUNNERS.filter((n) => !snapshots.some((s) => s.provider === n.provider)).map((n) => ({
      ...n,
      ...(n.provider === 'antigravity' && agyState && agyState !== 'ok' ? { why: agyState } : {}),
    })),
    providers: shown.map((s) => {
      const ageMinutes = Math.max(0, Math.floor((now - Date.parse(s.observedAt)) / 60000));
      // B-439-T03: a Codex reading lists its limits under default:* and codex:*; one window length shows once, default first.
      const seen = new Set<number>();
      const buckets =
        s.provider !== 'codex'
          ? s.buckets
          : [...s.buckets]
              .sort((a, b) => Number(b.bucket.startsWith('default:')) - Number(a.bucket.startsWith('default:')))
              .filter((b) => b.windowMinutes === null || (!seen.has(b.windowMinutes) && !!seen.add(b.windowMinutes)));
      const windows = buckets.map((b) => usageWindow(b, s.observedAt, now));
      const unknown = unknownWindows(s, now);
      return {
        provider: s.provider,
        observedAt: s.observedAt,
        ageMinutes,
        stale: windows.length + (s.unknown?.length ?? 0) > 0 && !unknown.length && windows.every((w) => w.stale),
        ...(hit && s.provider === 'codex' ? { limitHit: hit } : {}),
        ...(s.mixed ? { mixed: true as const } : {}),
        ...(silent.has(s.provider) ? { silent: silent.get(s.provider)! } : {}),
        windows,
        ...(unknown.length ? { unknown } : {}),
        ...(others && s.provider === 'antigravity'
          ? {
              others: {
                windows: others.buckets.map((b) => usageWindow(b, others.observedAt, now)),
                unknown: unknownWindows(others, now),
              },
            }
          : {}),
      };
    }),
  };
}
