// @ts-check
// B-486-T01: merge the LCOV files of the Linux test shards into one, as if one run had written it.
// Each shard runs a third of the test files with coverage, so a source file can appear in every shard's LCOV. Lines are
// keyed by line number and their counts summed, so a line is covered when any shard ran it (every shard lists every line
// of a file it loaded, so lines found are exact; the order a shard lists them in does not matter). Branches and
// functions have no stable key: the Node runner numbers them by their position in the shard's list, lists only those of
// code the shard compiled, and V8 does not order a line's branches the same way in every shard (#2188 review:
// src/process-client.ts:119 was [111, 0] in one shard, [0, 13] in another). So per line the merge takes one shard's
// whole list, the one with most hit, ties to the longest, and never adds counts position by position: it never counts
// more hit on a line than one shard proved. It is not exact either way: against an unsharded run it can count fewer
// branches hit, and more or fewer found (B-486-T02). The found and hit totals are counted again.
// Usage: node tools/lcov-merge.mjs <output> <input>…
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{ name: string, count: number }} Fn */
/** @typedef {{ lines: Map<number, number>, functions: Map<number, Fn[]>, branches: Map<number, number[]> }} FileCoverage */

/**
 * Keeps, per line, the list of the record that hit most items on it (ties to the longer list); never mixes two lists.
 * @template T
 * @param {Map<number, T[]>} into
 * @param {Map<number, T[]>} from
 * @param {(item: T) => boolean} hit
 */
function keepBestByLine(into, from, hit) {
  const score = (/** @type {T[]} */ list) => [list.filter(hit).length, list.length];
  for (const [at, items] of from) {
    const kept = into.get(at);
    const [a, b] = score(items),
      [c, d] = kept ? score(kept) : [-1, -1];
    if (a > c || (a === c && b > d)) into.set(at, items);
  }
}

/**
 * One LCOV text from several: per source file, every shard's lines and, per line, one shard's branches and functions.
 * @param {string[]} texts
 * @returns {string}
 */
export function mergeLcov(texts) {
  /** @type {Map<string, FileCoverage>} */
  const files = new Map();
  for (const text of texts) {
    /** @type {FileCoverage | null} */
    let cur = null;
    /** @type {{ line: number, name: string }[]} */
    let fns = [];
    /** @type {number[]} */
    let fnCounts = [];
    /** @type {Map<number, number[]>} */
    let branches = new Map();
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line.startsWith('SF:')) {
        const path = line.slice(3);
        cur = files.get(path) ?? { lines: new Map(), functions: new Map(), branches: new Map() };
        files.set(path, cur);
        fns = [];
        fnCounts = [];
        branches = new Map();
        continue;
      }
      if (!cur) continue;
      if (line === 'end_of_record') {
        // FNDA lines come in the order of the FN lines (two functions can share a name)
        /** @type {Map<number, Fn[]>} */
        const functions = new Map();
        fns.forEach(({ line: at, name }, i) =>
          functions.set(at, [...(functions.get(at) ?? []), { name, count: fnCounts[i] ?? 0 }]),
        );
        keepBestByLine(cur.functions, functions, (fn) => fn.count > 0);
        keepBestByLine(cur.branches, branches, (count) => count > 0);
        cur = null;
        continue;
      }
      const [tag, rest = ''] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)];
      if (tag === 'DA') {
        const [at, count] = rest.split(',').map(Number);
        cur.lines.set(at, (cur.lines.get(at) ?? 0) + count);
      } else if (tag === 'FN') {
        const comma = rest.indexOf(',');
        fns.push({ line: Number(rest.slice(0, comma)), name: rest.slice(comma + 1) });
      } else if (tag === 'FNDA') {
        fnCounts.push(Number(rest.slice(0, rest.indexOf(','))));
      } else if (tag === 'BRDA') {
        const [at, , , taken] = rest.split(',');
        const list = branches.get(Number(at)) ?? [];
        list.push(taken === '-' ? 0 : Number(taken));
        branches.set(Number(at), list);
      }
    }
  }
  let out = '';
  for (const [path, f] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const fns = [...f.functions]
      .sort(([a], [b]) => a - b)
      .flatMap(([at, list]) => list.map((fn) => ({ ...fn, line: at })));
    out += `TN:\nSF:${path}\n`;
    for (const fn of fns) out += `FN:${fn.line},${fn.name}\n`;
    for (const fn of fns) out += `FNDA:${fn.count},${fn.name}\n`;
    out += `FNF:${fns.length}\nFNH:${fns.filter((fn) => fn.count > 0).length}\n`;
    let index = 0,
      hit = 0;
    for (const [at, counts] of [...f.branches].sort(([a], [b]) => a - b))
      for (const count of counts) {
        out += `BRDA:${at},${index++},0,${count}\n`;
        if (count > 0) hit++;
      }
    out += `BRF:${index}\nBRH:${hit}\n`;
    const lines = [...f.lines].sort(([a], [b]) => a - b);
    for (const [at, count] of lines) out += `DA:${at},${count}\n`;
    out += `LH:${lines.filter(([, count]) => count > 0).length}\nLF:${lines.length}\nend_of_record\n`;
  }
  return out;
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const [output, ...inputs] = process.argv.slice(2);
  if (!output || !inputs.length) {
    console.error('Usage: node tools/lcov-merge.mjs <output> <input>…');
    process.exit(1);
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, mergeLcov(inputs.map((input) => readFileSync(input, 'utf8'))));
  console.log(`${output}: merged ${inputs.length} LCOV file(s)`);
}
