/** F-174-T18: what the base tells the Database window (src/database.ts), and the names its editor suggests. */

/** The place of NERV's own databases; every other one is a project of the Files window. */
export const OWN_DATA = 'nerv';
export const PAGE_ROWS = 100;

export interface DatabasePlace {
  id: string;
  /** None for NERV's own data: the page names it. */
  label?: string;
}
export interface FoundDatabases {
  /** From the place, with `/`. */
  files: string[];
  /** The search stopped before it saw everything. */
  more: boolean;
}
export type PlaceKind = 'checkout' | 'own' | 'worktree' | 'job';
/** F-174-T86: what a search in all places, or a path, found. */
export interface FoundAnywhere {
  files: { place: string; path: string; label?: string; kind?: PlaceKind }[];
  more: boolean;
  /** The names of the places that were not searched to the end. */
  unfinished: string[];
}
/** How a SQLite file is named; what it is its first bytes say. */
export const DATABASE_NAME = /\.(?:db3?|sqlite3?)$/i;
/** Whether the owner typed where a file is, not a part of its name. */
export const isPath = (text: string): boolean => /^["']?(?:~?\/|[a-z]:[\\/])/i.test(text.trim());
/** F-174-T82: one thing a statement does, in SQLite's words. */
export interface WriteAct {
  act: string;
  on: string;
}
/** Characters of one statement; a request with it has at most `MAX_REQUEST` bytes, six for each character. */
export const MAX_SQL = 20_000;
export const MAX_REQUEST = 6 * MAX_SQL + 4096;
/** Why a database has no switch: NERV's own or a copy, one of a main checkout, or a page that is not the dashboard. */
export type ReadOnlyWhy = 'own' | 'primary' | 'phone';
/** What the owner sees before a statement that writes runs. */
export interface WriteCard {
  card: string;
  sql: string;
  /** The place and the path of the database. */
  database: string;
  acts: WriteAct[];
  /** So many more are not in `acts`. */
  moreActs?: number;
  /** REPLACE may delete rows that are there, which `rows` does not count. */
  replaces?: true;
  /** It drops or alters something. */
  heavy: boolean;
  /** How many rows it would change; missing when that is not known. */
  rows?: number;
}
export interface WriteResult extends QueryResult {
  changed: number;
}
export interface DatabaseColumn {
  name: string;
  type: string;
  key?: true;
  /** The column it points to, as "table.column". */
  to?: string;
}
export interface DatabaseTable {
  name: string;
  kind: 'table' | 'view';
  /** None when they were not counted: a view, or the time was up. */
  rows?: number;
  /** There are more than `rows`. */
  more?: true;
  columns: DatabaseColumn[];
}
/** Shapes matching Bricks' `bx-schema-diagram` inputs without importing Angular into `src/`. */
export interface DiagramForeignKey {
  readonly table: string;
  readonly column?: string;
}
export interface DiagramColumn {
  readonly name: string;
  readonly type: string;
  readonly pk: boolean;
  readonly fk?: DiagramForeignKey;
}
export interface DiagramTable {
  readonly name: string;
  readonly columns: readonly DiagramColumn[];
}

/** Turns `/api/databases/tables` output into the tables `bx-schema-diagram` draws. */
export function schemaTables(tables: readonly DatabaseTable[]): DiagramTable[] {
  const names = new Set(tables.map((t) => t.name));
  const byLength = [...names].sort((a, b) => b.length - a.length);
  const fkOf = (to: string | undefined): DiagramForeignKey | undefined => {
    if (!to) return undefined;
    if (names.has(to)) return { table: to };
    const table = byLength.find((n) => to.startsWith(`${n}.`) && to.length > n.length + 1);
    if (table) return { table, column: to.slice(table.length + 1) };
    const dot = to.indexOf('.');
    return dot > 0 && dot < to.length - 1 ? { table: to.slice(0, dot), column: to.slice(dot + 1) } : { table: to };
  };
  return tables.map((t) => ({
    name: t.name,
    columns: t.columns.map((c) => {
      const fk = fkOf(c.to);
      return { name: c.name, type: c.type, pk: c.key === true, ...(fk && { fk }) };
    }),
  }));
}
/** Numbers come as text, with every digit. */
export type DatabaseCell = string | null | { blob: number };
export interface QueryResult {
  columns: string[];
  rows: DatabaseCell[][];
  /** There are more rows than came. */
  more: boolean;
  ms: number;
}

export interface Suggestion {
  kind: 'table' | 'column' | 'keyword';
  label: string;
  insert: string;
  detail?: string;
}

const KEYWORDS =
  'SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN EXISTS AS DISTINCT JOIN LEFT INNER CROSS ON USING GROUP BY HAVING ORDER ASC DESC LIMIT OFFSET UNION ALL EXCEPT INTERSECT WITH RECURSIVE CASE WHEN THEN ELSE END CAST COUNT SUM AVG MIN MAX COALESCE EXPLAIN QUERY PLAN VALUES'.split(
    ' ',
  );
/** Texts and remarks, also one that is not closed yet; a name in quotes is none. */
const SAID = /'(?:[^']|'')*(?:'|$)|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const NAME = String.raw`(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_$]*))`;
/** A keyword after a table is not its short name. */
const NAMED = new RegExp(
  String.raw`\b(?:from|join)\s+${NAME}(?:\s+(?:as\s+)?(?!(?:${KEYWORDS.join('|')})\b)${NAME})?`,
  'giu',
);
const DOT = new RegExp(String.raw`${NAME}\.[\p{L}\p{N}_$]*$`, 'u');

const plain = (quoted?: string, word?: string): string => (quoted ? quoted.replaceAll('""', '"') : (word ?? ''));
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
/** The statement without its texts and remarks. */
export const bare = (sql: string): string => sql.replace(SAID, ' ');
const written = (name: string): string =>
  /^[a-z_][a-z0-9_]*$/i.test(name) && !KEYWORDS.includes(name.toUpperCase()) ? name : quoted(name);

/** What fits at the end of `before`; `text` is the whole statement, whose tables may come after it. */
export function suggestions(before: string, text: string, tables: readonly DatabaseTable[]): Suggestion[] {
  const last = [...before.matchAll(SAID)].at(-1);
  if (last && last.index + last[0].length === before.length && !/^'[\s\S]*'$|\*\/$/.test(last[0])) return [];
  const named = [...bare(text).matchAll(NAMED)].flatMap((m) => {
    const table = tables.find((x) => same(x.name, plain(m[1], m[2])));
    return table ? [{ table, as: plain(m[3], m[4]) }] : [];
  });
  /** A name that several tables have comes once, with all of them behind it. */
  const columns = (list: readonly DatabaseTable[]): Suggestion[] => {
    const found = new Map<string, string[]>();
    for (const x of list) for (const c of x.columns) found.set(c.name, [...(found.get(c.name) ?? []), x.name]);
    return [...found].map(([name, of]) => ({
      kind: 'column',
      label: name,
      insert: written(name),
      detail: of.join(', '),
    }));
  };
  const dot = DOT.exec(before);
  if (dot) {
    const name = plain(dot[1], dot[2]);
    const table = named.find((n) => same(n.as, name))?.table ?? tables.find((x) => same(x.name, name));
    return table ? columns([table]) : [];
  }
  return [
    ...columns([...new Set(named.map((n) => n.table))]),
    ...tables.map((x) => ({ kind: 'table' as const, label: x.name, insert: written(x.name) })),
    ...KEYWORDS.map((word) => ({ kind: 'keyword' as const, label: word, insert: word })),
  ];
}
