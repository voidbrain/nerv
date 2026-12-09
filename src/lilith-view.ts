/**
 * F-130-T11: Lilith, the owner's facts, on the workspace: the words and rows of the old dashboard's Lilith panel
 * (live.js renderLilith) for GET /api/memory, /api/memory/episodes and a fact's history. Plain TypeScript.
 */
import { formatDate } from './dates.ts';

export type LilithLanguage = 'en' | 'it';

export interface LilithFact {
  id: string;
  text: string;
  /** Who wrote it, and "tainted" when it came from untrusted content. */
  origin: string;
  shareable: boolean;
}

const WORDS = {
  en: {
    eva: 'Terminal Dogma · Lilith',
    simple: 'Memory',
    count: (n: number) => `${n} loaded facts`,
    none: 'No facts yet. Tell Misato something to remember, or add one here.',
    edit: 'Edit',
    save: 'Save',
    cancel: 'Cancel',
    forget: 'Forget',
    forgetSure: 'Forget it; the history is kept',
    shareable: 'Shareable',
    shareWhat: 'Local-only facts never reach a cloud model; shareable ones may.',
    history: 'History',
    newFact: 'New fact',
    placeholder: 'Add a fact about you',
    remember: 'Remember',
    editLabel: 'Edit this fact',
    summaries: 'Instrumentality · recent summaries',
    tainted: 'tainted',
    kinds: {
      created: 'created',
      edited: 'edited',
      forgotten: 'forgotten',
      shared: 'shareable',
      'local-only': 'local-only',
      tainted: 'tainted',
    } as Record<string, string>,
    tooLong: 'A fact is 1–500 characters.',
  },
  it: {
    eva: 'Terminal Dogma · Lilith',
    simple: 'Memoria',
    count: (n: number) => `${n} fatti caricati`,
    none: 'Nessun fatto per ora. Chiedi a Misato di ricordare qualcosa, o aggiungilo qui.',
    edit: 'Modifica',
    save: 'Salva',
    cancel: 'Annulla',
    forget: 'Dimentica',
    forgetSure: 'Dimenticalo; la cronologia resta',
    shareable: 'Condivisibile',
    shareWhat: 'I fatti solo locali non arrivano mai a un modello cloud; quelli condivisibili sì.',
    history: 'Cronologia',
    newFact: 'Nuovo fatto',
    placeholder: 'Aggiungi un fatto su di te',
    remember: 'Ricorda',
    editLabel: 'Modifica questo fatto',
    summaries: 'Instrumentality · riassunti recenti',
    tainted: 'non affidabile',
    kinds: {
      created: 'creato',
      edited: 'modificato',
      forgotten: 'dimenticato',
      shared: 'condivisibile',
      'local-only': 'solo locale',
      tainted: 'non affidabile',
    } as Record<string, string>,
    tooLong: 'Un fatto è lungo da 1 a 500 caratteri.',
  },
} as const;

/** The panel's words; the title in the Eva voice or the plain one. */
export function lilithWords(language: LilithLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...w, title: eva ? w.eva : w.simple };
}

/** The active facts as rows; anything malformed is left out. */
export function lilithFacts(body: unknown, language: LilithLanguage): LilithFact[] {
  if (!Array.isArray(body)) return [];
  const w = WORDS[language];
  return body.flatMap((f: Record<string, unknown>) =>
    f && typeof f.id === 'string' && typeof f.text === 'string' && f.status !== 'forgotten'
      ? [
          {
            id: f.id,
            text: f.text,
            origin: String(f.source ?? '') + (f.tainted ? ` · ${w.tainted}` : ''),
            shareable: f.shareable === true,
          },
        ]
      : [],
  );
}

/** The three newest summaries with text, as "day · summary". */
export function lilithEpisodes(
  body: unknown,
  language: LilithLanguage,
  when: { timeZone?: string; now?: Date } = {},
): string[] {
  if (!Array.isArray(body)) return [];
  return body
    .filter(
      (e: Record<string, unknown>) => e && typeof e.summary === 'string' && e.summary && typeof e.until === 'string',
    )
    .slice(0, 3)
    .map((e: Record<string, string>) => `${formatDate(e.until, language, when).short} · ${e.summary}`);
}

/** A fact's history, one line per change: when, what, who, the text then. */
export function lilithHistory(
  body: unknown,
  language: LilithLanguage,
  when: { timeZone?: string; now?: Date } = {},
): string[] {
  if (!Array.isArray(body)) return [];
  const w = WORDS[language];
  return body
    .filter((h: Record<string, unknown>) => h && typeof h.kind === 'string' && typeof h.created === 'string')
    .map((h: Record<string, string>) => {
      const at = formatDate(h.created, language, when);
      return `${at.short} ${at.time} · ${w.kinds[h.kind] ?? h.kind} · ${h.source ?? ''} · ${h.text ?? ''}`;
    });
}

/** A new or edited fact as the service takes it, or null when it is empty or too long. */
export function factText(value: string): string | null {
  const text = value.trim();
  return text && text.length <= 500 ? text : null;
}
