import type { DatabaseSync } from 'node:sqlite';
import type { Lang } from './lang.ts';
import type { Ledger } from './ledger.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-142-T04: the one mark of a request that knows a picture (docs/decisions/vision-in-chat.md), kept with the request.
 * One rule: a request made from a marked one, or that reads one, is marked too (`keepWith`), and whatever leaves for
 * Telegram, another base or a cloud model asks whether its request is marked (`keptHere`). No other file reads the mark.
 */
const MARKS = `SELECT kind,payload FROM events WHERE sortie_id=? AND kind IN ('misato.request','sortie.kept')
  AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.kept') END='picture'`;
const CONVERSATIONS = `SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.conversation') END AS name
  FROM events WHERE sortie_id=? AND kind='misato.request'`;
const ON_CARD = 'SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?';

type Mark = { kind: string; payload: string };
const marks = (db: DatabaseSync, id: string) => db.prepare(MARKS).all(id) as Mark[];
export const isKept = (db: DatabaseSync, id: string): boolean => marks(db, id).length > 0;

/** Whether all it knows was given on Telegram, and was asked there: that much Telegram has already. */
function fromTelegram(db: DatabaseSync, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id)) return true;
  seen.add(id);
  const found = marks(db, id);
  const there = (db.prepare(CONVERSATIONS).all(id) as { name: string | null }[]).every((c) =>
    c.name?.startsWith('telegram:'),
  );
  return (
    there &&
    found.length > 0 &&
    found.every(({ kind, payload }) => {
      const { of, picture } = JSON.parse(payload) as { of?: string[]; picture?: unknown };
      // The mark of the opening alone says nothing of where it is from: the question that follows does.
      if (kind === 'sortie.kept' && !of?.length) return found.length > 1;
      return of?.length ? of.every((source) => fromTelegram(db, source, seen)) : !!picture;
    })
  );
}

/** The one question before something leaves: of these requests, or of these cards' requests, the ones kept here. */
export function keptHere(db: DatabaseSync, ids: string[], to?: 'telegram'): string[] {
  return ids.filter((id) => {
    const request = (db.prepare(ON_CARD).get(id) as { id: string } | undefined)?.id ?? id;
    return isKept(db, request) && !(to === 'telegram' && fromTelegram(db, request));
  });
}

/** The one way to pass the mark on: `id` was made from these requests, or has read them. */
export function keepWith(ledger: Pick<Ledger, 'db' | 'note'>, id: string, from: string[]): void {
  const known = marks(ledger.db, id).flatMap(({ payload }) => (JSON.parse(payload) as { of?: string[] }).of ?? []);
  const of = [...new Set(from)].filter((s) => s !== id && !known.includes(s) && isKept(ledger.db, s));
  if (of.length) ledger.note(id, 'sortie.kept', { kept: 'picture', route: 'local', of });
}

/** `sorties.open`; its mark is there before anyone can read it: `from`, what it is made from; `kept`, its own picture; `agent`, who signed it (F-256-T87): never
 * taken as typed by the owner. */
export const openRequest = (
  ledger: Ledger,
  ask: { title: string; source?: string; from?: string[]; kept?: 'picture'; agent?: string },
): string =>
  transaction(ledger.db, () => {
    const id = ledger.openSortie(ask.source ?? 'owner', ask.title, 'trusted');
    if (ask.kept) ledger.note(id, 'sortie.kept', { kept: ask.kept, route: 'local', of: [] });
    if (ask.agent) ledger.intake(id, `agent:${ask.agent}`, 'tainted');
    keepWith(ledger, id, ask.from ?? []);
    return id;
  });

const NOTICE = {
  it: 'Un controllo automatico ha una risposta per te sulla dashboard.',
  en: 'An automatic check has an answer for you on the dashboard.',
} satisfies Record<Lang, string>;
/** The line of an automatic check for the inbox, which Telegram and a standby get too. */
export const noticeOf = (db: DatabaseSync, id: string, line: string, language: Lang): string =>
  isKept(db, id) ? NOTICE[language] : line;
