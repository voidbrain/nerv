/**
 * F-122-T04: producer-neutral alerts (🚦 Coordinator SOLUTION.md, "Alert contract", alerts/1). A producer's MCP tool
 * answers a snapshot of the alerts open now; this file reads it (the envelope, or Grover's bare array as its legacy
 * form), classifies each alert by its producer's night-class table and writes the delivery lines. Pure: no SQLite, no
 * network. The ledger is src/store-alerts.ts, the poller src/alert-poller.ts.
 */

export type AlertLevel = 'warn' | 'bad';

/** One alert as alerts/1 defines it, after validation. */
export interface Alert {
  key: string;
  since: number;
  level: AlertLevel;
  /** Control characters stripped, at most MESSAGE_MAX characters: the producer's text is untrusted. */
  message: string;
  scope?: string;
  subject?: { type: string; id: string };
  context?: Record<string, string | number | boolean | null>;
  repeat?: { n: number; at: number };
  /** Default true; false records the clear in the inbox only (F-122-T06). */
  announceClear: boolean;
}

/** A snapshot read: the producer kind (selects the night-class table), the valid alerts and how many were skipped. */
export interface AlertSnapshot {
  producer: string;
  alerts: Alert[];
  skipped: number;
}

export const MESSAGE_MAX = 300;
export const KEY_MAX = 200;
const SCOPE_MAX = 60;

/** One producer the poller reads: a registered MCP server id (the instance), its alerts tool and how often. */
export interface AlertProducer {
  server: string;
  tool: string;
  pollSeconds: number;
}
export interface AlertsConfig {
  producers: AlertProducer[];
}
export const DEFAULT_POLL_SECONDS = 60;
/** SOLUTION.md, "Heartbeat and producer fallback": a producer never assumes a longer interval than this. */
export const MAX_POLL_SECONDS = 600;
const MIN_POLL_SECONDS = 30;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validateAlertsConfig(value: unknown): AlertsConfig {
  const fail = (): never => {
    throw new Error(
      `Invalid alerts: {"producers": [{"server": "grover", "tool": "grover_alerts", "pollSeconds": ${DEFAULT_POLL_SECONDS}}]}, pollSeconds ${MIN_POLL_SECONDS} to ${MAX_POLL_SECONDS}, each server once.`,
    );
  };
  const v = value as Record<string, unknown>;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'producers')) fail();
  if (!Array.isArray(v.producers) || v.producers.length > 20) fail();
  const producers = (v.producers as unknown[]).map((p): AlertProducer => {
    const r = p as Record<string, unknown>;
    if (
      !r ||
      typeof r !== 'object' ||
      Array.isArray(r) ||
      Object.keys(r).some((k) => !['server', 'tool', 'pollSeconds'].includes(k)) ||
      typeof r.server !== 'string' ||
      !ID.test(r.server) ||
      typeof r.tool !== 'string' ||
      !ID.test(r.tool)
    )
      fail();
    const poll = r.pollSeconds ?? DEFAULT_POLL_SECONDS;
    if (typeof poll !== 'number' || !Number.isInteger(poll) || poll < MIN_POLL_SECONDS || poll > MAX_POLL_SECONDS)
      fail();
    return { server: r.server as string, tool: r.tool as string, pollSeconds: poll as number };
  });
  if (new Set(producers.map((p) => p.server)).size !== producers.length) fail();
  return { producers };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (s: string, max: number) =>
  s
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()
    .slice(0, max);

function flatContext(v: unknown): Alert['context'] | undefined | null {
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const out: NonNullable<Alert['context']> = {};
  for (const [k, x] of Object.entries(v)) {
    if (x !== null && typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') return null;
    out[k] = typeof x === 'string' ? clean(x, SCOPE_MAX) : x;
  }
  return out;
}

/** One entry of the snapshot, or null when it does not match alerts/1 (skipped and counted, never blocking the rest). */
function readAlert(v: unknown, legacy: boolean): Alert | null {
  if (!isObject(v)) return null;
  const { key, since, level, message } = v;
  if (typeof key !== 'string' || !key || key.length > KEY_MAX || /\s/.test(key)) return null;
  if (typeof since !== 'number' || !Number.isSafeInteger(since) || since <= 0) return null;
  if (level !== 'warn' && level !== 'bad') return null;
  if (typeof message !== 'string' || !clean(message, MESSAGE_MAX)) return null;
  let context = flatContext(v.context);
  if (context === null) return null;
  let scope: string | undefined;
  let subject: Alert['subject'];
  if (legacy) {
    // SOLUTION.md, "How the producers map": Grover's roomId is the scope, potId (or the key) names the subject, and
    // both stay in context for Grover's own rule.
    const { roomId, potId } = v;
    if (roomId !== undefined && typeof roomId !== 'string') return null;
    if (potId !== undefined && potId !== null && typeof potId !== 'string') return null;
    if (roomId) scope = clean(roomId, SCOPE_MAX) || undefined;
    const [kind, id] = key.split(':');
    subject =
      typeof potId === 'string' && potId
        ? { type: 'pot', id: clean(potId, SCOPE_MAX) }
        : (kind === 'probe' || kind === 'agent') && id
          ? { type: kind, id: clean(id, SCOPE_MAX) }
          : undefined;
    context = {
      ...context,
      ...(typeof roomId === 'string' ? { roomId: clean(roomId, SCOPE_MAX) } : {}),
      ...(potId !== undefined ? { potId: typeof potId === 'string' ? clean(potId, SCOPE_MAX) : null } : {}),
    };
  } else {
    if (v.scope !== undefined) {
      if (typeof v.scope !== 'string') return null;
      scope = clean(v.scope, SCOPE_MAX) || undefined;
    }
    if (v.subject !== undefined) {
      const s = v.subject;
      if (!isObject(s) || typeof s.type !== 'string' || typeof s.id !== 'string') return null;
      subject = { type: clean(s.type, SCOPE_MAX), id: clean(s.id, SCOPE_MAX) };
    }
  }
  let repeat: Alert['repeat'];
  if (v.repeat !== undefined) {
    const r = v.repeat;
    if (!isObject(r) || !Number.isSafeInteger(r.n) || (r.n as number) < 1 || !Number.isSafeInteger(r.at)) return null;
    repeat = { n: r.n as number, at: r.at as number };
  }
  if (v.announceClear !== undefined && typeof v.announceClear !== 'boolean') return null;
  return {
    key,
    since,
    level,
    message: clean(message, MESSAGE_MAX),
    ...(scope ? { scope } : {}),
    ...(subject ? { subject } : {}),
    ...(context && Object.keys(context).length ? { context } : {}),
    ...(repeat ? { repeat } : {}),
    announceClear: v.announceClear !== false,
  };
}

/**
 * Reads a producer's answer (the tool's text, JSON). The envelope `{contract: "alerts/1", producer, alerts}`, or a bare
 * array read as Grover's legacy form. Throws when the answer is not one of them (a failed poll: it clears nothing).
 */
export function parseAlertSnapshot(text: string): AlertSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('the answer is not JSON');
  }
  let producer: string, entries: unknown[], legacy: boolean;
  if (Array.isArray(value)) {
    producer = 'grover';
    entries = value;
    legacy = true;
  } else if (isObject(value)) {
    const contract = value.contract;
    if (typeof contract !== 'string' || !/^alerts\/\d+$/.test(contract)) throw new Error('the answer is not alerts/1');
    if (contract !== 'alerts/1') throw new Error(`unknown contract ${contract.slice(0, 20)}`);
    if (typeof value.producer !== 'string' || !ID.test(value.producer)) throw new Error('the answer names no producer');
    if (!Array.isArray(value.alerts)) throw new Error('the answer has no alerts list');
    producer = value.producer.toLowerCase();
    entries = value.alerts;
    legacy = false;
  } else throw new Error('the answer is not alerts/1');
  const alerts: Alert[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    const a = readAlert(entry, legacy);
    const id = a ? `${a.key}@${a.since}` : '';
    if (!a || seen.has(id)) skipped++;
    else {
      seen.add(id);
      alerts.push(a);
    }
  }
  return { producer, alerts, skipped };
}

/**
 * Serious or minor during quiet hours, by the producer's table in 🚦 Coordinator SOLUTION.md ("Night classes per
 * producer"), never by `level` alone. An unknown producer, key shape or missing fact is serious. A new row there is a
 * new line here and in its test, in the same change.
 */
export function seriousAtNight(producer: string, a: Pick<Alert, 'key' | 'level' | 'context'>): boolean {
  const [kind] = a.key.split(':');
  if (producer === 'grover') {
    if (kind === 'probe' && /^probe:[^:]+:(below|above)$/.test(a.key)) {
      const probeKind = a.context?.probeKind;
      if (probeKind === 'air_temperature' || probeKind === 'water_temperature' || probeKind === 'water_level')
        return false;
      return true;
    }
    if (kind === 'feed') return a.level === 'bad';
    // F-122-T08: timer:<id> and stuck:<actuatorId> (an output that may still be on) are serious at night.
    if (kind === 'timer' || kind === 'stuck') return true;
    if (kind === 'agent') return false;
    return true;
  }
  if (producer === 'fpvbuddy') return !/^battery:[^:]+:storage$/.test(a.key);
  return true;
}

/** Project names as the owner writes them (`grover` → Grover). */
const PRODUCER_NAMES: Record<string, string> = {
  grover: 'Grover',
  fpvbuddy: 'FPVBuddy',
  openbando: 'OpenBando',
  hobo: 'Hobo',
};
export const producerName = (producer: string) =>
  Object.hasOwn(PRODUCER_NAMES, producer)
    ? PRODUCER_NAMES[producer]!
    : producer.charAt(0).toUpperCase() + producer.slice(1);

export type AlertEvent = 'raised' | 'escalated' | 'repeat' | 'cleared';

const WORDS = {
  en: { escalated: 'worse', repeat: 'reminder', cleared: 'cleared after' },
  it: { escalated: 'peggiorato', repeat: 'promemoria', cleared: 'risolto dopo' },
} as const;

/** `2 h 10 min`, `45 min`, `under 1 min` (`meno di 1 min`). */
export function lasted(ms: number, language: 'it' | 'en'): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return language === 'it' ? 'meno di 1 min' : 'under 1 min';
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60),
    min = minutes % 60;
  const unit = language === 'it' ? 'g' : 'd';
  return [days ? `${days} ${unit}` : '', hours ? `${hours} h` : '', min ? `${min} min` : ''].filter(Boolean).join(' ');
}

/**
 * The delivery line (SOLUTION.md, "Delivery expectations"): `<Producer> · <scope>: <message>`, or `<Producer>:
 * <message>` without a scope. An escalation, a reminder and a clear say so after the label; a clear says how long the
 * episode lasted.
 */
export function alertLine(
  producer: string,
  a: { scope?: string | null; message: string },
  event: AlertEvent,
  language: 'it' | 'en',
  durationMs = 0,
): string {
  const label = producerName(producer) + (a.scope ? ` · ${a.scope}` : '');
  const w = WORDS[language];
  const what =
    event === 'raised' ? '' : event === 'cleared' ? ` ${w.cleared} ${lasted(durationMs, language)}` : ` ${w[event]}`;
  return `${label}${what}: ${a.message}`;
}
