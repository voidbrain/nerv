// F-107-T01: fails when a tracked file still holds merge conflict markers (ported from nerv's B-089, where markers reached
// pushed branches twice while every other check passed). A block inside a Markdown fence whose info string has
// `conflict-example` is documentation and is skipped; binary files are skipped.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Lines (1-based) that open a conflict block: `<<<<<<< `, then `=======` alone, then `>>>>>>> `, in that order. */
export function conflictLines(text, markdown = false) {
  const lines = text.split(/\r?\n/);
  const example = new Set();
  if (markdown) {
    // Lines count as an example only once their fence closes: an unclosed fence hides nothing (review of #358).
    let fence = null;
    lines.forEach((l, i) => {
      const m = /^(`{3,}|~{3,})(.*)$/.exec(l);
      if (fence) {
        if (m && m[1][0] === fence.mark[0] && m[1].length >= fence.mark.length && !m[2].trim()) {
          if (fence.example) for (let j = fence.from; j < i; j++) example.add(j);
          fence = null;
        }
      } else if (m) fence = { mark: m[1], from: i + 1, example: /\bconflict-example\b/.test(m[2]) };
    });
  }
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (example.has(i) || !/^<{7}( |$)/.test(lines[i])) continue;
    const mid = lines.findIndex((l, j) => j > i && /^={7}$/.test(l));
    const end = mid > 0 ? lines.findIndex((l, j) => j > mid && /^>{7}( |$)/.test(l)) : -1;
    if (end > 0) found.push(i + 1);
  }
  return found;
}

function main() {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
  const problems = [];
  for (const file of files) {
    let buf;
    try {
      buf = readFileSync(file);
    } catch {
      continue; // deleted in the working tree
    }
    if (buf.includes(0)) continue; // binary
    for (const line of conflictLines(buf.toString('utf8'), /\.md$/i.test(file))) problems.push(`${file}:${line}`);
  }
  if (problems.length) {
    console.error(`Merge conflict markers in tracked files: ${problems.join(', ')}. Resolve them before committing.`);
    return 1;
  }
  console.log(`No conflict markers in ${files.length} tracked files.`);
  return 0;
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) process.exitCode = main();
