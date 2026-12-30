import type { DatabaseSync } from 'node:sqlite';
import { NOT_SHOWN } from './kept-requests.ts';

/**
 * F-142-T04: what a picture said stays on the computer that read it (docs/decisions/vision-in-chat.md). Another base
 * gets each record of such a request, and of the later ones that know it: which one, what kind, when and how it ended,
 * with NOT_SHOWN in place of every word. The mark goes too, so the record stays hidden there.
 */
type Row = Record<string, unknown>;

/** The fields that say what a record is; any other text is taken for words. */
const PLAIN = new Set(
  (
    'actionId approvalId approvalIds baseId blocked closed conversation created decided decision effect ended executor ' +
    'expires id kept kind language model outcome pattern role route seat sequence sha256 sortieId source stage started ' +
    'status trust vote'
  ).split(' '),
);
const TOKEN = /^[\w:.@+-]{1,80}$/;
/** Free data, whose names and numbers can come from the picture as well. */
const FREE = new Set(['args', 'result', 'inputs']);

/** `value` without its words. */
export function withoutWords(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    if (key === 'tool' ? /^[a-z]+\.[\w.]{1,60}$/i.test(value) : PLAIN.has(key) && TOKEN.test(value)) return value;
    return value && NOT_SHOWN;
  }
  if (Array.isArray(value)) return key === 'result' ? [] : value.map((v) => withoutWords(v, key));
  if (!value || typeof value !== 'object') return key === 'result' ? null : value;
  if (FREE.has(key)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutWords(v, k)]));
}

const json = (text: unknown): string => {
  try {
    return JSON.stringify(withoutWords(JSON.parse(String(text))));
  } catch {
    return '{}';
  }
};

const MARKED = `SELECT 1 FROM events WHERE sortie_id=? AND kind='misato.request'
  AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.kept') END='picture' LIMIT 1`;
/** One of Misato's that is open and whose first record, which says what it is about, is not written yet. */
const NEW = `SELECT 1 FROM sorties s WHERE id=? AND source='misato' AND status='open'
  AND NOT EXISTS (SELECT 1 FROM events WHERE sortie_id=s.id AND kind='misato.request')`;
/** The records of a request that hold words, and how its number is found from each. */
const OF_REQUEST: Record<string, (db: DatabaseSync, row: Row) => unknown> = {
  sorties: (_, row) => row.id,
  events: (_, row) => row.sortie_id,
  actions: (_, row) => row.sortie_id,
  kaji_outbox: (_, row) => row.sortie_id,
  approvals: (db, row) =>
    (db.prepare('SELECT sortie_id AS id FROM actions WHERE id=?').get(String(row.action_id)) as Row | undefined)?.id,
};

/**
 * Each row as another base gets it, for one read of the database. One of a request about a picture has nothing there to
 * run, to approve or to go on with, because its words are missing: a base that takes over sees it as ended.
 */
export function rowsForBase(db: DatabaseSync): (table: string, row: Row) => Row {
  const known = new Map<string, boolean>();
  const isMarked = (id: string) => {
    if (!known.has(id)) known.set(id, !!db.prepare(MARKED).get(id));
    return known.get(id)!;
  };
  return (table, row) => {
    const id = OF_REQUEST[table]?.(db, row);
    if (typeof id !== 'string') return row;
    if (!isMarked(id)) {
      // Until NERV knows what it is about not even the title goes. The row goes again when the request ends.
      const title = table === 'sorties' || (table === 'events' && row.kind === 'sortie.opened');
      if (!title || !db.prepare(NEW).get(id)) return row;
      return table === 'sorties' ? { ...row, title: NOT_SHOWN } : { ...row, payload: json(row.payload) };
    }
    if (table === 'events') return { ...row, payload: json(row.payload) };
    if (table === 'actions') return { ...row, args: '{}', ballot: json(row.ballot) };
    if (table === 'approvals')
      return { ...row, card: json(row.card), ...(row.decision === null ? { expires: new Date(0).toISOString() } : {}) };
    if (table === 'kaji_outbox')
      return {
        ...{ ...row, args: '{}', request: NOT_SHOWN, done: row.done ?? row.created },
        result: row.result === null ? null : json(row.result),
      };
    const ended = row.status === 'open' ? { status: 'failed', closed: row.created } : {};
    return { ...row, title: NOT_SHOWN, ...ended };
  };
}

/** A request as another base reads it when it asks for one. */
export function recordForBase<S, E>(found: { sortie: S; events: E[] }): { sortie: S; events: E[] } {
  const marked = (found.events as { kind?: string; payload?: { kept?: string } }[]).some(
    (e) => e.kind === 'misato.request' && e.payload?.kept === 'picture',
  );
  return marked ? (withoutWords(found) as { sortie: S; events: E[] }) : found;
}
