// What a project builds by hand, for check-conventions.mjs: the parts and looks of each file (F-173-T01), and how often the
// pages draw a part whose markup is written once (F-174-T05). Copied from the project harness `angular/tools/`.
// Text patterns: a loop whose list only the running app knows, and a component that code makes, draw once here.
import { posix } from 'node:path';

// Refused by default: every element that is not plain text or arrangement, every role, every declaration that gives a
// look, a global rule for a plain element (it bends each library part that has one inside), and a piece that stands in
// two files: a style rule of three lines or more, or five elements in a row.
const PLAIN = new Set(
  'a abbr b bdi br cite code dd div dl dt em h1 h2 h3 h4 h5 h6 html head body title meta link base script i kbd label li main mark ol p pre q s samp section small span strong sub sup time u ul var wbr ng-container ng-content ng-template router-outlet'.split(
    ' ',
  ),
);
const LOOK =
  /^(?:background(?:-color|-image)?|border(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?(?:-(?:color|style|width|radius))?|border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius|box-shadow|text-shadow|filter|backdrop-filter|font-family)$/;
const NO_LOOK = /^(?:0|none|transparent|inherit|unset|initial|revert)$/;
// Roles that make a control or a panel; a region, a status or a list says what text is.
const WIDGET = new Set(
  'alertdialog button checkbox combobox dialog grid listbox menu menubar menuitem option progressbar radio radiogroup searchbox slider spinbutton switch tab tablist tabpanel textbox toolbar tooltip tree treegrid treeitem'.split(
    ' ',
  ),
);

/** What finds an entry of the role map in markup. [role=menu] in a selector (a query, a style) is no markup;
 * [role]="…" and [attr.role]="…" are bindings (B-205). */
export const builds = (match) =>
  match.startsWith('[role=')
    ? new RegExp(
        `(?<![\\w-])(?:\\[(?:attr\\.)?role\\]|(?<!\\[\\s*)(?:attr\\.)?role)["']?\\s*[:=]\\s*["'\`]{0,2}${match.slice(6, -1)}(?![\\w-])`,
        'gi',
      )
    : new RegExp(`<${match}(?=[\\s>/])`, 'gi');

const literals = (code, key) =>
  [
    ...code.matchAll(
      new RegExp(
        `\\b${key}:\\s*\\[?\\s*(\`(?:[^\`\\\\]|\\\\.)*\`|'(?:[^'\\\\\\n]|\\\\.)*'|"(?:[^"\\\\\\n]|\\\\.)*")`,
        'g',
      ),
    ),
  ]
    .map(([, literal]) => literal.slice(1, -1))
    .join('\n');
const uncommented = (html) =>
  html
    .split('<!--')
    .map((part, i) => (i ? part.split('-->').slice(1).join('-->') : part))
    .join('');
/** The elements of a template that no library part covers, and its roles: each one's kind. */
const own = (html, mapped) => [
  ...[...html.matchAll(/<([a-z][a-z0-9-]*)(?=[\s/>])/g)]
    .map(([, tag]) => tag)
    .filter((tag) => !PLAIN.has(tag) && !tag.includes('-') && !mapped.has(tag)),
  ...[...html.matchAll(/(?:^|[\s"'])role="([a-z]+)"/g)]
    .filter(([, role]) => WIDGET.has(role) && !mapped.has(`[role=${role}]`))
    .map(([, role]) => `[role=${role}]`),
];

// ------------------------------------------------------------------------------------------------------------- styles

/** Styles without comments; a mark in a quoted text stands for itself and opens, ends or names nothing. */
const readable = (css, lineComments) =>
  css.replace(
    /("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g,
    (all, quoted, space) => {
      if (quoted)
        return quoted.replace(/[{};:,@]/g, (c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
      return all.startsWith('/*') ? '' : lineComments ? space : all;
    },
  );
/** The selectors of a list; a comma inside brackets is part of one. */
function selectors(list) {
  const out = [''];
  let deep = 0;
  for (const c of list) {
    if (/[([]/.test(c)) deep++;
    else if (/[)\]]/.test(c)) deep--;
    if (c === ',' && !deep) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim());
}
/** How many plain elements a selector reaches wherever they stand. */
const plainOnes = (list) =>
  selectors(list).reduce((n, one) => {
    const any = /^:(?:is|where)\((.*)\)$/s.exec(one);
    if (any) return n + plainOnes(any[1]);
    const plain = /^[a-z][a-z0-9]*(?::[a-z-]+)*$/.test(one) && !/^(?:html|body|from|to)$/.test(one);
    return n + plain;
  }, 0);
/** Whether a block holds its rules to a part of the page: each selector names a class, an attribute, an id or a component. */
const holds = (selector, roots) =>
  !/^@/.test(selector) &&
  selectors(selector).every(
    (s) => /[.#[]|(?:^|[\s>+~])[a-z][a-z0-9]*-/.test(s) && !onRoot(s, roots),
  );
/** Whether a selector is the page itself: html, body or :root with whatever it has, or only classes those two carry. */
function onRoot(selector, roots) {
  const one = selector.replace(/\([^)]*\)/g, '');
  if (/[\s>+~]/.test(one)) return false;
  if (/^(?:html|body|:root)(?![\w-])/.test(one)) return true;
  return (
    /^(?:\.[\w-]+)+$/.test(one) &&
    one
      .slice(1)
      .split('.')
      .every((name) => roots.has(name))
  );
}
/** The rules without a block inside: { selector, lines, held: a block around it holds it to a part of the page }. */
function rulesOf(css, roots) {
  const around = new Map();
  const open = [];
  let from = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') {
      around.set(
        i,
        open.some((s) => holds(s, roots)),
      );
      open.push(css.slice(from, i).trim());
    } else if (css[i] === '}') open.pop();
    if (/[{};]/.test(css[i])) from = i + 1;
  }
  return [...css.matchAll(/([^{};]*)\{([^{}]*)\}/g)].map(({ 1: selector, 2: body, index }) => ({
    selector,
    held: around.get(index + selector.length),
    lines: body
      .split(';')
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .filter(Boolean),
  }));
}

/** What each file builds by hand, by kind. `files`: [path, text]; `everywhere`: whether a style file reaches every page. */
export function handBuilt(files, mapped, everywhere) {
  const found = new Map();
  const pieces = new Map();
  const roots = new Set(
    files
      .filter(([rel]) => rel.endsWith('.html'))
      .flatMap(([, code]) => [...code.matchAll(/<(?:html|body)\b[^>]*\sclass="([^"]*)"/g)])
      .flatMap(([, names]) => names.split(/\s+/).filter(Boolean)),
  );
  for (const [rel, code] of files) {
    const sheet = /\.(css|scss)$/.test(rel);
    const html = uncommented(
      rel.endsWith('.html') ? code : sheet ? '' : literals(code, 'template'),
    );
    const css = readable(
      sheet ? code : literals(code, 'styles').replace(/\\(['"`])/g, '$1'),
      sheet,
    );
    const counts = {};
    const add = (kind, n = 1) => n && (counts[kind] = (counts[kind] ?? 0) + n);
    for (const kind of own(html, mapped)) add(kind);
    const seen = new Set();
    for (const { selector, lines, held } of rulesOf(css, roots)) {
      for (const line of lines) {
        const [name = '', value = ''] = line.split(/:\s*/, 2);
        // B-238: in @font-face the family names a font file, and draws nothing
        const names = name === 'font-family' && /^@font-face$/i.test(selector.trim());
        if (LOOK.test(name) && !NO_LOOK.test(value) && !names) add('look');
      }
      if (sheet && !held && everywhere(rel)) add('rule for a plain element', plainOnes(selector));
      if (lines.length >= 3) seen.add(lines.toSorted().join('; '));
    }
    const tags = [...html.matchAll(/<([a-z][\w-]*)((?:[^<>"]|"[^"]*")*)>/g)].map(
      ([, tag, rest]) =>
        `${tag}.${(/\sclass="([^"]*)"/.exec(rest)?.[1] ?? '').split(/\s+/).sort().join('.')}`,
    );
    for (let i = 0; i + 5 <= tags.length; i++) {
      const five = tags.slice(i, i + 5);
      if (new Set(five).size >= 3) seen.add(five.join(' '));
    }
    for (const piece of seen) pieces.set(piece, [...(pieces.get(piece) ?? []), rel]);
    found.set(rel, counts);
  }
  for (const at of pieces.values())
    if (at.length > 1) for (const rel of at) found.get(rel).copy = (found.get(rel).copy ?? 0) + 1;
  return found;
}

// --------------------------------------------------------------------------------------- what is written once, and drawn

/** How many things a list holds that is written out from `from`, its opening bracket; at least one. */
function lengthOf(code, from) {
  let deep = 0,
    quote = '',
    n = 0,
    something = false;
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (/['"`]/.test(c)) {
      quote = c;
      something = true;
    } else if (/[[({]/.test(c)) something = deep++ > 0 || something;
    else if (/[\])}]/.test(c)) {
      if (!--deep) return Math.max(1, n + something);
      something = true;
    } else if (c === ',' && deep === 1) {
      n++;
      something = false;
    } else if (/\S/.test(c)) something = true;
  }
  return 1;
}
/** How often an `@for` with this head draws: the length of a list written out in it, or in the component's own code. */
function turns(head, code) {
  const list = /^\s*[\w$]+\s+of\s+([\s\S]*)$/.exec(head)?.[1].trim() ?? '';
  if (list.startsWith('[')) return lengthOf(list, 0);
  const name = /^([\w$]+)(?:\(\))?\s*(?:;|$)/.exec(list)?.[1];
  const at =
    name &&
    new RegExp(
      `(?<![\\w$.])${name.replaceAll('$', '\\$')}\\b[^=;\\n(]*=\\s*(?:(?:signal|computed)(?:<[^>\\n]*>)?\\(\\s*(?:\\(\\)\\s*=>\\s*)?)?(?=\\[)`,
    ).exec(code);
  return at ? lengthOf(code, at.index + at[0].length) : 1;
}
const TOKENS =
  /<\/ng-template\s*>|<([a-z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|\{\{[\s\S]*?\}\}|@for\s*\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)\s*\{|\{|\}/g;

/**
 * What the pages of a project draw: { written, drawn }, each { <kind>: n }. Markup inside a named template counts for each
 * place that draws it, that of a component for each place that uses it, and that of a loop for each thing of a list
 * that is written out. `files`: [path, text]; `kindsOf(file, tag)`: what an element builds by hand.
 */
export function drawn(files, kindsOf) {
  const text = new Map(files);
  const units = []; // one for each template: its file, its markup, the code of its component
  const byTag = new Map();
  const templated = new Set();
  for (const [file, code] of files) {
    if (!file.endsWith('.ts')) continue;
    for (const part of code.split(/(?=@Component\s*\()/)) {
      if (!/^@Component/.test(part)) continue;
      const beside = /\btemplateUrl:\s*['"`]([^'"`]+)['"`]/.exec(part)?.[1];
      const at = beside ? posix.join(posix.dirname(file), beside) : file;
      const unit = {
        id: `${at}:${units.length}`,
        file: at,
        code: part,
        html: beside ? (text.get(at) ?? '') : literals(part, 'template'),
      };
      templated.add(at);
      units.push(unit);
      for (const tag of (/\bselector:\s*['"`]([^'"`]+)['"`]/.exec(part)?.[1] ?? '').split(
        /\s*,\s*/,
      ))
        if (/^[a-z][\w-]*$/.test(tag)) byTag.set(tag, unit.id);
    }
  }
  for (const [file, html] of files)
    if (file.endsWith('.html') && !templated.has(file))
      units.push({ id: file, file, code: '', html });

  const places = new Map(); // what draws a template or a component: [the one around it, how often]
  const parts = [];
  for (const { id, file, code, html } of units) {
    const around = [id];
    const loops = [];
    const sites = []; // named templates may stand below the place that draws them
    const named = new Set();
    for (const [all, tag, rest = '', head] of uncommented(html).matchAll(TOKENS)) {
      const times = loops.reduce((a, b) => a * b, 1);
      if (all.startsWith('</')) {
        if (around.length > 1) around.pop();
      } else if (tag) {
        const holder = around.at(-1);
        parts.push({ holder, times, kinds: kindsOf(file, all) });
        const outlet = /ngTemplateOutlet\]?\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(rest);
        if (outlet) sites.push([(outlet[1] ?? outlet[2]).split(';')[0], holder, times]);
        if (byTag.has(tag))
          places.set(byTag.get(tag), [...(places.get(byTag.get(tag)) ?? []), [holder, times]]);
        if (tag === 'ng-template' && !rest.trimEnd().endsWith('/')) {
          const name = /\s#([\w$]+)/.exec(rest)?.[1];
          if (name) named.add(name);
          around.push(name ? `${id}#${name}` : holder);
        }
      } else if (head !== undefined) loops.push(turns(head, code));
      else if (all === '{') loops.push(1);
      else if (all === '}') loops.pop();
    }
    for (const [expression, holder, times] of sites)
      for (const name of new Set(expression.match(/[\w$]+/g)))
        if (named.has(name))
          places.set(`${id}#${name}`, [...(places.get(`${id}#${name}`) ?? []), [holder, times]]);
  }
  const known = new Map();
  const often = (id, path = []) => {
    if (known.has(id)) return known.get(id);
    if (path.includes(id)) return 0; // a tree draws itself
    const n = (places.get(id) ?? []).reduce(
      (sum, [holder, times]) => sum + times * often(holder, [...path, id]),
      0,
    );
    // a template stands in its component, and is drawn as often as that one when nobody here says how often
    const least = id.includes('#') ? often(id.slice(0, id.lastIndexOf('#')), [...path, id]) : 1;
    known.set(id, Math.max(n, least, 1));
    return known.get(id);
  };
  const out = { written: {}, drawn: {} };
  for (const { holder, times, kinds } of parts)
    for (const kind of kinds) {
      out.written[kind] = (out.written[kind] ?? 0) + 1;
      out.drawn[kind] = (out.drawn[kind] ?? 0) + times * often(holder);
    }
  return out;
}

/** What an element builds by hand, for `drawn`: the kinds of the role map, and with `all` every other one. */
export const kindsIn = (roles, all) => {
  const patterns = roles.flatMap(({ role, match }) => match.map((m) => [role, builds(m)]));
  const mapped = new Set(roles.flatMap((r) => r.match));
  return (tag) => [
    ...patterns.flatMap(([role, pattern]) => (tag.match(pattern) ?? []).map(() => role)),
    ...(all ? own(tag, mapped) : []),
  ];
};

/**
 * The parts that are written less often than they are drawn since somebody joined their markup: { <kind>: n }, which stay
 * in the count. `was`: those of the default branch; `before` and `now`: what `drawn` says of it and of this folder;
 * `fell`: by how much the count of each kind in the files went down.
 */
export function joinedParts({ was = {}, before, now, fell }) {
  const out = {};
  for (const kind of new Set([...Object.keys(was), ...Object.keys(before.written)])) {
    const less = (what) => Math.max(0, (before[what][kind] ?? 0) - (now[what][kind] ?? 0));
    const n = (was[kind] ?? 0) + Math.min(less('written'), fell[kind] ?? 0) - less('drawn');
    const most = (now.drawn[kind] ?? 0) - (now.written[kind] ?? 0);
    if (Math.min(n, most) > 0) out[kind] = Math.min(n, most);
  }
  return out;
}
