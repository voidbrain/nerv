/** F-174-T18, F-174-T82: what reading and writing one statement of the Database window have in common. */
import { constants, type DatabaseSync, type StatementSync } from 'node:sqlite';
import { MAX_SQL, type DatabaseCell, type QueryResult } from './database-view.ts';

export const MAX_ROWS = 1000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CELL = 2000;

const WHY = {
  'not-shown': [403, 'NERV does not show this.'],
  off: [403, 'Databases open only from the dashboard or a paired phone, while terminals are on.'],
  closed: [403, 'This reads a key or a sign-in of NERV, which is never shown. Name the other columns.'],
  using: [403, "On NERV's own data write ON for a join, not USING or NATURAL."],
  write: [403, 'This window only reads: the statement was not run.'],
  never: [403, 'NERV does not run this here.'],
  primary: [403, 'This database belongs to a main checkout, where nothing is written. Open it in a worktree.'],
  phone: [403, 'Only the dashboard on this Mac writes to a database.'],
  long: [400, `A statement has at most ${MAX_SQL.toLocaleString('en')} characters.`],
  unnoted: [503, 'NERV could not write this down in its ledger, so nothing was written.'],
  'not-allowed': [403, 'Allow writes is off for this database.'],
  'no-card': [409, 'This is not the statement of the card any more.'],
  changed: [409, 'The database has changed since the card: nothing was written.'],
  gone: [404, 'It is not there.'],
  'no-database': [400, 'This is no SQLite database.'],
  several: [400, 'One statement at a time.'],
  sql: [400, 'SQLite does not understand this.'],
  unread: [503, 'This could not be read.'],
  busy: [503, 'Two databases are being read already.'],
  // No 504: the page takes that for a NERV that does not answer.
  slow: [422, 'This took longer than 10 seconds and was ended.'],
} as const;

export class DatabaseRefused extends Error {
  readonly status: number;
  readonly code: keyof typeof WHY;
  /** `said`: SQLite's own words, for a mistake in the statement. */
  constructor(code: keyof typeof WHY, said?: string) {
    super(said ?? WHY[code][1]);
    this.status = WHY[code][0];
    this.code = code;
  }
}

export const READS: readonly number[] = [
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
];
const READING_PRAGMAS = /^(?:table_(?:info|xinfo|list)|foreign_key_list|index_(?:list|info|xinfo))$/i;
export const allowed = (action: number, what: string | null): number =>
  READS.includes(action) || (action === constants.SQLITE_PRAGMA && READING_PRAGMAS.test(what ?? ''))
    ? constants.SQLITE_OK
    : constants.SQLITE_DENY;

const cell = (value: unknown): DatabaseCell => {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return { blob: value.length };
  const text = String(value);
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text;
};

export function resultOf(statement: StatementSync, max: number, ...values: (string | number)[]): QueryResult {
  const from = Date.now();
  statement.setReturnArrays(true);
  const columns = statement.columns().map((c) => c.name);
  const rows: DatabaseCell[][] = [];
  let [bytes, more] = [0, false];
  for (const row of statement.iterate(...values) as Iterable<unknown>) {
    if ((more = rows.length === max || bytes > MAX_BYTES)) break;
    const cells = (row as unknown[]).map(cell);
    bytes += cells.reduce<number>((n, c) => n + (typeof c === 'string' ? c.length : 8), 0);
    rows.push(cells);
  }
  return { columns, rows, more, ms: Date.now() - from };
}

/** Whether only spaces, semicolons and comments follow the one statement. Piece by piece, so no text is read twice. */
export function nothingIn(rest: string): boolean {
  const piece = /[\s;]+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
  while (piece.lastIndex < rest.length) if (!piece.test(rest)) return false;
  return true;
}
export function mistake(e: unknown): DatabaseRefused {
  const said = (e as Error).message;
  if (/^access to .* is prohibited/.test(said)) return new DatabaseRefused('closed');
  if (/^not authorized|^authorization denied|readonly database/.test(said)) return new DatabaseRefused('write');
  return new DatabaseRefused('sql', said.slice(0, 500));
}

/**
 * A database with all tables of one of these is NERV's own or a copy. One of its own names is enough, so that a copy
 * that was changed stays one; the last three are ordinary names, which only together are the file of the sign-ins.
 */
const OWN_TABLES = [
  ['push_vapid'],
  ['push_subscriptions'],
  ['worker_sessions'],
  ['kaji_outbox_approvals'],
  ['panel_tickets'],
  ['root_migrations'],
  ['identity', 'tickets', 'clients'],
];
export function isOwn(db: DatabaseSync): boolean {
  const made = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
  const tables = new Set(made.map((x) => x.name.toLowerCase()));
  return OWN_TABLES.some((all) => all.every((name) => tables.has(name)));
}
