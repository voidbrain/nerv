/**
 * F-254-T02 (docs/decisions/pwa-offline.md, sections 1 and 2): which views the installed app saves on the phone, what it
 * keeps of each, when the base counts as away, and the words for a saved view's age. Plain TypeScript: the page's
 * Session and its IndexedDB store use it, the node tests run it.
 */

/** One saved view: its last successful answer, replaced whole. */
export interface ViewRecord {
  view: string;
  /** The base the answer came from; empty where the page does not know one. */
  base: string;
  savedAt: number;
  data: unknown;
}

/** Where saved views live; the page gives IndexedDB, a test gives a map. */
export interface ViewStore {
  get(view: string): Promise<ViewRecord | undefined>;
  put(record: ViewRecord): Promise<void>;
}

/** A saved view older than this is dropped (14 days: an old dashboard is worse than none). */
export const RETENTION_MS = 14 * 86_400_000;
/** The saved views together stay under this (20 MB); the oldest go first. */
export const TOTAL_CAP_BYTES = 20 * 1024 * 1024;

/** The allow-list: a view is saved only when its path is here. `fields`: only these top-level fields are kept. */
interface Entry {
  fields?: readonly string[];
  /** Arrays named here keep their last `n` items (the conversation's last 50 messages). */
  last?: Readonly<Record<string, number>>;
}

const ENTRIES: Readonly<Record<string, Entry>> = {
  'live-index/graph': {},
  'live-index/queue-batches': {},
  'live-index/step-landings': {},
  'live-index/queues-ran': {},
  'live-index/landing': {},
  'live-index/baselines': {},
  'live-index/views': {},
  'live-index/notes': {},
  'live-index/rules': {},
  'queues/agents': {},
  'queues/health': {},
  'queues/nights': {},
  'queues/controls': {},
  'queues/window': {},
  inbox: {},
  bases: {},
  chat: { last: { messages: 50 } },
};

/** Field names that are never kept, at any depth: credentials of any kind. */
const NEVER =
  /^(token|[a-z]*Token|secret|[a-z]*Secret|ticket|[a-z]*Ticket|password|credential|authorization|sessionId)$/;

/** The allow-list entry for a read's path (its query is ignored), if there is one. */
function entryFor(path: string): Entry | undefined {
  return Object.hasOwn(ENTRIES, path.split('?')[0]!) ? ENTRIES[path.split('?')[0]!] : undefined;
}

export const savesView = (path: string): boolean => entryFor(path) !== undefined;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (!NEVER.test(k)) out[k] = scrub(v);
    return out;
  }
  return value;
}

/**
 * What the phone keeps of an answer: the listed fields only, no credential at any depth. Undefined where the view is
 * not on the list or marks itself private: then nothing is saved.
 */
export function keptData(path: string, data: unknown): unknown {
  const entry = entryFor(path);
  if (!entry || !data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const answer = data as Record<string, unknown>;
  if (answer.private === true) return undefined;
  const kept: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(answer)) {
    if (entry.fields && !entry.fields.includes(k)) continue;
    const n = entry.last?.[k];
    kept[k] = n !== undefined && Array.isArray(v) ? v.slice(-n) : v;
  }
  return scrub(kept);
}

/** True when a read's status means the base is away rather than answering: shown from the saved view. */
export const isAway = (status: number): boolean => [0, 408, 429, 502, 503, 504].includes(status);

/** True when a saved view is too old to show. */
export const tooOld = (record: ViewRecord, now: number): boolean => now - record.savedAt > RETENTION_MS;

/** The records to drop so that the rest are under the cap and the age limit: expired ones, then the oldest. */
export function dropped(records: readonly { view: string; savedAt: number; bytes: number }[], now: number): string[] {
  const drop = records.filter((r) => now - r.savedAt > RETENTION_MS).map((r) => r.view);
  const left = records.filter((r) => !drop.includes(r.view)).sort((a, b) => b.savedAt - a.savedAt);
  let total = 0;
  for (const r of left) {
    total += r.bytes;
    if (total > TOTAL_CAP_BYTES) drop.push(r.view);
  }
  return drop;
}

/** "saved 2 h ago": the age of a saved view in words. */
export function ageText(savedAt: number, now: number, language: 'en' | 'it'): string {
  const minutes = Math.max(0, Math.floor((now - savedAt) / 60_000));
  const it = language === 'it';
  if (minutes < 1) return it ? 'salvato adesso' : 'saved just now';
  if (minutes < 60) return it ? `salvato ${minutes} min fa` : `saved ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return it ? `salvato ${hours} h fa` : `saved ${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (it) return `salvato ${days} ${days === 1 ? 'giorno' : 'giorni'} fa`;
  return `saved ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** The offline mark's line: the base is not reachable, this is what the phone saved; it tries again by itself. */
export function offlineText(savedAt: number, now: number, language: 'en' | 'it'): string {
  const age = ageText(savedAt, now, language);
  return language === 'it'
    ? `Offline: NERV non risponde. Vedi i dati salvati (${age}). Riprova da sola.`
    : `Offline: NERV is not answering. You see what was saved (${age}). It tries again by itself.`;
}
