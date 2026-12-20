// @ts-check
// B-486-T01: merge the LCOV files of the Linux test shards into one, as if one run had written it.
// Each shard runs a third of the test files with coverage, so a source file can appear in every shard's LCOV. Lines are
// keyed by line number and their counts summed, so a line is covered when any shard ran it (every shard lists every line
// of a file it loaded, so lines found are exact). The Node runner names an anonymous function by its position in the
// shard's list and numbers branches the same way, and a shard lists only the functions and branches of code it
// compiled, so functions and branches are keyed by line and their order on that line: the merged file has, per line, as
// many as the shard that listed most, each hit when any shard hit it. The found and hit totals are counted again.
// Usage: node tools/lcov-merge.mjs <output> <input>…
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{ name: string, count: number }} Fn */
/** @typedef {{ lines: Map<number, number>, functions: Map<number, Fn[]>, branches: Map<number, number[]> }} FileCoverage */

/**
 * Adds one record's per-line lists to the merged ones, item by item in their order on the line.
 * @template T
 * @param {Map<number, T[]>} into
 * @param {Map<number, T[]>} from
 * @param {(a: T | undefined, b: T) => T} add
 */
function addByLine(into, from, add) {
  for (const [at, items] of from) {
    const merged = into.get(at) ?? [];
    items.forEach((item, i) => (merged[i] = add(merged[i], item)));
    into.set(at, merged);
  }
}

/**
 * One LCOV text from several: per source file, the union of what each listed.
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
        addByLine(cur.functions, functions, (a, b) => ({ name: a?.name ?? b.name, count: (a?.count ?? 0) + b.count }));
        addByLine(cur.branches, branches, (a, b) => (a ?? 0) + b);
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
