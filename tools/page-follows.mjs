// F-173-T79: a page moves with the code it names. Copied from the project harness `core/tools/`; check-instructions.mjs
// runs this rule. A branch that gives a tool or an npm script other options (`--flag`s) while a page names it and the
// page stays as it was is refused, with the page and the line. A tool no page names passes, and so does one whose
// options stay. A line this branch adds that says `page stays true: <the name> …` says why, and lets the page stay.
// (A name that is gone is the rule `page-names-exist`.)
import { normalize, posix } from 'node:path';
import { named, TELLS } from './instruction-pages.mjs';

const OPTION = /(?<![\w-])--[a-z][\w-]*/g;
// what has options of its own: a program, and of TypeScript only one that stands with the tools
const PROGRAM = /\.(?:[cm]?js|py|sh)$|(?:^|\/)(?:tools|scripts)\/.+\.[cm]?ts$/;
const TEST = /(?:^|\/)test-[^/]*$|\.(?:test|spec)\.[^/]*$/;
// one piece of a program at a time, so that a `/*` in a string or behind `//` opens no comment: a comment, a string, a
// pattern (only where a value may begin), a brace, a backtick, or any other character
// (the look back starts at the slash: from each space of a long row it would take the square of its length)
const PIECE =
  /\/\*[\s\S]*?(?:\*\/|$)|\/\/.*|(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1?|\/(?<=(?:^|[([{},;=:!&|?+*%~^<>-]|\b(?:return|typeof|case|in|of|do|else))\s*\/)(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*|[\s\S]/gy;
const HASH = /(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1?|(?<=^|\s)#.*/gm;
/** The text of a program without its comments. */
function uncommented(text, file) {
  if (/\.(?:py|sh)$/.test(file)) return text.replace(HASH, (s) => (s[0] === '#' ? '' : s));
  let out = '';
  // the templates that are open around this place, each with the braces that are open in its `${…}`
  const open = [];
  for (let at = /^#!.*/.exec(text)?.[0].length ?? 0; at < text.length;) {
    if (open.at(-1) === 0) {
      const words = /(?:\\[\s\S]|(?!\$\{)[^\\`])*(?:`|\$\{|$)/y;
      words.lastIndex = at;
      const [part] = words.exec(text) ?? [text.slice(at)];
      if (part.endsWith('${')) open[open.length - 1] = 1;
      else open.pop();
      out += part;
      at += part.length;
      continue;
    }
    PIECE.lastIndex = at;
    const [piece] = PIECE.exec(text);
    if (piece === '`') open.push(0);
    else if (open.length && piece === '{') open[open.length - 1]++;
    else if (open.length && piece === '}') open[open.length - 1]--;
    out += /^\/[*/]/.test(piece) ? ' ' : piece;
    at += piece.length;
  }
  return out;
}
// options a tool declares without their dashes: a list handed to options(…), a word handed to flag(…), option(…), arg(…)
// or opt(…), and the names in the options of parseArgs. A list built elsewhere is not seen
const LISTED = /\boptions\((?:[^()[\]'"`;]|\[[^\]'"`]*\])*,\s*\[([^\]]*)\]/g;
const ASKED = /\b(flag|option|arg|opt)\(\s*(['"`])([a-z][\w-]*)\2/g;
// what names the command line: a word of it, or a package that reads it
const OF_LINE = /--|\b(?:argv|args|parseArgs|yargs|minimist|commander)\b/;
// a name of its own, or one that is spread (`...words`), and no field of another
const NAME = /(?<![\w$]|(?<!\.\.)\.)[A-Za-z_$][\w$]*/g;
/** Where a program gives each name its value: `places` (declared, set, or added to) and `from` (the file it is imported
 * from). The text is read once. */
function origins(text) {
  const [places, from] = [new Map(), new Map()];
  const put = (names, at) => {
    for (const [name] of names.matchAll(NAME)) if (!places.get(name)?.push(at)) places.set(name, [at]);
  };
  for (const m of text.matchAll(
    /\b(?:function\b\s*\*?|class|const|let|var)\s*([\w$]+|[{[][^;]{0,500}?[}\]](?=\s*(?:=|of\b)))/g,
  ))
    put(m[1], m.index);
  for (const m of text.matchAll(/(?<![.\w$])([\w$]+)(?:\s*=(?![=>])|\.(?:add|push|set)\()/g)) put(m[1], m.index);
  for (const m of text.matchAll(/\bimport\s+([^'"();]{1,2000}?)\s*\bfrom\s*['"]([^'"]+)['"]/g))
    for (const [name] of m[1].matchAll(NAME)) from.set(name, m[2]);
  return { places, from };
}
const STEP = /(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1|[()[\]{};\n]/g;
/** The end of what begins at a place: a function or class with its body, any other statement at its `;` or last line. */
function endOf(text, start) {
  const body = /^(?:function|class)\b/.test(text.slice(start, start + 9));
  let depth = 0;
  STEP.lastIndex = start;
  for (let m = STEP.exec(text); m; m = STEP.exec(text)) {
    const [c] = m;
    if (/^[([{]$/.test(c)) depth++;
    else if (/^[)\]}]$/.test(c)) {
      if (--depth < 0 || (body && depth === 0 && c === '}')) return m.index;
    } else if (depth === 0 && !body) {
      if (c === ';') return m.index;
      // a line that ends, or is followed by one that begins, with a sign that joins them goes on
      if (c === '\n' && !/[=>,(&|?:+]\s*$/.test(text.slice(Math.max(start, m.index - 20), m.index)))
        if (!/^\s*[.?:&|+=,]/.test(text.slice(m.index, m.index + 200))) return m.index;
    }
  }
  return text.length;
}
/** Whether a reader, `flag(…)` or its like, reads the command line: it looks for `--` or names the line itself, in its
 * own text, in that of a name it uses (`cli.has(name)`), or in a file beside the program that one comes from (`beside`
 * reads it). Any other is a switch of the program's own feature (`flag('new-nav')`), no option of a tool. */
function reads(text, word, beside, { places, from }) {
  const imported = (file) => (file.startsWith('.') ? OF_LINE.test(beside?.(file) ?? '') : false);
  const own = new RegExp(
    `\\bimport\\s*\\{[^}'"]{0,2000}\\b${word}\\b[^}'"]{0,2000}\\}\\s*from\\s*['"]([^'"]+)['"]`,
  ).exec(text)?.[1];
  if (own) return imported(own);
  if (!places.has(word)) return true; // not seen where it comes from: the tool's own
  const [next, seen] = [[word], new Set([word])];
  // the work has an end: a program that needs more of it is not followed, and its reader counts as its own
  let left = 20 * text.length + 1000;
  while (next.length) {
    const name = next.pop();
    if (from.has(name) && (imported(from.get(name)) || OF_LINE.test(from.get(name)))) return true;
    for (const at of places.get(name) ?? []) {
      const part = text.slice(at, endOf(text, at));
      if (OF_LINE.test(part)) return true;
      if ((left -= part.length + 1) < 0) return true;
      // what it is given is no name of the program
      const given =
        /^(?:function\b[^(]*|[^=(]*=\s*(?:async\s*)?(?:function\b[^(]*)?)(?:\(([^)]*)\)|([\w$]+)\s*=>)/.exec(part);
      const mine = new Set((given?.[1] ?? given?.[2] ?? '').match(NAME));
      for (const [used] of part.matchAll(NAME))
        if (!mine.has(used) && !seen.has(used) && (places.has(used) || from.has(used))) {
          seen.add(used);
          next.push(used);
        }
    }
  }
  return false;
}
/** The names of an object's own fields, from the text after its opening brace. */
function fields(text) {
  const names = [];
  let depth = 0;
  for (const m of text.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1(\s*:)?|([\w$]+)(\s*:)?|[{[(]|[}\])]/g)) {
    if (/^[{[(]$/.test(m[0])) depth++;
    else if (/^[}\])]$/.test(m[0])) {
      if (depth-- === 0) break;
    } else if (depth === 0 && (m[3] || m[5])) names.push(m[2] ?? m[4]);
  }
  return names;
}
const declared = (text, beside, ours = {}, from = origins(text)) => [
  ...[...text.matchAll(LISTED)].flatMap(([, list]) => [...list.matchAll(/(['"`])([a-z][\w-]*)\1/g)].map((m) => m[2])),
  ...[...text.matchAll(ASKED)].filter((m) => (ours[m[1]] ??= reads(text, m[1], beside, from))).map((m) => m[3]),
  // a call is read up to the next one, so that the text is read once
  ...[...text.matchAll(/\bparseArgs\(/g)].flatMap((m, i, all) => {
    const call = text.slice(m.index, all[i + 1]?.index);
    const at = /\boptions\s*:\s*\{/.exec(call);
    return at ? fields(call.slice(at.index + at[0].length)) : [];
  }),
];
// not the tool's own: a command line of another program in a string; the arguments of a call, or a list, whose first
// word is no option (`git('log', '--x')`, `['status', '--x']`); a colour or size of a page
const OTHERS = [
  /(['"`])(?:git|gh|npm|npx|curl|docker)\s(?:(?!\1)[^\n])*\1/g,
  /[([]\s*(['"`])[\w./:@-]*[\w./:@](?<!--[\w-]*)\1\s*,[^)\]]*[)\]]/g,
  /(?:setProperty|getPropertyValue|removeProperty|var)\([^)]*\)/g,
];
function own(text, file, read) {
  const code = uncommented(text ?? '', file);
  const names = declared(code, (path) => read(posix.join(posix.dirname(file), path))).map((name) => `--${name}`);
  return `${OTHERS.reduce((t, re) => t.replace(re, ''), code)}\n${names.join(' ')}`;
}
// node's own options in an npm script
const RUNNER = /(?<![\w-])--(?:import|test|experimental|env-file|no-warnings|max-old-space-size)[\w-]*/g;
/** The options that are in one text and not in the other. */
function moved(a, b) {
  const [x, y] = [a, b].map((t) => new Set(String(t ?? '').match(OPTION) ?? []));
  return [...new Set([...[...x].filter((o) => !y.has(o)), ...[...y].filter((o) => !x.has(o))])];
}

export const PAGE_FOLLOWS = [
  {
    name: 'page-follows',
    asks: ['568c622d'],
    find: (here) => {
      const ours = here.stamp.template?.path === '.'; // the harness itself
      // what this branch gave other options: { name -> options }. A copied tool's are the harness's to tell of
      const given = new Map();
      for (const [file, how] of here.changed) {
        if (how !== 'M' || (!ours && file in (here.stamp.copied ?? {}))) continue;
        if (file === 'package.json') {
          const was = here.parse(here.was(file) ?? '')?.scripts ?? {};
          const now = here.parse(here.read(file))?.scripts ?? {};
          for (const name of Object.keys(now)) {
            if (!(name in was)) continue;
            const options = moved(...[was[name], now[name]].map((s) => String(s).replace(RUNNER, '')));
            if (options.length) given.set(`npm run ${name}`, options);
          }
        } else if (PROGRAM.test(file) && !TEST.test(file)) {
          const options = moved(own(here.was(file), file, here.was), own(here.read(file), file, here.read));
          if (options.length) given.set(file, options);
        }
      }
      if (!given.size) return [];
      const placed = (f) => (ours ? f.replace(/^core\//, '') : f);
      const said = [...here.changed.keys()].flatMap((f) => here.added(f).filter((l) => /page stays true/i.test(l)));
      const out = [];
      const seen = new Set();
      for (const page of here.files) {
        if (!TELLS.test(placed(page)) || (placed(page) !== page && here.files.includes(placed(page)))) continue;
        if (!ours && page in (here.stamp.copied ?? {})) continue;
        if (here.changed.has(page)) continue; // it moved with the code
        let fenced = false;
        here
          .read(page)
          .split('\n')
          .forEach((line, i) => {
            if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
            else
              for (const [name, kind, shown] of named(line, fenced, '.')) {
                if (kind === 'link') continue;
                const key = kind === 'script' ? shown : normalize(name);
                const options = given.get(key) ?? (ours ? given.get(`core/${key}`) : undefined);
                if (!options || said.some((l) => l.includes(shown)) || seen.has(`${page}:${i}:${key}`)) continue;
                seen.add(`${page}:${i}:${key}`);
                out.push([
                  page,
                  `line ${i + 1} names ${shown}, and this branch changed its options (${options.join(' ')}) while the page stays as it was: update the page, or add a line "page stays true: ${shown} …" that says why`,
                ]);
              }
          });
      }
      return out;
    },
  },
];
