/**
 * F-174-T82: writes of the Database window (docs/decisions/coding-database-panel.md, section 3).
 *
 * - `Permits`, in the service: the switch "Allow writes" for one sign-in and one database, and the one card it may run.
 * - `planned`, in the process that reads: SQLite names what a statement does, and tries it on a copy in memory.
 * - `written`, in a process of its own: runs the statement of the card, and only that, or changes nothing.
 */
import { createHash, randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { DatabaseSync, constants as c, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { allowed, DatabaseRefused, isOwn, MAX_ROWS, nothingIn, READS, resultOf } from './database-statement.ts';
import { bare, quoted, type QueryResult, type WriteAct, type WriteCard, type WriteResult } from './database-view.ts';

/** A switch that nobody uses goes off; a page that closes says so itself, when it can. */
const IDLE_MS = 30 * 60_000;
const MAX_PERMITS = 100;
/** A larger database is not copied to count rows. */
const MAX_COPY = 64 * 1024 * 1024;
const MAX_ACTS = 20;

/** What the card says, and which file it is about. */
export type Planned = Omit<WriteCard, 'card' | 'sql' | 'database' | 'moreActs'> & { file: string };
interface Card {
  id: string;
  sql: string;
  file: string;
  acts: WriteAct[];
  rows?: number;
}
interface Permit {
  owner: string;
  place: string;
  path: string;
  used: number;
  card?: Card;
}

export class Permits {
  private readonly all = new Map<string, Permit>();

  give(bearer: string, place: string, path: string): string {
    this.tidy();
    const [oldest] = this.all.keys();
    if (this.all.size >= MAX_PERMITS && oldest) this.all.delete(oldest);
    const grant = randomBytes(24).toString('base64url');
    this.all.set(grant, { owner: hashed(bearer), place, path, used: Date.now() });
    return grant;
  }
  end(grant: unknown, bearer: string): void {
    if (this.all.get(grant as string)?.owner === hashed(bearer)) this.all.delete(grant as string);
  }
  /** The switch that `input` names, when it is this sign-in's and for this database. */
  of(input: Record<string, unknown>, bearer: string): Permit {
    this.tidy();
    const permit = this.all.get(input.grant as string);
    if (permit?.owner !== hashed(bearer) || permit.place !== input.place || permit.path !== input.path)
      throw new DatabaseRefused('not-allowed');
    permit.used = Date.now();
    return permit;
  }
  /** Keeps what the owner is about to see; an earlier card runs no more. */
  card(permit: Permit, sql: string, database: string, { file, acts, ...shown }: Planned): WriteCard {
    const id = randomBytes(24).toString('base64url');
    permit.card = { id, sql, file, acts, ...(shown.rows !== undefined && { rows: shown.rows }) };
    const moreActs = acts.length - MAX_ACTS;
    return { card: id, sql, database, ...shown, acts: acts.slice(0, MAX_ACTS), ...(moreActs > 0 && { moreActs }) };
  }
  /** The card that was clicked, once. Any other card or statement ends it too. */
  take(input: Record<string, unknown>, bearer: string): Card {
    const permit = this.of(input, bearer);
    const { card } = permit;
    delete permit.card;
    if (!card || card.id !== input.card || card.sql !== input.sql) throw new DatabaseRefused('no-card');
    return card;
  }
  private tidy(): void {
    for (const [grant, { used }] of this.all) if (Date.now() - used > IDLE_MS) this.all.delete(grant);
  }
}
const hashed = (bearer: string): string => createHash('sha256').update(bearer).digest('hex');

/** All that a statement may do here beside reading. What is not in it never runs: settings, other files, transactions. */
const WRITES: ReadonlyMap<number, string> = new Map([
  [c.SQLITE_INSERT, 'INSERT'],
  [c.SQLITE_UPDATE, 'UPDATE'],
  [c.SQLITE_DELETE, 'DELETE'],
  [c.SQLITE_CREATE_TABLE, 'CREATE TABLE'],
  [c.SQLITE_CREATE_INDEX, 'CREATE INDEX'],
  [c.SQLITE_CREATE_VIEW, 'CREATE VIEW'],
  [c.SQLITE_CREATE_TRIGGER, 'CREATE TRIGGER'],
  [c.SQLITE_DROP_TABLE, 'DROP TABLE'],
  [c.SQLITE_DROP_VTABLE, 'DROP TABLE'],
  [c.SQLITE_DROP_INDEX, 'DROP INDEX'],
  [c.SQLITE_DROP_VIEW, 'DROP VIEW'],
  [c.SQLITE_DROP_TRIGGER, 'DROP TRIGGER'],
  [c.SQLITE_ALTER_TABLE, 'ALTER TABLE'],
  [c.SQLITE_REINDEX, 'REINDEX'],
  [c.SQLITE_ANALYZE, 'ANALYZE'],
]);
/** SQLite asks these itself while it alters a table or fills a search table. */
const INNER_PRAGMAS = /^(?:data_version|quick_check)$/i;
const ON_ROWS = /^(?:INSERT|UPDATE|DELETE|REINDEX)$/;
const HEAVY = /^(?:DROP|ALTER)/;

/** Hears from SQLite about each step of a statement, and lets through only what is named above. */
class Listener {
  private readonly acts: WriteAct[] = [];
  reads = false;
  writes = false;
  refused = false;
  constructor(db: DatabaseSync) {
    db.setAuthorizer((action, one, two) => {
      const act = WRITES.get(action);
      if (act) {
        this.writes = true;
        this.add(act, (action === c.SQLITE_ALTER_TABLE ? two : one) ?? '');
        return c.SQLITE_OK;
      }
      if (READS.includes(action)) this.reads = true;
      const inner = action === c.SQLITE_PRAGMA && INNER_PRAGMAS.test(one ?? '') && !two;
      const answer = inner ? c.SQLITE_OK : allowed(action, one);
      if (answer !== c.SQLITE_OK) this.refused = true;
      return answer;
    });
  }
  private add(act: string, on: string): void {
    if (!this.acts.some((a) => a.act === act && a.on === on)) this.acts.push({ act, on });
  }
  /** Dropping a table deletes its rows too, and a new index is filled: that is one act. */
  told(): WriteAct[] {
    const whole = new Set(this.acts.filter((a) => /^(?:DROP|CREATE)/.test(a.act)).map((a) => a.on));
    const all = this.acts.filter((a) => !(ON_ROWS.test(a.act) && whole.has(a.on)));
    // SQLite's own tables change with much else; alone, one is what the statement is about.
    const known = all.filter((a) => !/^sqlite_/i.test(a.on));
    return known.length ? known : all;
  }
}

/** The one statement, ready to run, with what it does. Refused when it is not one, only reads, or does what never runs. */
function prepared(db: DatabaseSync, sql: string): { statement: StatementSync; acts: WriteAct[] } {
  const heard = new Listener(db);
  let statement: StatementSync;
  try {
    statement = db.prepare(sql);
  } catch (e) {
    throw heard.refused ? new DatabaseRefused('never') : failed(e);
  }
  if (!nothingIn(sql.slice(statement.sourceSQL.length))) throw new DatabaseRefused('several');
  // VACUUM says nothing of itself, and may write another file.
  if (!heard.writes) throw heard.reads ? new DatabaseRefused('sql', 'This only reads.') : new DatabaseRefused('never');
  return { statement, acts: heard.told() };
}
const failed = (e: unknown): DatabaseRefused =>
  e instanceof DatabaseRefused ? e : new DatabaseRefused('sql', (e as Error).message.slice(0, 500));

/**
 * Runs it in a transaction that the caller ends. `changed` has what triggers, foreign keys and a DROP take along. With
 * `said` it runs only when it still does what the card said: a trigger may have come since.
 */
function run(
  db: DatabaseSync,
  sql: string,
  said?: readonly WriteAct[],
): { acts: WriteAct[]; changed: number; result: QueryResult } {
  const { statement, acts } = prepared(db, sql);
  if (said && inOrder(said) !== inOrder(acts)) throw new DatabaseRefused('changed');
  const one = (ask: string) => Number((db.prepare(ask).get() as { n: number | bigint }).n);
  try {
    const dropped = acts
      .filter((a) => a.act === 'DROP TABLE')
      .reduce((n, { on }) => n + one(`SELECT count(*) AS n FROM ${quoted(on)}`), 0);
    const before = one('SELECT total_changes() AS n');
    const result = resultOf(statement, MAX_ROWS);
    return { acts, changed: dropped + one('SELECT total_changes() AS n') - before, result };
  } catch (e) {
    throw failed(e);
  }
}

const inOrder = (acts: readonly WriteAct[]): string =>
  acts
    .map((a) => JSON.stringify([a.act, a.on]))
    .sort()
    .join();

/** In a statement, or in a table or trigger that another one sets off. */
const REPLACES = /\breplace\s+into\b|\b(?:or|conflict)\s+replace\b/i;
function canReplace(db: DatabaseSync, sql: string, acts: readonly WriteAct[]): boolean {
  if (REPLACES.test(bare(sql))) return true;
  const filled = new Set(acts.flatMap((a) => (/^(?:INSERT|UPDATE)$/.test(a.act) ? [a.on.toLowerCase()] : [])));
  const made = db.prepare("SELECT tbl_name, sql FROM sqlite_schema WHERE type IN ('table', 'trigger')").all();
  return made.some((x) => filled.has(String(x.tbl_name).toLowerCase()) && REPLACES.test(bare(String(x.sql ?? ''))));
}

const fileOf = async (path: string): Promise<string> => {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${dev}:${ino}`;
};

/** Both are in Node since a later 24, and not yet in its types; without them the card has no number of rows. */
type Copied = DatabaseSync & { serialize?: () => Uint8Array; deserialize?: (bytes: Uint8Array) => void };

/** What the card says. `db` is open for reading only; the statement is tried on a copy of it in memory. */
export async function planned(db: DatabaseSync, path: string, sql: string, tried: boolean): Promise<Planned> {
  const file = await fileOf(path);
  db.setAuthorizer(null);
  closedToWrites(db);
  const pages = db.prepare('SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()').get();
  const size = Number((pages as { n: bigint }).n);
  const said = (acts: WriteAct[]) => {
    db.setAuthorizer(null);
    return {
      acts,
      ...(canReplace(db, sql, acts) && { replaces: true as const }),
      heavy: acts.some((a) => HEAVY.test(a.act)),
      file,
    };
  };
  const copy = new DatabaseSync(':memory:') as Copied;
  try {
    if (!tried || size > MAX_COPY || !copy.deserialize) return said(prepared(db, sql).acts);
    if (size) {
      const bytes = (db as Copied).serialize!();
      // A database in WAL mode cannot live in memory; the copy is an ordinary one.
      bytes[18] = bytes[19] = 1;
      copy.deserialize(bytes);
    }
    copy.exec('BEGIN');
    const { acts, changed } = run(copy, sql);
    return { ...said(acts), rows: changed };
  } finally {
    copy.close();
  }
}

/**
 * A copy of NERV's own databases is read-only too: without a table or with another name for a column, what is closed in it
 * would be open.
 */
function closedToWrites(db: DatabaseSync): void {
  if (isOwn(db)) throw new DatabaseRefused('never');
}

/** For writing, and never a new file. */
const openWriting = (path: string): DatabaseSync =>
  new DatabaseSync(`${pathToFileURL(path).href}?mode=rw`, { readBigInts: true, timeout: 2000 });

export async function written(
  path: string,
  sql: string,
  card: { file?: string; rows?: number; acts?: WriteAct[] },
): Promise<WriteResult> {
  const file = await fileOf(path);
  if (card.file !== undefined && card.file !== file) throw new DatabaseRefused('changed');
  const db = openWriting(path);
  try {
    told(db, 'BEGIN IMMEDIATE');
    // Another file may have taken the name before it was open.
    if ((await fileOf(path)) !== file) throw new DatabaseRefused('changed');
    closedToWrites(db);
    const { changed, result } = run(db, sql, card.acts);
    if (card.rows !== undefined && card.rows !== changed) throw new DatabaseRefused('changed');
    db.setAuthorizer(null);
    told(db, 'COMMIT');
    return { ...result, changed };
  } finally {
    // Whatever is not committed goes with the connection.
    db.close();
  }
}
function told(db: DatabaseSync, sql: string): void {
  try {
    db.exec(sql);
  } catch (e) {
    throw failed(e);
  }
}

/** A write that was ended leaves its journal beside the database; the next one to open it for writing undoes the rest. */
export function settled(path: string): object {
  const db = openWriting(path);
  try {
    db.exec('BEGIN IMMEDIATE; ROLLBACK');
    return {};
  } finally {
    db.close();
  }
}
