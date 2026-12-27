/**
 * F-174-T18: the SQLite databases the Coding page reads (docs/decisions/coding-database-panel.md). Which ones is decided
 * here: those in a repository or worktree, by the rules of the Files window (src/files.ts), and NERV's own. Nothing here
 * can write, for three reasons of which each is enough for an ordinary statement:
 * - the file is opened read-only;
 * - SQLite asks `allowed` for every step of a statement as it reads it, and only reading passes. Read-only alone would let
 *   `VACUUM INTO` write a new file and `ATTACH` open any other one;
 * - there is one statement in one question.
 * A question runs in a process of its own: SQLite holds its thread, so only the end of the process ends a slow one.
 */
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, normalize, sep } from 'node:path';
import { DatabaseSync, constants, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { answerApart, askApart, NoAnswer, within } from './apart.ts';
import type { DatabaseUse } from './database-ledger.ts';
import {
  DATABASE_NAME,
  isPath,
  OWN_DATA,
  PAGE_ROWS,
  quoted,
  type DatabaseCell,
  type DatabaseColumn,
  type DatabasePlace,
  type DatabaseTable,
  type FoundAnywhere,
  type FoundDatabases,
  type PlaceKind,
  type QueryResult,
} from './database-view.ts';
import { filePlaces, filesOfProject, FilesRefused, shownFile, SQLITE_HEAD, type FileRoots } from './files.ts';

export interface DatabaseRoots extends FileRoots {
  /** NERV's data folder; the Files window shows nothing of it. */
  data: string;
}
type What = 'files' | 'find' | 'tables' | 'rows' | 'query';

const MAX_ROWS = 1000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CELL = 2000;
const MAX_SQL = 100_000;
const MAX_TABLES = 1000;
const MAX_COUNTED = 1_000_000;
/** All tables together; the ones after that show no number. */
const COUNT_MS = 2000;
const RUN_MS = 10_000;
const MAX_BUSY = 2;
/** A search in all places: it answers with what it found by then, and waits this long for the one before it. */
const FIND_MS = 6000;
const FIND_WAIT_MS = 4000;
const MAX_ANYWHERE = 300;
const PLACES_AT_ONCE = 16;
const CHILD_FLAG = '--nerv-database';
/** As long as a path may be, with quotes around it. */
const MAX_FIND = 4200;
/**
 * What is shown of NERV's own data: its database and the copy that a standby base keeps. Any other file there stays
 * closed, since it may hold sign-ins or keys, as native-auth.sqlite does; a new one is closed until it is named here.
 */
const OWN_SHOWN: readonly string[] = ['nerv.sqlite', 'coordinator-standby.sqlite'];
/**
 * Columns of NERV's own databases, and of a copy of one anywhere, that hold a key, a sign-in or an address that is one:
 * listed with their table, never read. A test compares this with the names in the tables that the code makes; a new
 * column with an ordinary name that holds one is added here by hand. Free text is shown as it is.
 */
export const CLOSED_COLUMNS: ReadonlySet<string> = new Set([
  'push_vapid.private_key',
  'push_subscriptions.endpoint',
  'push_subscriptions.p256dh',
  'push_subscriptions.auth',
  'worker_sessions.session',
  'worker_sessions.worker_key',
  'worker_sessions.owner_key',
  'worker_jobs.session',
  'worker_jobs.worker_key',
  'worker_jobs.owner_key',
  'worker_approvals.lease',
  'peer_approvals_used.token',
  'kaji_outbox_approvals.approval',
  'session_limit_targets.session_id',
  'session_pauses.session_id',
  // The session's ID again: the note's file name, and the session that took the pause.
  'session_pauses.note_path',
  'session_pauses.taken_by',
  'root_migrations.nonce',
  'root_migration_resource.nonce',
  'resource.nonce',
  'bootstrap_resource.nonce',
  'clients.hash',
  'tickets.hash',
  'panels.hash',
  'panel_tickets.hash',
]);
/**
 * A join by equal names reads a column without telling the authorizer: with a FULL JOIN … USING it showed a closed one
 * (tried 2026-12-27, SQLite 3.54.0). The words are refused wherever they stand, in a text or a comment too.
 */
const JOINS_BY_NAME = /\b(?:using|natural)\b/i;
/** A database with all tables of one of these is NERV's own or a copy: its store, and the file of its sign-ins. */
const OWN_TABLES = [
  ['push_vapid', 'registry'],
  ['identity', 'tickets', 'clients'],
];

const WHY = {
  'not-shown': [403, 'NERV does not show this.'],
  off: [403, 'Databases open only from the dashboard or a paired phone, while terminals are on.'],
  closed: [403, 'This reads a key or a sign-in of NERV, which is never shown. Name the other columns.'],
  using: [403, "On NERV's own data write ON for a join, not USING or NATURAL."],
  write: [403, 'This window only reads: the statement was not run.'],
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

export const databasePlaces = (roots: DatabaseRoots): DatabasePlace[] => [
  { id: OWN_DATA },
  ...roots.projects.map(({ id, label }) => ({ id: `project:${id}`, label })),
];
/** F-174-T86: a path may also lead to a place of the Files window that no search goes through, such as Documents. */
const openPlace = (roots: DatabaseRoots, id: unknown): DatabasePlace | undefined =>
  [...databasePlaces(roots), ...filePlaces(roots)].find((p) => p.id === id);

/** The first bytes of a SQLite file; undefined for any other. */
async function header(path: string): Promise<Buffer | undefined> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(100), 0, 100, 0);
    return bytesRead === 100 && buffer.toString('latin1', 0, 16) === SQLITE_HEAD ? buffer : undefined;
  } finally {
    await file.close();
  }
}

const named = (path: string): boolean => DATABASE_NAME.test(path);
async function databasesIn(
  roots: DatabaseRoots,
  place: string,
  wanted = named,
  limits: Parameters<typeof filesOfProject>[3] = {},
): Promise<FoundDatabases> {
  const { files, more } =
    place === OWN_DATA
      ? {
          files: (await readdir(roots.data, { withFileTypes: true }))
            .filter((e) => e.isFile() && OWN_SHOWN.includes(e.name) && wanted(e.name))
            .map((e) => e.name),
          more: false,
        }
      : await filesOfProject(roots, place, wanted, limits);
  const kept = await Promise.all(
    files.map(async (path) => {
      try {
        return !!(await header(await located(roots, place, path)));
      } catch {
        return false;
      }
    }),
  );
  return { files: files.filter((_, i) => kept[i]).sort(), more };
}

const KINDS: readonly PlaceKind[] = ['checkout', 'own', 'worktree', 'job'];
/** A repository's worktrees are "<repository>/<name>", a coding job's is named job-<id> (src/terminals.ts). */
const kindOf = (place: string): PlaceKind => {
  if (place === OWN_DATA) return 'own';
  const name = /\/(.*)$/.exec(place)?.[1];
  return name === undefined ? 'checkout' : name.startsWith('job-') ? 'job' : 'worktree';
};

/** F-174-T86: the databases of all places with `text` in their path or their place's name, the likeliest places first. */
async function findAnywhere(roots: DatabaseRoots, text: string, ms: number): Promise<FoundAnywhere> {
  const part = text.trim().toLowerCase();
  const places = databasePlaces(roots)
    .map(({ id, label }) => ({ place: id, ...(label && { label }), kind: kindOf(id) }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  const found: (FoundDatabases | undefined)[] = [];
  const until = Date.now() + ms;
  let next = 0;
  const search = async () => {
    while (Date.now() < until && next < places.length) {
      const n = next++;
      const { place, label } = places[n]!;
      const wanted = (path: string) =>
        DATABASE_NAME.test(path) && (path.toLowerCase().includes(part) || !!label?.toLowerCase().includes(part));
      // One that has gone meanwhile holds back no other.
      found[n] = await databasesIn(roots, place, wanted, { folders: Infinity, until }).catch(() => ({
        files: [],
        more: false,
      }));
    }
  };
  // A disk that does not answer holds back no more than this.
  await within(ms + 1000, Promise.all(Array.from({ length: PLACES_AT_ONCE }, search))).catch((e: unknown) => {
    if (!(e instanceof NoAnswer)) throw e;
  });
  const files = places.flatMap((at, n) => (found[n]?.files ?? []).map((path) => ({ ...at, path })));
  const unfinished = places.flatMap(({ label }, n) => (!found[n] || found[n].more ? [label ?? 'NERV'] : []));
  return {
    files: files.slice(0, MAX_ANYWHERE),
    more: files.length > MAX_ANYWHERE || unfinished.length > 0,
    unfinished,
  };
}

/** F-174-T86: where a path the owner gave is, when the Files window shows it and it is a database. */
async function findPath(roots: DatabaseRoots, text: string): Promise<FoundAnywhere> {
  const bare = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  const given = normalize(bare.startsWith('~/') ? join(roots.home, bare.slice(2)) : bare);
  /** The way from a folder, by its name or by where it really is; the longest is the innermost place. */
  const way = async (folder: string) => {
    const real = await realpath(folder).catch(() => folder);
    for (const top of [folder, real]) {
      if (given.toLowerCase().startsWith((top + sep).toLowerCase()))
        return given
          .slice(top.length + 1)
          .split(sep)
          .join('/');
    }
    return undefined;
  };
  const tops = [
    { place: OWN_DATA, folder: roots.data },
    ...roots.projects.map((p) => ({ place: `project:${p.id}`, folder: p.path })),
    { place: 'home', folder: roots.home },
  ];
  const ways = await Promise.all(tops.map(async ({ place, folder }) => ({ place, path: await way(folder) })));
  const [found] = ways
    .flatMap(({ place, path }) => (path ? [{ place, path }] : []))
    .sort((a, b) => a.path.length - b.path.length);
  if (!found) throw new DatabaseRefused('not-shown');
  const { place, path } = found;
  const at = await located(roots, place, path);
  if (!(await stat(at)).isFile() || !(await header(at))) throw new DatabaseRefused('no-database');
  const label = openPlace(roots, place)?.label;
  return { files: [{ place, path, ...(label && { label }) }], more: false, unfinished: [] };
}

/** The real path of a database that may be shown. */
async function located(roots: DatabaseRoots, place: string, path: string): Promise<string> {
  if (place !== OWN_DATA) {
    const at = await shownFile(roots, { place, path });
    // The same file may have its other name in NERV's own data, in a repository too.
    const info = await stat(at);
    if (info.isFile() && info.nlink > 1) throw new DatabaseRefused('not-shown');
    return at;
  }
  if (!OWN_SHOWN.includes(path)) throw new DatabaseRefused('not-shown');
  const at = join(await realpath(roots.data), path);
  if ((await realpath(at)) !== at) throw new DatabaseRefused('not-shown');
  return at;
}

const READS: readonly number[] = [
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
];
const READING_PRAGMAS = /^(?:table_(?:info|xinfo|list)|foreign_key_list|index_(?:list|info|xinfo))$/i;
const allowed = (action: number, what: string | null): number =>
  READS.includes(action) || (action === constants.SQLITE_PRAGMA && READING_PRAGMAS.test(what ?? ''))
    ? constants.SQLITE_OK
    : constants.SQLITE_DENY;
const allowedOfOwn = (action: number, what: string | null, column: string | null): number =>
  action === constants.SQLITE_READ && CLOSED_COLUMNS.has(`${what}.${column}`.toLowerCase())
    ? constants.SQLITE_DENY
    : allowed(action, what);

/** Of a database whose closed columns are kept closed: whether a view in it joins by equal names. */
interface Guarded {
  joins: boolean;
}

/**
 * SQLite makes two files beside a database in WAL mode as soon as anyone reads it, and leaves them when that one may not
 * write. A program that has it open has made them already; where they are missing nobody writes, and `immutable` reads
 * without them.
 */
async function openReading(path: string, place: string): Promise<{ db: DatabaseSync; guarded?: Guarded }> {
  const head = await header(path);
  if (!head) throw new DatabaseRefused('no-database');
  const still = head[18] === 2 && !existsSync(`${path}-wal`);
  const db = new DatabaseSync(still ? `${pathToFileURL(path).href}?mode=ro&immutable=1` : path, {
    readOnly: true,
    readBigInts: true,
    timeout: 2000,
  });
  const made = db.prepare("SELECT name, type, sql FROM sqlite_schema WHERE type IN ('table', 'view')").all() as {
    name: string;
    type: string;
    sql: string | null;
  }[];
  const tables = new Set(made.filter((x) => x.type === 'table').map((x) => x.name.toLowerCase()));
  const own = place === OWN_DATA || OWN_TABLES.some((all) => all.every((name) => tables.has(name)));
  db.setAuthorizer(own ? allowedOfOwn : allowed);
  // NERV makes no such view; one that was added to a copy would hide the words from the look at the statement.
  const joins = made.some((x) => x.type === 'view' && JOINS_BY_NAME.test(x.sql ?? ''));
  return { db, ...(own && { guarded: { joins } }) };
}

const cell = (value: unknown): DatabaseCell => {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return { blob: value.length };
  const text = String(value);
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text;
};

function resultOf(statement: StatementSync, max: number, ...values: (string | number)[]): QueryResult {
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

const columnsOf = (db: DatabaseSync, table: string): DatabaseColumn[] => {
  const keys = db.prepare('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)').all(table) as {
    from: string;
    table: string;
    to: string | null;
  }[];
  const columns = db.prepare('SELECT name, type, pk FROM pragma_table_xinfo(?)').all(table) as {
    name: string;
    type: string;
    pk: bigint;
  }[];
  return columns.map(({ name, type, pk }) => {
    const to = keys.find((k) => k.from === name);
    return {
      name,
      type,
      ...(pk && { key: true as const }),
      ...(to && { to: to.to ? `${to.table}.${to.to}` : to.table }),
    };
  });
};

function tablesOf(db: DatabaseSync): DatabaseTable[] {
  const until = Date.now() + COUNT_MS;
  const named = db
    .prepare(
      `SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY name LIMIT ${MAX_TABLES}`,
    )
    .all() as { name: string; type: 'table' | 'view' }[];
  /** One that is broken, or of an extension that is not here, still has its name in the list. */
  const read = <T>(get: () => T, none: T): T => {
    try {
      return get();
    } catch {
      return none;
    }
  };
  return named.map(({ name, type }) => {
    const count = () => {
      const some = `SELECT 1 FROM ${quoted(name)} LIMIT ${MAX_COUNTED + 1}`;
      return Number((db.prepare(`SELECT count(*) AS n FROM (${some})`).get() as { n: bigint }).n);
    };
    const rows = type === 'table' && Date.now() < until ? read(count, undefined) : undefined;
    return {
      name,
      kind: type,
      ...(rows !== undefined && {
        rows: Math.min(rows, MAX_COUNTED),
        ...(rows > MAX_COUNTED && { more: true as const }),
      }),
      columns: read(() => columnsOf(db, name), []),
    };
  });
}

function rowsOf(db: DatabaseSync, { table, offset, sort, down }: Asked): QueryResult {
  const known = db.prepare(`SELECT 1 FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ?`).get(table!);
  if (!known || (sort !== undefined && !columnsOf(db, table!).some((c) => c.name === sort)))
    throw new DatabaseRefused('gone');
  const order = sort === undefined ? '' : `ORDER BY ${quoted(sort)} ${down ? 'DESC' : 'ASC'}`;
  // Not LIMIT 100: whether more rows follow shows only by asking for one more.
  try {
    return resultOf(db.prepare(`SELECT * FROM ${quoted(table!)} ${order} LIMIT -1 OFFSET ?`), PAGE_ROWS, offset!);
  } catch (e) {
    throw mistake(e);
  }
}

/** Whether only spaces, semicolons and comments follow the one statement. Piece by piece, so no text is read twice. */
function nothingIn(rest: string): boolean {
  const piece = /[\s;]+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
  while (piece.lastIndex < rest.length) if (!piece.test(rest)) return false;
  return true;
}
function answerOf(db: DatabaseSync, sql: string): QueryResult {
  let statement: StatementSync;
  try {
    statement = db.prepare(sql);
  } catch (e) {
    throw mistake(e);
  }
  // SQLite reads the first statement and drops the rest without a word.
  if (!nothingIn(sql.slice(statement.sourceSQL.length))) throw new DatabaseRefused('several');
  try {
    return resultOf(statement, MAX_ROWS);
  } catch (e) {
    throw mistake(e);
  }
}
function mistake(e: unknown): DatabaseRefused {
  const said = (e as Error).message;
  if (/^access to .* is prohibited/.test(said)) return new DatabaseRefused('closed');
  if (/^not authorized|^authorization denied|readonly database/.test(said)) return new DatabaseRefused('write');
  return new DatabaseRefused('sql', said.slice(0, 500));
}

interface Asked {
  place: string;
  path?: string;
  table?: string;
  offset?: number;
  sort?: string;
  down?: boolean;
  sql?: string;
  text?: string;
  ms?: number;
}
function asked(what: What, input: Record<string, unknown>): Asked {
  const { place, path, table, offset, sort, down, sql, text } = input;
  if (what === 'find') {
    if (typeof text !== 'string' || text.length > MAX_FIND) throw new DatabaseRefused('gone');
    return { place: '', text };
  }
  if (typeof place !== 'string') throw new DatabaseRefused('gone');
  if (what === 'files') return { place };
  if (typeof path !== 'string' || !path) throw new DatabaseRefused('gone');
  if (what === 'tables') return { place, path };
  if (what === 'query') {
    if (typeof sql !== 'string' || sql.length > MAX_SQL) throw new DatabaseRefused('sql');
    return { place, path, sql };
  }
  if (typeof table !== 'string' || !Number.isSafeInteger(offset) || (offset as number) < 0)
    throw new DatabaseRefused('gone');
  if (sort !== undefined && typeof sort !== 'string') throw new DatabaseRefused('gone');
  return { place, path, table, offset: offset as number, ...(sort !== undefined && { sort, down: down === true }) };
}

let busy = 0;
/** One search at a time, beside the databases that are read; the one before may be about to end. */
let finding: Promise<void> | undefined;
/** Waits for the place and takes it in the same step, so that of many who wait only one goes on. Answers how to leave it. */
async function turn(signal?: AbortSignal): Promise<() => void> {
  const until = Date.now() + FIND_WAIT_MS;
  while (finding)
    await within(Math.max(0, until - Date.now()), finding).catch(() => {
      throw new DatabaseRefused('busy');
    });
  // Nobody waits for this one any more.
  if (signal?.aborted) throw new DatabaseRefused('busy');
  let end = () => {};
  finding = new Promise((done) => (end = done));
  return () => {
    finding = undefined;
    end();
  };
}
/** Asks in a process of its own; it ends after `ms`, or when `signal` says that nobody waits any more. */
export async function databaseApart(
  what: What,
  roots: DatabaseRoots,
  input: Record<string, unknown>,
  { ms = RUN_MS, findMs = FIND_MS, signal }: { ms?: number; findMs?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
  const request = { what, roots, asked: asked(what, input) };
  let leave = (): void => void busy--;
  if (what === 'find') {
    request.asked.ms = findMs;
    leave = await turn(signal);
  } else {
    const known =
      what === 'files' ? databasePlaces(roots).some((p) => p.id === input.place) : openPlace(roots, input.place);
    if (!known) throw new DatabaseRefused('gone');
    if (busy >= MAX_BUSY) throw new DatabaseRefused('busy');
    busy++;
  }
  type Heard = { done: unknown } | { refused: DatabaseRefused['code']; said: string };
  let asking: ReturnType<typeof askApart<Heard>>;
  try {
    const threads = what === 'find' ? PLACES_AT_ONCE : 4;
    asking = askApart<Heard>(import.meta.url, CHILD_FLAG, request, { ms, threads, ...(signal && { signal }) });
  } catch (e) {
    leave();
    throw e;
  }
  const { answer, gone } = asking;
  void gone.then(leave);
  const heard = await answer.catch((e: unknown) => {
    throw new DatabaseRefused(e instanceof NoAnswer ? 'slow' : 'unread');
  });
  if ('refused' in heard) throw new DatabaseRefused(heard.refused, heard.said);
  return heard.done;
}

async function answered(what: What, roots: DatabaseRoots, a: Asked): Promise<object> {
  if (what === 'files') return databasesIn(roots, a.place);
  if (what === 'find') return isPath(a.text!) ? findPath(roots, a.text!) : findAnywhere(roots, a.text!, a.ms!);
  const { db, guarded } = await openReading(await located(roots, a.place, a.path!), a.place);
  try {
    if (what === 'tables') return { tables: tablesOf(db) };
    if (guarded && (guarded.joins || JOINS_BY_NAME.test(a.sql ?? ''))) throw new DatabaseRefused('using');
    return what === 'rows' ? rowsOf(db, a) : answerOf(db, a.sql!);
  } finally {
    db.close();
  }
}
answerApart<{ what: What; roots: DatabaseRoots; asked: Asked }>(CHILD_FLAG, async ({ what, roots, asked }) => {
  try {
    return { done: await answered(what, roots, asked) };
  } catch (e) {
    if (e instanceof DatabaseRefused) return { refused: e.code, said: e.message };
    const code = e instanceof FilesRefused ? e.code : (e as NodeJS.ErrnoException).code;
    const refused = new DatabaseRefused(
      code === 'not-shown' ? 'not-shown' : code === 'gone' || code === 'ENOENT' ? 'gone' : 'unread',
    );
    return { refused: refused.code, said: refused.message };
  }
});

export interface Databases {
  roots: () => DatabaseRoots;
  /** Writes a look into the ledger and answers its sortie (src/database-ledger.ts). */
  record: (use: DatabaseUse) => Promise<string>;
}
/** The sortie of each device and database since NERV started: a look joins the one before it. */
const sorties = new WeakMap<Databases, Map<string, string>>();

async function recorded(databases: Databases, use: DatabaseUse): Promise<void> {
  const known = sorties.get(databases) ?? new Map<string, string>();
  sorties.set(databases, known);
  const key = JSON.stringify([use.device, use.label]);
  const sortieId = known.get(key);
  known.set(key, await databases.record({ ...use, ...(sortieId && { sortieId }) }));
}

/**
 * `/api/databases`: the places; `/files`, `/find`, `/tables`, `/rows` and `/query` take what they are about in the body.
 * `who` is asked again once the request has fully arrived, as for the Files window.
 */
export async function handleDatabaseRoute(
  databases: Databases,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  who: () => { device: string } | undefined,
  readBody: (req: IncomingMessage) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
): Promise<void> {
  try {
    if (!who()) throw new DatabaseRefused('off');
    const roots = databases.roots();
    const what = /^\/api\/databases\/(files|find|tables|rows|query)$/.exec(path)?.[1] as What | undefined;
    if (path === '/api/databases' && req.method === 'GET') return reply(200, { places: databasePlaces(roots) });
    if (!what || req.method !== 'POST') return reply(404, { error: 'Unknown operation.' });
    const input = await readBody(req);
    const device = who()?.device;
    if (!device) throw new DatabaseRefused('off');
    const left = new AbortController();
    res.once('close', () => left.abort());
    const from = Date.now();
    const note = async (ok: boolean, rows: number) => {
      if (what === 'files' || what === 'find') return;
      const place = openPlace(roots, input.place);
      if (!place || typeof input.path !== 'string') return;
      const label = `${place.label ?? 'NERV'} · ${input.path}`.slice(0, 180);
      const kind = what === 'tables' ? 'db.connect' : 'db.query';
      await recorded(databases, { kind, label, device, ms: Date.now() - from, rows, ok });
    };
    try {
      const done = (await databaseApart(what, roots, input, { signal: left.signal })) as object;
      const rows = 'tables' in done ? (done.tables as unknown[]) : 'rows' in done ? (done.rows as unknown[]) : [];
      await note(true, rows.length);
      reply(200, done);
    } catch (e) {
      if (e instanceof DatabaseRefused) await note(false, 0);
      throw e;
    }
  } catch (e) {
    if (!(e instanceof DatabaseRefused)) throw e;
    reply(e.status, { error: e.message, code: e.code });
  }
}
