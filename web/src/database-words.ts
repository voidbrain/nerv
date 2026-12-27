import type { TableCell, TableColumn, TableRow } from '@voidbrain/bricks/patterns';
import type { DatabaseCell, DatabaseTable, QueryResult, ReadOnlyWhy } from '../../src/database-view.ts';
import type { Language } from './language.ts';
import { RequestError } from './session.ts';

type Words = ReturnType<Language['t']>;

/** What the owner reads when the base refuses something about the database `path`; `asked` is what the field had. */
export function databaseProblem(t: Words, e: unknown, path: string, asked?: string): string {
  const status = e instanceof RequestError ? e.status : 0;
  if (!status) return t.tmOffline;
  const known: Record<string, string> = {
    write: t.dbWrite,
    closed: t.dbClosed,
    using: t.dbUsing,
    never: t.dbNever,
    primary: t.dbCheckout,
    phone: t.dbPhone,
    long: t.dbLong,
    unnoted: t.dbUnnoted,
    'not-allowed': t.dbNotAllowed,
    'no-card': t.dbNoCard,
    changed: t.dbOther,
    several: t.dbSeveral,
    slow: t.dbSlow,
    busy: t.dbBusy,
    'no-database': t.dbNoDatabase,
    'not-shown': asked === undefined ? t.fwNotShown : t.dbNotOpened,
    gone: t.fwGone,
    unread: t.fwUnread,
    off: t.tmSignIn,
  };
  const words = known[(e as RequestError).code ?? ''] ?? (e as Error).message;
  const name = (asked ?? path).replace(/["']$/, '').split('/').at(-1);
  return words.replace('{name}', () => name || t.dbTitle);
}

/** Why a database has no switch; empty for NERV's own, which the base's refusal names. */
export const lockedWords = (t: Words, why: ReadOnlyWhy | ''): string =>
  why === 'primary' ? t.dbCheckout : why === 'phone' ? t.dbPhone : '';

/** The places that are searched; one of the Files window beside them opens one file, by its path. */
export const SEARCHED = /^(?:nerv$|project:)/;
/** The name of a place that no list has. */
export const nameOf = (place: string): string => {
  const name = place.replace(/^project:/, '');
  return name === 'home' ? '~' : name === place ? name.charAt(0).toUpperCase() + name.slice(1) : name;
};

/** A result's columns for Bricks' table. */
export const heads = (of: QueryResult, sortable: boolean): TableColumn[] =>
  of.columns.map((label, i) => ({ id: String(i), label, sortable, nowrap: true }));

/** Bricks' table sorts what it holds; with its place as each cell's value a row stays where the database put it. */
export const drawn = (t: Words, of: QueryResult, down: boolean): TableRow[] =>
  of.rows.map((cells, n) => ({
    id: String(n),
    cells: Object.fromEntries(cells.map((c, i) => [String(i), cell(t, c)])),
    sort: Object.fromEntries(cells.map((_, i) => [String(i), down ? -n : n])),
  }));

/** The longest text a cell shows; the rest is its hint. */
const SHOWN = 120;
function cell(t: Words, value: DatabaseCell): TableCell {
  if (value === null) return 'NULL';
  if (typeof value === 'object') return t.dbBlob.replace('{n}', String(value.blob));
  return value.length > SHOWN ? { kind: 'text', label: `${value.slice(0, SHOWN)}…`, hint: value } : value;
}

export const count = (x: DatabaseTable): string => `${x.rows}${x.more ? '+' : ''}`;

export const tableListColumns = (t: Words): TableColumn[] => [
  { id: 'name', label: t.dbName },
  { id: 'rows', label: t.dbRows, align: 'end' },
];

export const tableListRows = (t: Words, tables: readonly DatabaseTable[]): TableRow[] =>
  tables.map((x) => ({
    id: x.name,
    cells: { name: x.name, rows: x.kind === 'view' ? t.dbView : x.rows === undefined ? '' : count(x) },
  }));

export const columnListColumns = (t: Words): TableColumn[] => [
  { id: 'name', label: t.dbColumn },
  { id: 'type', label: t.dbType },
  { id: 'key', label: t.dbKey },
];

export const columnListRows = (t: Words, table: DatabaseTable | undefined): TableRow[] =>
  (table?.columns ?? []).map((c) => ({
    id: c.name,
    cells: {
      name: c.name,
      type: c.type,
      key: [c.key ? t.dbPrimary : '', c.to ? `→ ${c.to}` : ''].filter(Boolean).join(', '),
    },
  }));
