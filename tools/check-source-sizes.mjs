// F-108-T04 (ported from nerv): lists tracked source files over a line budget, so a file that keeps growing is seen
// before it is hard to change. Off unless .harness.json has `sourceSize`:
//   maxLines  the budget (default 600)
//   exclude   path prefixes to skip, e.g. generated code (`./` and backslashes are normalised)
// F-173-T08: a file over the budget fails, unless docs/source-sizes.json ({ "<path>": lines }) had it when the check
// began here, and then it fails when it grows. `--write` makes that list once, and later only lowers it.
// It scans every tracked file with a source extension of the common stacks; files over 2 MB are skipped as generated.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|vue|svelte|css|scss|html|py|go|rs|java|kt|swift|cs|rb|php)$/;
export const DEFAULT_MAX_LINES = 600;
export const SIZES = 'docs/source-sizes.json';

const normalise = (prefix) => prefix.replace(/\\/g, '/').replace(/^\.\//, '');
// A file this large is generated or bundled, not written: count it without reading it whole.
const MAX_BYTES = 2_000_000;

/** Tracked source files over the budget, longest first. */
export function longSourceFiles(files, read, { maxLines = DEFAULT_MAX_LINES, exclude = [] } = {}) {
  const found = [];
  for (const path of files) {
    if (!SOURCE.test(path) || exclude.some((prefix) => path.startsWith(normalise(prefix)))) continue;
    let text;
    try {
      text = read(path);
    } catch {
      continue; // deleted in the working tree, or too large to be written by hand
    }
    const lines = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    if (lines > maxLines) found.push({ path, lines });
  }
  return found.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
}

function main() {
  const stamp = existsSync('.harness.json') ? JSON.parse(readFileSync('.harness.json', 'utf8')) : {};
  const setting = stamp.sourceSize;
  if (!setting || typeof setting !== 'object') {
    console.log('Source sizes: off (no sourceSize in .harness.json).');
    return;
  }
  const maxLines = Number.isInteger(setting.maxLines) && setting.maxLines > 0 ? setting.maxLines : DEFAULT_MAX_LINES;
  const exclude = Array.isArray(setting.exclude) ? setting.exclude.filter((p) => typeof p === 'string') : [];
  // what the default branch has: null when it has no such file, or is not in this checkout
  const onMain = (path) => {
    try {
      return JSON.parse(
        execFileSync('git', ['show', `origin/${stamp.defaultBranch ?? 'main'}:./${path}`], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          maxBuffer: 256 * 1024 * 1024,
        }),
      );
    } catch {
      return null;
    }
  };
  const harness = existsSync('tools/harness-files.json')
    ? JSON.parse(readFileSync('tools/harness-files.json', 'utf8')).files
    : null;
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
  const read = (path) => {
    if (statSync(path).size > MAX_BYTES) throw new Error('too large'); // skipped like a deleted file
    return readFileSync(path, 'utf8');
  };
  // the harness's own copied tools are split in the harness, not here
  const long = longSourceFiles(
    files.filter((f) => !(f in (stamp.copied ?? {}) && (!harness || stamp.copied[f] in harness))),
    read,
    { maxLines, exclude },
  );
  const known = existsSync(SIZES) ? JSON.parse(readFileSync(SIZES, 'utf8')) : null;
  if (process.argv.includes('--write')) {
    const kept = long.filter(({ path }) => !known || path in known);
    const next = kept.map(({ path, lines }) => [path, known ? Math.min(lines, known[path]) : lines]);
    writeFileSync(
      SIZES,
      `${JSON.stringify(Object.fromEntries(next.sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`,
    );
  }
  const allowed = existsSync(SIZES) ? JSON.parse(readFileSync(SIZES, 'utf8')) : {};
  const grown = long.filter(({ path, lines }) => lines > (allowed[path] ?? maxLines));
  for (const { path, lines } of grown)
    console.error(
      path in allowed
        ? `${path}: ${lines} lines, ${allowed[path]} allowed (${SIZES}): split it, it only gets shorter`
        : `${path}: ${lines} lines, over ${maxLines}: split it`,
    );
  const before = onMain(SIZES);
  // a renamed file takes its place in the list along: one that left it for each that came, no shorter
  const left = before
    ? Object.keys(before)
        .filter((p) => !(p in allowed) && !files.includes(p))
        .map((p) => before[p])
    : [];
  const raised = (before ? Object.keys(allowed) : []).filter((p) => {
    if (p in before) return allowed[p] > before[p];
    const from = left.findIndex((n) => n >= allowed[p]);
    if (from >= 0) left.splice(from, 1);
    return from < 0;
  });
  for (const path of raised) console.error(`${SIZES}: ${path} was raised or added: the list only gets shorter`);
  const budget = before && onMain('.harness.json')?.sourceSize;
  const wider = budget && maxLines > (budget.maxLines ?? DEFAULT_MAX_LINES);
  if (wider)
    console.error(
      `.harness.json: sourceSize.maxLines rose to ${maxLines}: the budget only gets smaller, split the file`,
    );
  // a file that was counted is not excluded to let it grow
  const were = before && onMain('.harness.json')?.sourceSize?.exclude;
  const hidden = before
    ? longSourceFiles(files, read, { maxLines, exclude: were ?? [] }).filter(
        ({ path }) => !long.some((l) => l.path === path) && exclude.some((p) => path.startsWith(normalise(p))),
      )
    : [];
  for (const { path, lines } of hidden)
    console.error(`${path}: ${lines} lines, excluded in this change (.harness.json sourceSize.exclude): split it`);
  if (grown.length || raised.length || hidden.length || wider) process.exitCode = 1;
  else
    console.log(
      `Source sizes: ${long.length ? `${long.length} known file(s) over ${maxLines} lines, none grown` : `every tracked source file is ${maxLines} lines or fewer`}.`,
    );
}

function safely() {
  try {
    main();
  } catch (e) {
    console.error(`Source sizes could not run: ${e.message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) safely();
