// F-173-T26: what the procedure pages ask and a script can see. Copied from the project harness `core/tools/`;
// check-rules.mjs runs it, so CI needs no step of its own. The rules are in instruction-pages.mjs (reports, documents,
// workflows), instruction-records.mjs (records and steps), instruction-code.mjs (code) and instruction-tests.mjs (tests).
// Offline: it reads the files and one comparison with the default branch. A rule is one of two kinds:
//   change   refuses what this branch does: nothing that was there before is judged
//   counted  what stands today is in docs/instruction-counts.json ({ "<rule>": { "<file>": n } }). No file's count goes
//            up; one that went down is a warning, so finishing work never needs that list
//     node tools/check-instructions.mjs [--write]   --write takes in a rule the list does not have yet, else only lowers
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE } from './instruction-code.mjs';
import { DESIGN } from './design-folders.mjs';
import { PAGE_FOLLOWS } from './page-follows.mjs';
import { PAGES } from './instruction-pages.mjs';
import { RECORDS } from './instruction-records.mjs';
import { TESTS } from './instruction-tests.mjs';
import { baseOf } from './tighter.mjs';

export const COUNTS = 'docs/instruction-counts.json';
// the stack's own rules, where the project has that stack: named here, in the harness from its template
const stack = ['./instruction-angular.mjs', '../../angular/tools/instruction-angular.mjs'].find((f) =>
  existsSync(fileURLToPath(new URL(f, import.meta.url))),
);
export const RULES = [
  ...PAGES,
  ...RECORDS,
  ...DESIGN,
  ...PAGE_FOLLOWS,
  ...CODE,
  ...TESTS,
  ...(stack ? (await import(stack)).ANGULAR : []),
];
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The project as it is here and as it was where this branch left the default branch. */
export function project(root, stamp = parse(readFileSync(join(root, '.harness.json'), 'utf8')) ?? {}) {
  const git = (args, input) =>
    spawnSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  const lines = (...args) => (git(args).stdout ?? '').split('\0').filter(Boolean);
  const ref = baseOf((...args) => git(args), stamp.defaultBranch);
  const base = ref && git(['merge-base', 'HEAD', ref]).stdout?.trim();
  const files = [...new Set(lines('ls-files', '-z', '--cached', '--others', '--exclude-standard'))].filter((f) =>
    existsSync(join(root, f)),
  );
  const changed = new Map();
  if (base) {
    const status = lines('diff', '--name-status', '--no-renames', '--relative', '-z', base);
    for (let i = 0; i + 1 < status.length; i += 2) changed.set(status[i + 1], status[i][0]);
    for (const f of lines('ls-files', '-z', '--others', '--exclude-standard')) changed.set(f, 'A');
  }
  // where a file that moved came from, so that its count goes with it
  const moved = new Map();
  if (base) {
    const list = lines('diff', '--name-status', '--find-renames', '--diff-filter=R', '--relative', '-z', base);
    for (let i = 0; i + 2 < list.length; i += 3) moved.set(list[i + 2], list[i + 1]);
  }
  // every changed file as it was, in one git process
  const before = new Map();
  const old = [...changed].filter(([, how]) => how !== 'A').map(([f]) => f);
  if (old.length) {
    const prefix = git(['rev-parse', '--show-prefix']).stdout.trim();
    const { stdout } = spawnSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input: old.map((f) => `${base}:${prefix}${f}\n`).join(''),
      maxBuffer: 1024 * 1024 * 1024,
    });
    let at = 0;
    for (const f of old) {
      const end = stdout.indexOf(10, at);
      const size = / blob (\d+)$/.exec(stdout.subarray(at, end).toString())?.[1];
      at = end + 1;
      if (size === undefined) continue; // no file there: a submodule
      before.set(f, stdout.subarray(at, at + Number(size)).toString());
      at += Number(size) + 1;
    }
  }
  const text = new Map();
  const read = (f) => {
    if (!text.has(f)) text.set(f, existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : '');
    return text.get(f);
  };
  const was = (f) => (changed.has(f) ? (before.get(f) ?? null) : read(f));
  /** The lines `a` has more of than `b`. */
  const more = (a, b) => {
    const left = new Map();
    for (const l of (b ?? '').split('\n')) left.set(l, (left.get(l) ?? 0) + 1);
    return (a ?? '').split('\n').filter((l) => {
      const n = left.get(l) ?? 0;
      if (n) left.set(l, n - 1);
      return !n && l.trim();
    });
  };
  const folder = (key, fallback) => stamp.workItems?.[key] ?? fallback;
  const json = (dir) =>
    files.filter((f) => f.startsWith(`${dir}/`) && f.endsWith('.json')).map((file) => ({ file, ...parse(read(file)) }));
  let tasks, records;
  return {
    root,
    stamp,
    git,
    base,
    files,
    changed,
    moved,
    read,
    was,
    parse,
    template: stamp.template?.path === '.', // the harness itself
    added: (f) => more(read(f), was(f)),
    lost: (f) => more(was(f), read(f)),
    is: (how, re) => [...changed].filter(([f, h]) => h === how && re.test(f)).map(([f]) => f),
    recordsDir: folder('records', 'docs/work/records'),
    tasksDir: folder('tasks', 'docs/work/tasks'),
    get tasks() {
      return (tasks ??= json(folder('tasks', 'docs/work/tasks')));
    },
    get records() {
      return (records ??= json(folder('records', 'docs/work/records')));
    },
  };
}

/** What the rules find: refused at once, and counted per rule and file. A finding is [file, what is wrong, n = 1]; the
 * third is 'warn' for one that this branch may leave to somebody else, or that turned true without it. */
export function findings(here, rules = RULES) {
  const refused = [],
    warned = [],
    counts = {},
    says = {};
  for (const { name, counted, find } of rules) {
    if (!counted && !here.base) continue; // nothing to compare with: check:rules says so in CI
    const found = find(here);
    if (!found) continue; // it could not look here; in CI it says so
    if (!counted)
      for (const [file, what, how] of found) (how === 'warn' ? warned : refused).push(`${file}: ${what} [${name}]`);
    else {
      counts[name] = {};
      for (const [file, what, n = 1] of found) {
        if (n === 'warn') {
          warned.push(`${file}: ${what} [${name}]`);
          continue;
        }
        counts[name][file] = (counts[name][file] ?? 0) + n;
        (says[`${name} ${file}`] ??= []).push(what);
      }
    }
  }
  return { refused, warned, counts, says };
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
/** Counts against the list here and the default branch's, file by file, so a new breach never hides behind a repaired
 * one: more than listed, and a list that rose. Less than listed goes to `warn`. `moved`: new path to old path; the list
 * must have the new one here, for after the landing nobody sees where a file came from. */
export function settle(root, counts, says, onMain, { write = false, warn = () => {}, moved = new Map() } = {}) {
  const path = join(root, COUNTS);
  const listed = existsSync(path) ? (parse(readFileSync(path, 'utf8')) ?? {}) : {};
  const problems = [];
  for (const [rule, files] of Object.entries(counts)) {
    const known = listed[rule];
    const may = (list, file) => list[file] ?? list[moved.get(file)] ?? 0;
    if (write)
      listed[rule] = sorted(
        Object.fromEntries(
          Object.entries(files)
            .map(([file, n]) => [file, known ? Math.min(n, may(known, file)) : n])
            .filter(([, n]) => n > 0),
        ),
      );
    const list = listed[rule] ?? {};
    for (const [file, n] of Object.entries(files))
      if (!list[file] && n <= may(list, file))
        problems.push(
          `${file}: it was ${moved.get(file)}: take its count along with node tools/check-instructions.mjs --write [${rule}]`,
        );
      else if (n > may(list, file))
        problems.push(
          `${file}: ${[...new Set(says[`${rule} ${file}`])].slice(0, 3).join('; ')}${may(list, file) ? ` (${n}, ${may(list, file)} allowed)` : ''} [${rule}]`,
        );
    const to = new Map([...moved].map(([now, was]) => [was, now]));
    for (const [file, n] of Object.entries(list)) {
      const now = files[file] ?? files[to.get(file)] ?? 0;
      if (n > now)
        warn(`${COUNTS}: ${rule}: ${file} has ${now} now, ${n} listed: node tools/check-instructions.mjs --write`);
      if (onMain?.[rule] && n > may(onMain[rule], file))
        problems.push(
          `${COUNTS}: ${rule}: ${file} rose from ${may(onMain[rule], file)} to ${n}: a count only goes down`,
        );
    }
  }
  if (write) {
    for (const rule of Object.keys(listed)) if (!RULES.some((r) => r.name === rule && r.counted)) delete listed[rule];
    writeFileSync(path, `${JSON.stringify(sorted(listed), null, 2)}\n`);
  }
  return problems;
}

/** The instructions whose rule looks at nothing in this project yet, each with why. */
export function idleRules(root, stamp) {
  const here = project(root, stamp);
  return new Map(
    RULES.filter((r) => r.idle).flatMap(({ asks, idle }) => {
      const why = idle(here);
      return why ? asks.map((id) => [id, why]) : [];
    }),
  );
}

/** All of it for one project: what check:rules refuses; `warn` gets what it only says. */
export function instructionProblems(root, stamp, options = {}) {
  const here = project(root, stamp);
  const { refused, warned, counts, says } = findings(here);
  for (const w of warned) options.warn?.(w);
  const onMain = here.base ? parse(here.was(COUNTS) ?? '') : null;
  return [...refused, ...settle(root, counts, says, onMain, { ...options, moved: here.moved })];
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const problems = instructionProblems(root, undefined, {
    write: process.argv.includes('--write'),
    warn: (w) => console.log(`! ${w}`),
  });
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`${problems.length} instruction(s) not followed (docs/agents/rule-review.md).`);
    process.exitCode = 1;
  } else console.log(`Instructions: ${RULES.length} rules hold; what stood before is in ${COUNTS}.`);
}
