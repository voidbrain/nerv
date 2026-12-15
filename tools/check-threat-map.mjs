import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_DOC_PATH = 'docs/security/agentic-threats.md';
const RISK_ROW_RE = /^\|\s*((?:ASI|LLM|MCP)\d+)\s*\|/;
const TEST_PATH_RE = /`(test\/[^`]+)`/g;
const NAMED_GAP_RE = /\bgap\b[^|]*\b[BF]-\d{3}\b/i;
// B-163-T02: each record a gap names (`gap, \`F-123\``), checked to be open in docs/work/records.
const GAP_RECORD_RE = /\bgap\b,?\s*`?([BF]-\d{3})\b/gi;

/**
 * A record is open when its source is active and its status cell does not say Closed. F-190-T01: a JSON-and-prose
 * record (harness 12.4.0) has no status cell; its status is derived and closing moves it to the archive, so an active
 * one is open.
 */
function openRecord(rootDir, id) {
  if (existsSync(resolve(rootDir, 'docs/work/records', `${id}.json`))) return true;
  const file = resolve(rootDir, 'docs/work/records', `${id}.md`);
  if (!existsSync(file)) return false;
  const row = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l, i, all) => i > 0 && /^\|:---:\|/.test(all[i - 1]));
  return !!row && !/\|\s*Closed\s*\|/i.test(row);
}

// B-163-T04: an executor that reaches one of these outside sources (mail, the screen, the browser) returns outside
// data unless it is exempt below: member access with or without optional chaining, bracket access, destructuring from
// `backend`, and the desktopOf/browserDriverFor helpers, whitespace allowed. A text scan cannot follow calls: a helper
// of another name that reaches them (say `readMail(backend)`) is not seen; review catches it.
const SOURCES = '(?:gmail|desktop|browserDriver)';
const OUTSIDE_SOURCE_RE = new RegExp(
  [
    `\\bbackend\\s*\\??\\.\\s*${SOURCES}\\b`,
    `\\bbackend\\s*(?:\\?\\.)?\\s*\\[\\s*['"\`]${SOURCES}['"\`]\\s*\\]`,
    `\\{[^{}]*\\b${SOURCES}\\b[^{}]*\\}\\s*=\\s*backend\\b`,
    `\\b(?:desktopOf|browserDriverFor)\\s*\\(\\s*backend\\b`,
  ].join('|'),
);
/** Executors that reach an outside source but return no outside data, each with its reason. */
const NOT_OUTSIDE_READERS = {
  'gmail.draft': 'returns the new draft id and the recipient and subject it was given',
};

/**
 * B-163-T04: every built-in tool whose executor reaches an outside source (mail, the browser, the screen) is marked
 * `outside: true` in the registry, so its result taints the sortie; registering one without the mark fails here.
 *
 * @param {string} rootDir
 * @param {string} [sourcePath]
 * @returns {string[]} errors
 */
export function checkOutsideReaders(rootDir, sourcePath = 'src/executors.ts') {
  const file = resolve(rootDir, sourcePath);
  if (!existsSync(file)) return [];
  const source = readFileSync(file, 'utf8');
  const registry = source.slice(source.indexOf('export const builtinTools'));
  const entries = registry.slice(0, registry.indexOf('\n];'));
  const marked = new Set(
    Array.from(entries.matchAll(/\{ name: '([^']+)'[^}]*\boutside: true\b[^}]*\}/g), (m) => m[1]),
  );
  const errors = [];
  const body = source.slice(source.indexOf('function executeRaw('));
  const parts = body.split(/^\s*case '([^']+)':/m);
  let labels = [];
  for (let i = 1; i < parts.length; i += 2) {
    labels.push(parts[i]);
    // A label with no body of its own falls through to the next one's.
    if (!parts[i + 1].trim()) continue;
    const reaches = OUTSIDE_SOURCE_RE.test(parts[i + 1]);
    for (const tool of reaches ? labels : [])
      if (!(tool in NOT_OUTSIDE_READERS) && !marked.has(tool))
        errors.push(
          `${sourcePath}: ${tool} reaches an outside source but is not marked outside: true in builtinTools`,
        );
    labels = [];
  }
  return errors;
}

/**
 * Validates that every risk row in the threat map cites an existing test file
 * or a named backlog gap (`gap, \`F-xxx\``) that is an open record, and that every cited test exists.
 *
 * @param {object} [options]
 * @param {string} [options.rootDir]
 * @param {string} [options.docPath]
 * @returns {{ ok: boolean, checkedRows: number, errors: string[] }}
 */
export function checkThreatMap(options = {}) {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const docPath = resolve(rootDir, options.docPath ?? DEFAULT_DOC_PATH);

  if (!existsSync(docPath)) {
    return {
      ok: false,
      checkedRows: 0,
      errors: [`Threat map not found: ${docPath}`],
    };
  }

  const content = readFileSync(docPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const errors = [];
  let checkedRows = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const rowMatch = RISK_ROW_RE.exec(line);
    if (!rowMatch) continue;

    checkedRows += 1;
    const riskId = rowMatch[1];
    const lineNumber = i + 1;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());

    if (cells.length < 5) {
      errors.push(
        `Line ${lineNumber} (${riskId}): expected at least 5 table columns, found ${cells.length}`,
      );
      continue;
    }

    const testOrGap = cells[4];
    const citedTests = Array.from(testOrGap.matchAll(TEST_PATH_RE), (m) => m[1]);
    const hasGap = NAMED_GAP_RE.test(testOrGap);

    if (citedTests.length === 0 && !hasGap) {
      errors.push(
        `Line ${lineNumber} (${riskId}): row has neither a cited test nor a named gap`,
      );
      continue;
    }

    for (const [, id] of testOrGap.matchAll(GAP_RECORD_RE)) {
      if (!openRecord(rootDir, id)) {
        errors.push(`Line ${lineNumber} (${riskId}): the gap cites ${id}, which is not an open record`);
      }
    }

    for (const testPath of citedTests) {
      const fullPath = resolve(rootDir, testPath);
      if (!existsSync(fullPath)) {
        errors.push(
          `Line ${lineNumber} (${riskId}): cited test does not exist: ${testPath}`,
        );
      }
    }
  }

  if (checkedRows === 0) {
    errors.push(`No risk rows found in ${docPath}`);
  }
  errors.push(...checkOutsideReaders(rootDir));

  return {
    ok: errors.length === 0,
    checkedRows,
    errors,
  };
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const result = checkThreatMap();
  if (!result.ok) {
    console.error('Threat map check failed:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Threat map check passed (${result.checkedRows} risk rows).`);
}
