import { dateTimeFormat } from './dates.ts';
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { Registry, canonical } from './kaji.ts';
import { sortieRef } from './brief.ts';
import { recordedMilestones } from './milestones.ts';
import { ROUTE_NAME } from './route-health.ts';
import type { RouteName } from './model.ts';
import { enteredChronicleLine } from './update-notes.ts';
/**
 * The base chronicle (F-054): one entry per local day, built only from milestones the agency recorded, never from a
 * model, so it cannot invent anything. This is the Simple version; the Eva retelling (F-054-T02) works from the same
 * entries. Every line names its source: a registry record or a sortie, so the owner can check it.
 *
 * Recorded today: a base enrolled, re-enrolled or revoked and a new main base (signed registry records, dated by the
 * time the root signed them), a pilot created (an approved `pilots.create` that ran), and the first action that ran on
 * another base (a remote action whose result says it ran without an error). Since F-054-T04 also, from that change on and
 * without backfill (src/milestones.ts): a base online for the first time, a base or model route down and back, and a
 * pilot promoted to a later stage.
 */
export type MilestoneKind =
  | 'base.enrolled'
  | 'base.reenrolled'
  | 'base.revoked'
  | 'base.main'
  | 'pilot.created'
  | 'remote.first'
  | 'base.online'
  | 'base.down'
  | 'base.back'
  | 'route.down'
  | 'route.back'
  | 'pilot.promoted'
  | 'nerv.updated';
export interface Milestone {
  /** When it happened, ISO 8601. */
  at: string;
  kind: MilestoneKind;
  /** The base or pilot it is about, as the owner named it. */
  subject: string;
  /** The base ID, the pilot's domain or the remote tool. */
  detail: string;
  /** Where it is recorded: `registry:<first 8 hex>`, a sortie's short ID or `milestone:<row id>`. */
  source: string;
}
export interface ChronicleDay {
  /** The owner's local date, YYYY-MM-DD. */
  day: string;
  milestones: Milestone[];
}
const KINDS = new Set<MilestoneKind>([
  'base.enrolled',
  'base.reenrolled',
  'base.revoked',
  'base.main',
  'pilot.created',
  'remote.first',
  'base.online',
  'base.down',
  'base.back',
  'route.down',
  'route.back',
  'pilot.promoted',
  'nerv.updated',
]);
/** The owner's local calendar date of an instant. */
export function localDay(at: string, timeZone: string): string {
  return dateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}
/**
 * Groups milestones by the owner's local day, newest day first and each day in the order things happened. A day with
 * nothing recorded has no entry. Milestones before `since` or with an unreadable time are left out.
 */
export function chronicleDays(milestones: Milestone[], timeZone: string, since?: Date): ChronicleDay[] {
  const days = new Map<string, Milestone[]>();
  const valid = milestones
    .filter((m) => KINDS.has(m.kind) && Number.isFinite(Date.parse(m.at)))
    .filter((m) => !since || Date.parse(m.at) >= since.getTime())
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.source.localeCompare(b.source));
  for (const m of valid) {
    const day = localDay(m.at, timeZone);
    days.set(day, [...(days.get(day) ?? []), m]);
  }
  return [...days].map(([day, list]) => ({ day, milestones: list })).sort((a, b) => b.day.localeCompare(a.day));
}
const words = {
  en: {
    title: 'Base chronicle',
    empty: 'Nothing recorded yet.',
    line: {
      'base.enrolled': (m: Milestone) => `${m.subject} (${m.detail}) joined the agency.`,
      'base.reenrolled': (m: Milestone) => `${m.subject} (${m.detail}) was enrolled again with a new key or address.`,
      'base.revoked': (m: Milestone) => `${m.subject} (${m.detail}) was revoked.`,
      'base.main': (m: Milestone) => `${m.subject} (${m.detail}) became the main base.`,
      'pilot.created': (m: Milestone) => `New pilot: ${m.subject}, for ${m.detail}.`,
      'remote.first': (m: Milestone) => `First action run on ${m.subject}: ${m.detail}.`,
      'base.online': (m: Milestone) => `${m.subject} (${m.detail}) came online for the first time.`,
      'base.down': (m: Milestone) => `${m.subject} (${m.detail}) stopped answering on the Kaji line.`,
      'base.back': (m: Milestone) => `${m.subject} answered again after ${m.detail} min.`,
      'route.down': (m: Milestone) => `The ${m.subject} went down.`,
      'route.back': (m: Milestone) => `The ${m.subject} came back after ${m.detail} min.`,
      'pilot.promoted': (m: Milestone) => `Pilot ${m.subject} promoted: ${m.detail.replaceAll('>', ' to ')}.`,
      'nerv.updated': (m: Milestone) => enteredChronicleLine(m.subject, m.detail, 'en'),
    },
  },
  it: {
    title: 'Cronaca della base',
    empty: 'Ancora nulla di registrato.',
    line: {
      'base.enrolled': (m: Milestone) => `La base ${m.subject} (${m.detail}) è entrata nell'agenzia.`,
      'base.reenrolled': (m: Milestone) =>
        `La base ${m.subject} (${m.detail}) è stata registrata di nuovo con una nuova chiave o un nuovo indirizzo.`,
      'base.revoked': (m: Milestone) => `La base ${m.subject} (${m.detail}) è stata revocata.`,
      'base.main': (m: Milestone) => `La base ${m.subject} (${m.detail}) è diventata la base principale.`,
      'pilot.created': (m: Milestone) => `Nuovo pilota: ${m.subject}, per ${m.detail}.`,
      'remote.first': (m: Milestone) => `Prima azione eseguita su ${m.subject}: ${m.detail}.`,
      'base.online': (m: Milestone) => `La base ${m.subject} (${m.detail}) è online per la prima volta.`,
      'base.down': (m: Milestone) => `La base ${m.subject} (${m.detail}) non risponde più sulla linea Kaji.`,
      'base.back': (m: Milestone) => `La base ${m.subject} risponde di nuovo dopo ${m.detail} min.`,
      'route.down': (m: Milestone) => `La ${m.subject} è caduta.`,
      'route.back': (m: Milestone) => `La ${m.subject} è tornata dopo ${m.detail} min.`,
      'pilot.promoted': (m: Milestone) => `Il pilota ${m.subject} è promosso: ${m.detail.replaceAll('>', ' a ')}.`,
      'nerv.updated': (m: Milestone) => enteredChronicleLine(m.subject, m.detail, 'it'),
    },
  },
};
/** The Simple chronicle as plain text: one block per day, each line with its source in brackets. */
export function composeChronicle(days: ChronicleDay[], language: 'it' | 'en'): string {
  const w = words[language];
  if (!days.length) return `${w.title}\n${w.empty}`;
  return [
    w.title,
    ...days.map((d) => [d.day, ...d.milestones.map((m) => `• ${w.line[m.kind](m)} [${m.source}]`)].join('\n')),
  ].join('\n\n');
}

/** F-054-T02: Writer-only Proto Chronicler pilot (Fuyutsuki). */
export const CHRONICLER_PILOT = {
  id: 'chronicler',
  name: 'Fuyutsuki',
  domain: 'chronicle',
  stage: 'prototype' as const,
  tools: [] as string[],
};

const SOURCE_TOKEN_RE = /\b(?:registry:[0-9a-f]{6,16}|milestone:[0-9]+|S-[0-9A-Za-z-]+)\b/g;
const BASE_ID_RE = /\b[A-Z]{2,10}-[0-9]{2,4}\b/g;

/**
 * Verifies an Eva lore retelling names only facts recorded on `day`:
 * every recorded source on `day` must appear, and no unrecorded source or base ID may be invented.
 */
export function verifyChronicleMentionsOnlyDayFacts(text: string, day: ChronicleDay): { ok: boolean; reason?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: 'Empty retelling.' };
  const allowedSources = new Set(day.milestones.map((m) => m.source));
  for (const src of allowedSources) {
    if (!trimmed.includes(src)) return { ok: false, reason: `Missing recorded source ${src}.` };
  }
  for (const cited of trimmed.match(SOURCE_TOKEN_RE) ?? []) {
    if (!allowedSources.has(cited)) return { ok: false, reason: `Invented or off-day source ${cited}.` };
  }
  const allowedTokens = new Set(
    day.milestones.flatMap((m) => [m.subject, m.detail, m.source].join(' ').match(BASE_ID_RE) ?? []),
  );
  for (const id of trimmed.match(BASE_ID_RE) ?? []) {
    if (!allowedTokens.has(id)) return { ok: false, reason: `Invented or off-day base/sortie ID ${id}.` };
  }
  return { ok: true };
}

/** Deterministic Eva lore chronicle in Fuyutsuki's voice, strictly grounded to each day's milestones. */
export function composeEvaChronicle(days: ChronicleDay[], language: 'it' | 'en'): string {
  const w = words[language];
  const header = language === 'it' ? 'Registro di Comando — Fuyutsuki' : 'Command Log — Fuyutsuki';
  if (!days.length) return `${header}\n${w.empty}`;
  const opener =
    language === 'it'
      ? (day: string) => `${day} — Dai registri di Terminal Dogma:`
      : (day: string) => `${day} — From the Terminal Dogma logs:`;
  return [
    header,
    ...days.map((d) => [opener(d.day), ...d.milestones.map((m) => `• ${w.line[m.kind](m)} [${m.source}]`)].join('\n')),
  ].join('\n\n');
}

/**
 * Builds the prompt for the approved Eva voice (register C: warm, immersive in-world narration with one dry line,
 * docs/design/chronicle-eva-voice.md). Pure builder so tests can assert on it; the model gets only the day's facts.
 */
export function buildEvaChroniclePrompt(day: ChronicleDay, language: 'it' | 'en'): string {
  const languageName = language === 'it' ? 'Italian' : 'English';
  return [
    `You are ${CHRONICLER_PILOT.name}, deputy commander keeping the day's log for the chronicle ` +
      `(writer-only pilot ${CHRONICLER_PILOT.id}, stage ${CHRONICLER_PILOT.stage}, tools: none).`,
    `Retell the day ${day.day} in ${languageName}, written natively in that language, never translated word for word.`,
    'Voice (approved, register C: warm, immersive in-world narration with one dry line): the agency is the ' +
      'organisation, its bases are installations, a test run is a drill, an outage is an incident on the night ' +
      'shift. The entry reads like a story from inside the organisation, never like a technical report: no field ' +
      'names, no bare lists, no cold technical tone. Dry wit is welcome; pathos comes from small human touches and ' +
      'the weight of keeping the place running, never from exclamation.',
    'Length: two to four sentences for the day, plus an optional closing line.',
    'Hard limits:',
    '- Every recorded source of the day must appear, written exactly as recorded (for example [registry:a1b2c3d4] ' +
      'or [S-20AB]).',
    '- Nothing may be named that the day does not record: no base, pilot, sortie, number or cause outside these facts.',
    '- Original wording only: never quote or reproduce any existing script or dialogue.',
    `Facts recorded for ${day.day} (milestones JSON):`,
    JSON.stringify(day.milestones),
  ].join('\n');
}
/** The quiet final line marking a fallback entry as the template, per language. */
const TEMPLATE_NOTE = {
  en: '(Template entry: not written by the local model.)',
  it: '(Voce dal template: non scritta dal modello locale.)',
} as const;

export interface ChronicleRetellOptions {
  /** Optional secondary model caller tried when the primary model throws (for example when it fails to load). */
  fallbackModel?: (prompt: string) => Promise<string>;
  /** Name of the primary writer model, returned as `writer` when it succeeds. */
  model?: string;
  /** Name of the fallback writer model, returned as `writer` when it succeeds. */
  fallbackModelName?: string;
}

/**
 * Retells one day's milestones using the writer-only Proto Chronicler pilot with the approved voice,
 * checking that the output names only the day's facts. Retries at most once on a failed check (or tries
 * the configured fallback model once when the primary model fails to load), falling back — labelled as
 * the template — when no grounded reply is produced.
 */
export async function retellChronicleDayWithPilot(
  day: ChronicleDay,
  askModel: (prompt: string) => Promise<string>,
  language: 'it' | 'en' = 'en',
  options?: ChronicleRetellOptions,
): Promise<{ text: string; grounded: boolean; fallback: boolean; writer?: string }> {
  const prompt = buildEvaChroniclePrompt(day, language);
  const accept = (reply: string, writer?: string) => {
    const check = verifyChronicleMentionsOnlyDayFacts(reply, day);
    return check.ok
      ? { result: { text: reply.trim(), grounded: true, fallback: false, ...(writer ? { writer } : {}) } }
      : { reason: check.reason ?? 'grounding check failed' };
  };

  let firstFailure: string | undefined;
  let primaryThrew = false;
  try {
    const attempt1 = accept(await askModel(prompt), options?.model);
    if (attempt1.result) return attempt1.result;
    firstFailure = attempt1.reason;
  } catch {
    primaryThrew = true;
  }

  if (primaryThrew && options?.fallbackModel) {
    try {
      const attempt2 = accept(await options.fallbackModel(prompt), options.fallbackModelName);
      if (attempt2.result) return attempt2.result;
    } catch {
      // Fall back to deterministic grounded Eva entry when the fallback model also fails.
    }
  } else if (!primaryThrew) {
    const retryPrompt = [
      prompt,
      `Your previous draft failed verification (${firstFailure ?? 'grounding check failed'}). ` +
        'Rewrite it staying strictly within the recorded facts above and citing every recorded source exactly as written.',
    ].join('\n\n');
    try {
      const attempt2 = accept(await askModel(retryPrompt), options?.model);
      if (attempt2.result) return attempt2.result;
    } catch {
      // Fall back to deterministic grounded Eva entry on model error.
    }
  }

  return {
    text: `${composeEvaChronicle([day], language)}\n\n${TEMPLATE_NOTE[language]}`,
    grounded: true,
    fallback: true,
    ...(options?.model || options?.fallbackModelName ? { writer: 'template' } : {}),
  };
}

/**
 * Stores one written Eva chronicle entry per (day, language) with its writer and verification flags.
 * Prompt text and conversation content are never stored here; the Simple chronicle never reads this table.
 */
export const CHRONICLE_EVA_SCHEMA = `
 CREATE TABLE IF NOT EXISTS chronicle_eva_entries(
   day TEXT NOT NULL,
   language TEXT NOT NULL,
   text TEXT NOT NULL,
   writer TEXT NOT NULL,
   grounded INTEGER NOT NULL,
   fallback INTEGER NOT NULL,
   written_at TEXT NOT NULL,
   PRIMARY KEY (day, language)
 );
 CREATE INDEX IF NOT EXISTS chronicle_eva_entries_day ON chronicle_eva_entries(day DESC, language);`;

export interface StoredEvaEntry {
  day: string;
  language: 'it' | 'en';
  text: string;
  writer: string;
  grounded: boolean;
  fallback: boolean;
  writtenAt: string;
}

const hasEvaChronicleTable = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chronicle_eva_entries'").get();

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the stored Eva chronicle entry for one day and language, if one has been written. */
export function readEvaChronicleEntry(
  db: DatabaseSync,
  day: string,
  language: 'it' | 'en',
): StoredEvaEntry | undefined {
  if (!hasEvaChronicleTable(db) || !DAY_PATTERN.test(day)) return undefined;
  const row = db
    .prepare(
      'SELECT day, language, text, writer, grounded, fallback, written_at FROM chronicle_eva_entries WHERE day=? AND language=?',
    )
    .get(day, language) as
    | {
        day: string;
        language: 'it' | 'en';
        text: string;
        writer: string;
        grounded: number;
        fallback: number;
        written_at: string;
      }
    | undefined;
  if (!row) return undefined;
  return {
    day: row.day,
    language: row.language,
    text: row.text,
    writer: row.writer,
    grounded: row.grounded !== 0,
    fallback: row.fallback !== 0,
    writtenAt: row.written_at,
  };
}

/**
 * Stores an Eva chronicle entry for one day and language. Existing entries are kept unchanged unless
 * `overwrite: true` is passed explicitly.
 */
export function saveEvaChronicleEntry(
  db: DatabaseSync,
  entry: StoredEvaEntry,
  options?: { overwrite?: boolean },
): StoredEvaEntry {
  if (!DAY_PATTERN.test(entry.day)) throw new Error(`Invalid chronicle day: ${entry.day}`);
  if (entry.language !== 'it' && entry.language !== 'en') {
    throw new Error(`Invalid chronicle language: ${String(entry.language)}`);
  }
  if (!entry.text.trim()) throw new Error('Chronicle entry text is required.');
  if (!entry.writer.trim()) throw new Error('Chronicle entry writer is required.');
  const writtenAt = new Date(Date.parse(entry.writtenAt)).toISOString();
  const verb = options?.overwrite ? 'INSERT OR REPLACE' : 'INSERT OR IGNORE';
  db.prepare(
    `${verb} INTO chronicle_eva_entries(day, language, text, writer, grounded, fallback, written_at) VALUES(?,?,?,?,?,?,?)`,
  ).run(
    entry.day,
    entry.language,
    entry.text.trim(),
    entry.writer.trim(),
    entry.grounded ? 1 : 0,
    entry.fallback ? 1 : 0,
    writtenAt,
  );
  return readEvaChronicleEntry(db, entry.day, entry.language) ?? { ...entry, writtenAt };
}

/**
 * Returns the stored Eva entry for a day and language without calling the model; when absent (or when
 * `overwrite: true` is explicitly requested), writes it through the Chronicler pilot and persists it.
 */
export async function ensureEvaChronicleDay(
  db: DatabaseSync,
  day: ChronicleDay,
  askModel: (prompt: string) => Promise<string>,
  language: 'it' | 'en' = 'en',
  options?: ChronicleRetellOptions & { overwrite?: boolean; now?: () => Date },
): Promise<StoredEvaEntry> {
  if (!options?.overwrite) {
    const existing = readEvaChronicleEntry(db, day.day, language);
    if (existing) return existing;
  }
  const result = await retellChronicleDayWithPilot(day, askModel, language, options);
  const writer = result.writer ?? (result.fallback ? 'template' : 'model');
  const writtenAt = (options?.now?.() ?? new Date()).toISOString();
  return saveEvaChronicleEntry(
    db,
    {
      day: day.day,
      language,
      text: result.text,
      writer,
      grounded: result.grounded,
      fallback: result.fallback,
      writtenAt,
    },
    { overwrite: options?.overwrite ?? false },
  );
}

const formatWriterLine = (entry: StoredEvaEntry) =>
  entry.fallback ? '' : entry.language === 'it' ? `\nscritto da ${entry.writer}` : `\nwritten by ${entry.writer}`;

/**
 * Composes the Eva chronicle for the given days, substituting any stored per-day Eva entry (with its writer)
 * and falling back to the deterministic Eva template for days not yet written. Never writes to the database.
 */
export function composeEvaChronicleWithStored(days: ChronicleDay[], language: 'it' | 'en', db: DatabaseSync): string {
  const header = language === 'it' ? 'Registro di Comando — Fuyutsuki' : 'Command Log — Fuyutsuki';
  if (!days.length) return composeEvaChronicle(days, language);
  const sections = days.map((d) => {
    const stored = readEvaChronicleEntry(db, d.day, language);
    if (stored) return `${stored.text}${formatWriterLine(stored)}`;
    const fallback = composeEvaChronicle([d], language);
    return fallback.startsWith(`${header}\n\n`) ? fallback.slice(header.length + 2) : fallback;
  });
  return [header, ...sections].join('\n\n');
}

export interface DashboardChronicleEntry {
  day: string;
  version: 'Simple' | 'Eva';
  text: string;
  sources: string[];
  writer?: string;
  language?: 'it' | 'en';
  fallback?: boolean;
  fallbackReason?: string;
}

/**
 * Builds the chronicle rows the dashboard renders. Simple entries never carry writer or language;
 * Eva entries carry writer, language and fallback metadata when using the template.
 */
export function dashboardChronicleEntries(
  days: ChronicleDay[],
  language: 'it' | 'en',
  version: 'Simple' | 'Eva',
  db?: DatabaseSync,
): DashboardChronicleEntry[] {
  const evaHeader = language === 'it' ? 'Registro di Comando — Fuyutsuki' : 'Command Log — Fuyutsuki';
  return days.map((d) => {
    const sources = d.milestones.map((m) => m.source);
    if (version === 'Simple') {
      return {
        day: d.day,
        version: 'Simple',
        text: composeChronicle([d], language),
        sources,
      };
    }
    const stored = db ? readEvaChronicleEntry(db, d.day, language) : undefined;
    if (stored) {
      return {
        day: d.day,
        version: 'Eva',
        text: stored.text,
        sources,
        writer: stored.writer,
        language: stored.language,
        fallback: stored.fallback,
        ...(stored.fallback ? { fallbackReason: 'model unavailable or check failed' } : {}),
      };
    }
    const raw = composeEvaChronicle([d], language);
    const text = raw.startsWith(`${evaHeader}\n\n`) ? raw.slice(evaHeader.length + 2) : raw;
    return {
      day: d.day,
      version: 'Eva',
      text,
      sources,
      writer: 'template',
      language,
      fallback: true,
      fallbackReason: 'not written yet',
    };
  });
}
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
/**
 * Reads the recorded milestones from the agency's database: the registry under the pinned root (each record's
 * signature checked again), approved pilots that were created, and per base the first remote action that ran.
 */
export function gatherMilestones(db: DatabaseSync, root?: string): Milestone[] {
  const out: Milestone[] = [];
  const names = new Map<string, string>();
  const enrolled = new Set<string>();
  if (root) {
    const registry = new Registry(db, root);
    for (const record of registry.records()) {
      const b = record.body;
      if (b.kind === 'enrol' && b.name) names.set(b.baseId, b.name);
      // The stored registry ID is the SHA-256 of the canonical signed record (Registry.add).
      const source = 'registry:' + createHash('sha256').update(canonical(record)).digest('hex').slice(0, 8);
      const subject = clip(names.get(b.baseId) ?? b.baseId, 40);
      if (b.kind === 'enrol') {
        out.push({
          at: b.issued,
          kind: enrolled.has(b.baseId) ? 'base.reenrolled' : 'base.enrolled',
          subject,
          detail: b.baseId,
          source,
        });
        enrolled.add(b.baseId);
      } else
        out.push({
          at: b.issued,
          kind: b.kind === 'main' ? 'base.main' : 'base.revoked',
          subject,
          detail: b.baseId,
          source,
        });
    }
  }
  const pilots = db
    .prepare(
      "SELECT a.sortie_id AS sortie, a.args AS args, e.created AS at FROM events e JOIN actions a ON a.id=e.action_id WHERE e.kind='action.done' AND a.tool='pilots.create' ORDER BY e.sequence",
    )
    .all() as { sortie: string; args: string; at: string }[];
  for (const p of pilots) {
    const args = JSON.parse(p.args) as { name?: unknown; id?: unknown; domain?: unknown };
    const name = typeof args.name === 'string' ? args.name : typeof args.id === 'string' ? args.id : 'a pilot';
    const domain = typeof args.domain === 'string' ? args.domain : '';
    out.push({
      at: p.at,
      kind: 'pilot.created',
      subject: clip(name, 40),
      detail: clip(domain, 80),
      source: sortieRef(p.sortie).trim(),
    });
  }
  // Per base, the earliest remote action whose result says it ran and did not fail.
  const remote = db
    .prepare(
      "SELECT base, tool, sortie_id AS sortie, MIN(done) AS at FROM kaji_outbox WHERE done IS NOT NULL AND json_valid(result) AND json_extract(result,'$.outcome')='grant' AND json_type(result,'$.error') IS NULL GROUP BY base",
    )
    .all() as { base: string; tool: string; sortie: string; at: string }[];
  for (const r of remote)
    out.push({
      at: r.at,
      kind: 'remote.first',
      subject: clip(names.get(r.base) ?? r.base, 40),
      detail: clip(r.tool, 80),
      source: sortieRef(r.sortie).trim(),
    });
  // F-054-T04: milestones recorded as they happen, from that change on.
  for (const r of recordedMilestones(db)) {
    const source = `milestone:${r.id}`;
    if (r.kind === 'pilot.promoted')
      out.push({ at: r.at, kind: r.kind, subject: clip(r.label || r.subject, 40), detail: r.detail, source });
    else if (r.kind === 'nerv.updated')
      out.push({ at: r.at, kind: r.kind, subject: r.subject.slice(0, 7), detail: r.detail, source });
    else if (r.kind === 'route.down' || r.kind === 'route.back')
      out.push({
        at: r.at,
        kind: r.kind,
        subject: ROUTE_NAME[r.subject as RouteName] ?? clip(r.subject, 40),
        detail: r.detail,
        source,
      });
    else
      out.push({
        at: r.at,
        kind: r.kind,
        subject: clip(names.get(r.subject) ?? r.subject, 40),
        detail: r.kind === 'base.back' ? r.detail : r.subject,
        source,
      });
  }
  return out;
}
