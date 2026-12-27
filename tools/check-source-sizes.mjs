import { readdirSync, readFileSync, statSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs|css|html)$/;
export const DEFAULT_MAX_LINES = 600;

export function findLongSourceFiles(
  roots,
  { maxLines = DEFAULT_MAX_LINES, cwd = process.cwd() } = {},
) {
  const results = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
        const text = readFileSync(full, 'utf8');
        const lines = text.length === 0 ? 0 : text.split('\n').length;
        if (lines > maxLines) {
          results.push({
            path: relative(cwd, full).replace(/\\/g, '/'),
            lines,
            bytes: statSync(full).size,
          });
        }
      }
    }
  };
  for (const root of roots) walk(root);
  return results.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
}

/** Where each long file's ceiling is kept: its size when recorded; a file with no entry may not pass `maxLines`. */
export const CEILINGS_FILE = 'tools/source-size-ceilings.json';

/** The files past their ceiling (the recorded one, or `maxLines` for a file with none), with that ceiling. */
export function filesOverCeiling(longFiles, ceilings, maxLines = DEFAULT_MAX_LINES) {
  return longFiles
    .map((file) => ({ ...file, ceiling: ceilings[file.path] ?? maxLines }))
    .filter((file) => file.lines > file.ceiling);
}

/** The ceilings to keep: each long file's size now, never above the ceiling it already had. */
export function recordedCeilings(longFiles, ceilings) {
  const next = {};
  for (const file of longFiles) next[file.path] = Math.min(file.lines, ceilings[file.path] ?? file.lines);
  return next;
}

function readCeilings(cwd) {
  try {
    return JSON.parse(readFileSync(join(cwd, CEILINGS_FILE), 'utf8'));
  } catch {
    return {};
  }
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const cwd = process.cwd();
  const longFiles = findLongSourceFiles([join(cwd, 'src'), join(cwd, 'web', 'src')], {
    maxLines: DEFAULT_MAX_LINES,
    cwd,
  });
  const ceilings = readCeilings(cwd);
  if (process.argv.includes('--record')) {
    const next = recordedCeilings(longFiles, ceilings);
    const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(join(cwd, CEILINGS_FILE), `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`Recorded ${Object.keys(sorted).length} ceilings in ${CEILINGS_FILE}.`);
  } else {
    if (longFiles.length) {
      console.log(`! ${longFiles.length} source file(s) over ${DEFAULT_MAX_LINES} lines (each may not grow):`);
      for (const file of longFiles) {
        console.log(`  - ${file.path}: ${file.lines} lines (${file.bytes} bytes)`);
      }
    } else {
      console.log(`All source files in src/ and web/src are <= ${DEFAULT_MAX_LINES} lines.`);
    }
    const grown = filesOverCeiling(longFiles, ceilings);
    if (grown.length) {
      console.error(`${grown.length} source file(s) past their ceiling (${CEILINGS_FILE}); split them instead of growing them:`);
      for (const file of grown) console.error(`  - ${file.path}: ${file.lines} lines, ceiling ${file.ceiling}`);
      process.exitCode = 1;
    }
  }
}
