/**
 * F-216-T15: pure parsing of failure places from compiler and test output lines (tsc, eslint, node --test, vitest,
 * playwright, swift, including colour codes and Windows paths). Decides nothing about files on disk or in Git.
 */

export interface FailurePlace {
  path: string;
  line: number;
  column?: number;
  start: number;
  end: number;
}

/** Where a resolved failure place opens, decided by the service for one job's commit. */
export type FailureLinkTarget =
  | { kind: 'changes'; path: string; fileIndex: number; modified: boolean }
  | { kind: 'file'; path: string; place: string }
  | { kind: 'github'; path: string; url: string };

export interface FailureLine {
  line: string;
  places: FailurePlace[];
}

export type LinkedSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; place: FailurePlace; target: FailureLinkTarget; href: string };

export interface FailureLinkWords {
  fpOpenChanges: string;
  fpOpenChangesCol: string;
  fpOpenFile: string;
  fpOpenFileCol: string;
  fpOpenGithub: string;
  fpOpenGithubCol: string;
}

const DEFAULT_WORDS: Record<'en' | 'it', FailureLinkWords> = {
  en: {
    fpOpenChanges: 'Open {path}, line {line}, in Changes',
    fpOpenChangesCol: 'Open {path}, line {line}, column {col}, in Changes',
    fpOpenFile: 'Open {path}, line {line}, in the file viewer',
    fpOpenFileCol: 'Open {path}, line {line}, column {col}, in the file viewer',
    fpOpenGithub: 'Open {path}, line {line}, on GitHub',
    fpOpenGithubCol: 'Open {path}, line {line}, column {col}, on GitHub',
  },
  it: {
    fpOpenChanges: 'Apri {path}, riga {line}, in Modifiche',
    fpOpenChangesCol: 'Apri {path}, riga {line}, colonna {col}, in Modifiche',
    fpOpenFile: 'Apri {path}, riga {line}, nel visualizzatore file',
    fpOpenFileCol: 'Apri {path}, riga {line}, colonna {col}, nel visualizzatore file',
    fpOpenGithub: 'Apri {path}, riga {line}, su GitHub',
    fpOpenGithubCol: 'Apri {path}, riga {line}, colonna {col}, su GitHub',
  },
};

const MAX_POS = 10_000_000;
export const MAX_FAILURE_PATHS = 200;
export const MAX_FAILURE_PATH_LENGTH = 1024;
export const MAX_FAILURE_PLACES_BODY = 32_768;

// CSI, OSC and two-byte ESC terminal colour/link sequences.
const ANSI = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

/** Removes terminal ANSI colour and escape codes from text. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

// Non-local URLs, URI schemes and Node built-in stack frames that must never be parsed as file places.
const SKIP_SPANS =
  /(?:https?|wss?|ftp|ssh|git):\/\/[^\s'"<>)}\]]+|\bfile:\/\/(?!\/)[^\s'"<>)}\]]+|\b(?:mailto|javascript|data):[^\s'"<>)}\]]+|\bnode:[A-Za-z0-9_./-]+(?::\d+){0,2}/gi;

// Path (optional file:///, optional Windows drive, segments ending in a letter-led extension) + line/col form:
// It starts only where a path can start: tried at every letter, a long line without a place took seconds.
//   1. path(line,col)                   (tsc classic)
//   2. path: line N, col M              (eslint compact)
//   3. path:line[:col]                  (tsc pretty, eslint unix, node --test, vitest, playwright, swift, prose)
const PLACE_RE =
  /(?<![A-Za-z0-9_./\\:@+~-])(file:\/\/)?((?:\/[A-Za-z]:\/|[A-Za-z]:[\\/])?[A-Za-z0-9_./\\@+~-]+\.[A-Za-z][A-Za-z0-9]{0,9})(?:\((\d{1,7}),(\d{1,7})\)|:\s+line\s+(\d{1,7}),\s*col\s+(\d{1,7})\b|:(\d{1,7})(?::(\d{1,7}))?(?![0-9]|:\d))/g;

const STYLISH_HEADER = /^(?:[A-Za-z]:[\\/])?[A-Za-z0-9_./\\@+~-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const STYLISH_ROW = /^(\s+)(\d{1,7}):(\d{1,7})\s+(?:error|warning)\b/;

function positiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MAX_POS ? n : undefined;
}

function normalizeParsedPath(fileUrlPrefix: string | undefined, rawPath: string): string {
  if (!fileUrlPrefix) return rawPath;
  // file:///C:/foo -> C:/foo; file:///Users/foo -> /Users/foo
  return /^\/[A-Za-z]:\//.test(rawPath) ? rawPath.slice(1) : rawPath;
}

/**
 * From one text line (colour codes removed) to the failure places it names: path, line, optional column, and
 * `[start, end)` offsets in the colour-stripped line. Decides nothing about files.
 */
export function failurePlacesInLine(rawLine: string): FailurePlace[] {
  const line = stripAnsi(rawLine);
  const skip: [number, number][] = [];
  for (const m of line.matchAll(SKIP_SPANS)) skip.push([m.index, m.index + m[0].length]);
  const skipped = (start: number, end: number) => skip.some(([a, b]) => start < b && end > a);

  const places: FailurePlace[] = [];
  for (const m of line.matchAll(PLACE_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (skipped(start, end)) continue;
    const fileUrl = m[1];
    const rawPath = m[2]!;
    // Reject file:// without a leading slash on the path (non-local host).
    if (fileUrl && !rawPath.startsWith('/')) continue;
    const lineNum = positiveInt(m[3] ?? m[5] ?? m[7]);
    const colNum = positiveInt(m[4] ?? m[6] ?? m[8]);
    if (lineNum === undefined) continue;
    places.push({
      path: normalizeParsedPath(fileUrl, rawPath),
      line: lineNum,
      ...(colNum !== undefined ? { column: colNum } : {}),
      start,
      end,
    });
  }
  return places;
}

/** Parses multi-line output, including eslint stylish file headers followed by indented `line:col error|warning` rows. */
export function failurePlacesInText(rawText: string): FailureLine[] {
  const lines = stripAnsi(rawText).split(/\r?\n/);
  const result: FailureLine[] = [];
  let stylishFile: string | undefined;
  for (const line of lines) {
    const inline = failurePlacesInLine(line);
    if (inline.length) {
      stylishFile = undefined;
      result.push({ line, places: inline });
      continue;
    }
    if (stylishFile) {
      const row = STYLISH_ROW.exec(line);
      if (row) {
        const lineNum = positiveInt(row[2]);
        const colNum = positiveInt(row[3]);
        if (lineNum !== undefined && colNum !== undefined) {
          const start = row[1]!.length;
          const end = start + row[2]!.length + 1 + row[3]!.length;
          result.push({ line, places: [{ path: stylishFile, line: lineNum, column: colNum, start, end }] });
          continue;
        }
      }
    }
    if (STYLISH_HEADER.test(line) && !SKIP_SPANS.test(line)) {
      SKIP_SPANS.lastIndex = 0;
      stylishFile = line;
    } else if (!line.trim() || !/^\s/.test(line)) {
      stylishFile = undefined;
    }
    SKIP_SPANS.lastIndex = 0;
    result.push({ line, places: [] });
  }
  return result;
}

const utf8Bytes = new TextEncoder();

/** Collects unique candidate raw paths across texts, bounded for a single resolution request. */
export function candidatePaths(
  texts: readonly string[],
  limit = MAX_FAILURE_PATHS,
  maxPathLength = MAX_FAILURE_PATH_LENGTH,
  maxBodyBytes = MAX_FAILURE_PLACES_BODY,
): string[] {
  if (limit <= 0) return [];
  const found = new Set<string>();
  let bytes = 12; // {"paths":[]}
  for (const text of texts) {
    if (!text) continue;
    for (const { places } of failurePlacesInText(text)) {
      for (const p of places) {
        if (p.path.length > maxPathLength || found.has(p.path)) continue;
        const added = (found.size ? 1 : 0) + utf8Bytes.encode(JSON.stringify(p.path)).length;
        if (bytes + added > maxBodyBytes) return [...found];
        found.add(p.path);
        bytes += added;
        if (found.size >= limit) return [...found];
      }
    }
  }
  return [...found];
}

/** Splits text into plain text and resolved link segments; unresolved places remain plain text. */
export function linkedSegments(
  rawText: string,
  resolved: Readonly<Record<string, FailureLinkTarget>> | null | undefined,
): LinkedSegment[] {
  if (!rawText) return [];
  const parsed = failurePlacesInText(rawText);
  const out: LinkedSegment[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.kind === 'text') last.text += text;
    else out.push({ kind: 'text', text });
  };
  for (let i = 0; i < parsed.length; i++) {
    const { line, places } = parsed[i]!;
    let at = 0;
    if (resolved) {
      for (const place of places) {
        const target = resolved[place.path];
        if (!target || place.start < at) continue;
        pushText(line.slice(at, place.start));
        const href =
          target.kind === 'github'
            ? `${target.url}#L${place.line}`
            : `#place-${encodeURIComponent(target.path)}-${place.line}`;
        out.push({ kind: 'link', text: line.slice(place.start, place.end), place, target, href });
        at = place.end;
      }
    }
    pushText(line.slice(at));
    if (i < parsed.length - 1) pushText('\n');
  }
  return out;
}

/** Accessible name for a failure link, in Italian or English (or using page i18n templates). */
export function failureLinkLabel(
  target: FailureLinkTarget,
  place: Pick<FailurePlace, 'line' | 'column'>,
  wordsOrLang: FailureLinkWords | 'en' | 'it',
): string {
  const w = typeof wordsOrLang === 'string' ? DEFAULT_WORDS[wordsOrLang] : wordsOrLang;
  const template =
    target.kind === 'changes'
      ? place.column !== undefined
        ? w.fpOpenChangesCol
        : w.fpOpenChanges
      : target.kind === 'file'
        ? place.column !== undefined
          ? w.fpOpenFileCol
          : w.fpOpenFile
        : place.column !== undefined
          ? w.fpOpenGithubCol
          : w.fpOpenGithub;
  return template
    .replace('{path}', () => target.path)
    .replace('{line}', String(place.line))
    .replace('{col}', place.column !== undefined ? String(place.column) : '');
}
