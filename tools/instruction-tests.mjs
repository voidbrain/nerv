// F-173-T47: what the page about tests asks (docs/agents/coverage-guide.md) and a script can see. Copied from the project
// harness `core/tools/`; check-instructions.mjs runs these rules and says what `counted` is. Text patterns on formatted
// code: a loop is found by its indentation, and a wait behind a name of its own (`await settle(50)`) is left to the reader.
import { isOwn } from './instruction-code.mjs';

const TEST =
  /(?:^|\/)(?:tests?|e2e|__tests__|cypress|playwright)\/.*\.[cm]?[jt]sx?$|(?:^|\/)test-[^/]*\.[cm]?[jt]s$|[.-](?:spec|test|e2e|cy|fixtures?)\.[cm]?[jt]sx?$/;
// a program that stands in for a slow one is slow on purpose; a test of it is a test, and so is a helper that gives its
// waits to the tests (F-174-T02)
const STANDS_IN = /(?:^|\/)(?:fake|stub|mock)-[^/]*$/;
const GIVES = /^\s*export\b|\bmodule\.exports\b|^\s*exports\.\w/m;
const ITS_TEST = /\.(?:spec|test|e2e|cy)\.[cm]?[jt]sx?$/;
const SOME = String.raw`(?!0\s*[,)])`; // no time at all is a turn of the event loop
const TIMER = String.raw`(?:\w+\.)?setTimeout\(\s*(?:\w+|\(\)\s*=>\s*\w+\(\))\s*,\s*`;
const PAUSE = String.raw`new Promise(?:<[^>]*>)?\(\s*(?:function\s*)?\(?\s*\w+\s*\)?\s*(?:=>)?\s*\{?\s*(?:return\s+)?${TIMER}`;
// what opens the text of a program that a browser runs, and waits for
const HANDED = String.raw`\bevaluate(?:Handle)?\(\s*`;
const WAIT = new RegExp(
  [
    String.raw`\bwaitForTimeout\(`,
    String.raw`\bcy\.wait\(\s*\d`,
    String.raw`\bAtomics\.wait\(`,
    String.raw`\b(?:execSync|spawnSync|execFileSync)\(\s*['"\x60]sleep\b`,
    // with a number or a constant: a variable is the helper's own, and its calls are counted
    String.raw`\bawait\s+(?:\w+\.)*(?:setTimeout|sleep|delay|pause|wait)\(\s*${SOME}(?:\d|[A-Z][A-Z\d_]*\b)`,
    String.raw`\bawait\s+${PAUSE}${SOME}\S`,
    String.raw`(?:=>|\breturn)\s*${PAUSE}${SOME}\d`,
    String.raw`(?<=${HANDED}['"\x60])\s*${PAUSE}${SOME}\S`,
  ].join('|'),
  'g',
);
const indent = (line) => line.length - line.trimStart().length;

/** What stands between the bracket at `from` and the one that closes it. */
function inside(text, from) {
  let deep = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') deep++;
    else if (text[i] === ')' && !--deep) return text.slice(from + 1, i);
  }
  return text.slice(from + 1);
}
/** Whether the loop that starts here ends when it sees something: not after a number of turns or a time. */
function looks(loop) {
  if (/^do\b/.test(loop)) return true;
  const head = inside(loop, loop.indexOf('('));
  const parts = head.split(';');
  const counts = /^for/.test(loop);
  if (counts && parts.length < 3) return false; // for … of
  const until = (counts ? parts[1] : head).replace(/\b(?:Date|performance)\.now\(\)/g, 'now').trim();
  const blind = counts ? /^(?:\w+\s*[<>]=?\s*[\w.+ -]+)?$/ : /^(?:true|1|\w+--|now\s*[<>]=?\s*[\w.+ -]+)$/;
  return !blind.test(until) || /\b(?:break|return|throw)\b/.test(loop.slice(head.length));
}
/** Whether a wait is the pause between two looks: the nearest loop around it, in the same function, looks. */
function polls(lines, at, column) {
  let deep = Infinity;
  for (let i = at; i >= 0; i--) {
    const line = lines[i];
    if (i < at && (!line.trim() || indent(line) >= deep)) continue;
    // a line that closes a bracket (`) {`) belongs to the one that opened it, as deep as itself
    deep = indent(line) + (/^\s*[)}\]]/.test(line) ? 1 : 0);
    const loop = [...(i < at ? line : line.slice(0, column)).matchAll(/\b(?:for|while)\s*\(|\bdo\s*\{/g)].at(-1);
    if (loop) {
      const next = lines.findIndex((l, n) => n > i && l.trim() && indent(l) <= indent(line) && !/^\s*[)}\]]/.test(l));
      return looks(
        lines
          .slice(i, next < 0 ? undefined : next)
          .join('\n')
          .slice(loop.index),
      );
    }
    if (i < at && /=>\s*\{?\s*$|\bfunction\b/.test(line)) return false;
  }
  return false;
}
// where a pattern may start; after anything else a stroke divides
const PATTERN = /(?:^|[(,=:[!&|?{};+]|=>|\b(?:return|typeof|case|await))\s*$/;
const RUN = new RegExp(`${HANDED}$`);
/** Whether a place on a line stands in a text that began on that line, or in a comment: not in the code that a text is put
 * together with (`${…}`), nor in a program that a browser is handed as a text. */
function quoted(line, column) {
  const open = []; // the texts around this place, each with its mark; `{` for code inside one
  for (let i = 0; i < column; i++) {
    const c = line[i],
      at = open.at(-1);
    if (at && at.mark !== '{') {
      if (c === '\\') i++;
      else if (c === at.mark) open.pop();
      else if (at.mark === '`' && line.startsWith('${', i)) open.push({ mark: '{', deep: 0, from: ++i });
    } else if (/['"`]/.test(c)) open.push({ mark: c, runs: RUN.test(line.slice(0, i)) });
    else if (line.startsWith('//', i)) return true;
    else if (line.startsWith('/*', i)) {
      const to = line.indexOf('*/', i + 2);
      if (to < 0 || to >= column) return true;
      i = to + 1;
    } else if (c === '/' && PATTERN.test(line.slice((at?.from ?? -1) + 1, i)))
      i += /^\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\//.exec(line.slice(i))?.[0].length - 1 || 0;
    else if (at && c === '{') at.deep++;
    else if (at && c === '}' && !at.deep--) open.pop();
  }
  const at = open.at(-1);
  return !!at && at.mark !== '{' && !at.runs;
}
/** The fixed waits of a test file: each one's line. */
export function fixedWaits(source) {
  const text = source.replace(/^[ \t]*(?:\/\/.*|\/\*[\s\S]*?\*\/)/gm, '');
  const lines = text.split('\n');
  return [...text.matchAll(WAIT)]
    .map((m) => {
      const before = text.slice(0, m.index).split('\n');
      return { line: before.length - 1, column: before.at(-1).length };
    })
    .filter(({ line, column }) => !quoted(lines[line], column) && !polls(lines, line, column))
    .map(({ line }) => lines[line].trim());
}

export const TESTS = [
  {
    name: 'fixed-wait',
    asks: ['4f58a53e'],
    counted: true,
    find: (here) =>
      here.files
        .filter((f) => TEST.test(f) && !(STANDS_IN.test(f) && !ITS_TEST.test(f) && !GIVES.test(here.read(f))))
        .filter(isOwn(here))
        .flatMap((f) =>
          fixedWaits(here.read(f)).map((line) => [
            f,
            `a test waits a fixed time (${line.slice(0, 60)}): wait for what it needs, with a limit`,
          ]),
        ),
  },
];
