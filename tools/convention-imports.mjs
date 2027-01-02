// Parts of check-conventions.mjs: what a file's text alone tells (the type any, imports of the framework), and the saved
// list of shared types that no registry names.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';

/** B-204: where the TypeScript parser finds the type any; the word in a string, a comment or a template's markup is none. */
export function anyTypes(ts, file, text) {
  if (file.endsWith('.html') || !/\bany\b/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) found.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Where a framework-free file imports the framework: any @angular package, but for the allowed names of its core. */
export const frameworkImports = (text, allowed) =>
  [...text.matchAll(/import\s+([^;]*?)\s+from '@angular\/([^']+)'/g)]
    .filter(
      ([, names, from]) =>
        from !== 'core' ||
        !/^\{[^}]*\}$/.test(names) ||
        names
          .slice(1, -1)
          .split(',')
          .some((n) => !allowed.includes(n.trim())),
    )
    .map((m) => m.index);

const BUILT = /^(Component|Directive|Injectable|Service|Pipe)$/;
/** Where a class the framework builds takes something in its constructor; a plain class beside it may (F-173-T27). */
function injectedByConstructor(ts, file, text) {
  if (!/constructor\s*\(\s*[^)\s]/.test(text) || file.endsWith('.html')) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const built = (node) =>
    (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []).some(
      ({ expression: e }) =>
        ts.isCallExpression(e) && BUILT.test(e.expression.getText().split('.').pop()),
    );
  const visit = (node) => {
    if (ts.isClassLike(node) && built(node))
      for (const m of node.members)
        if (ts.isConstructorDeclaration(m) && m.parameters.length) found.push(m.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
/** A config without its comments; a // or /* in a string (a glob, an address) stays. */
const uncommented = (config) =>
  config.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text ?? '');
/** A config that names JavaScript files alone, and that no other config takes over: no place there to write a type. */
function javascriptOnly(path, configs) {
  const list = (key) =>
    new RegExp(`"${key}":\\s*\\[([^\\]]*)\\]`).exec(configs[path])?.[1].match(/"[^"]+"/g) ?? [];
  const files = [...list('include'), ...list('files')];
  const taken = Object.entries(configs).some(([other, config]) =>
    [...(/"extends":\s*("[^"]*"|\[[^\]]*\])/.exec(config)?.[1] ?? '').matchAll(/"([^"]+)"/g)]
      .map(([, to]) => posix.join(posix.dirname(other), to))
      .some((to) => to === path || `${to}.json` === path),
  );
  return !taken && files.length > 0 && files.every((f) => /\.[mc]?jsx?"$/.test(f));
}
const tsconfigs = (root, dir) =>
  (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [])
    .filter((f) => /^tsconfig.*\.json$/.test(f))
    .map((f) => (dir === '.' ? f : `${dir}/${f}`));
/** F-173-T23: strict types are on in the project's own tsconfig.json (TypeScript 6 has them on), no part switched off. */
export function looseTypes(root, typescriptMajor) {
  const out = [];
  const configs = Object.fromEntries(
    [...tsconfigs(root, '.'), ...tsconfigs(root, 'web')].map((f) => [
      f,
      uncommented(readFileSync(join(root, f), 'utf8')),
    ]),
  );
  for (const [f, config] of Object.entries(configs)) {
    if (
      typescriptMajor < 6 &&
      /^(web\/)?tsconfig\.json$/.test(f) &&
      !/"strict":\s*true/.test(config)
    )
      out.push(`${f}: "strict": true is needed`);
    for (const [, off] of config.matchAll(/"(strict\w*|noImplicitAny)":\s*false/g))
      if (off !== 'noImplicitAny' || !javascriptOnly(f, configs)) out.push(`${f}: ${off} is off`);
  }
  return out;
}

/** What only the shape of a file tells: each place with what is wrong there. */
export const shapes = (ts, file, text) => [
  ...anyTypes(ts, file, text).map((index) => [index, 'avoid any; use unknown']),
  ...injectedByConstructor(ts, file, text).map((index) => [
    index,
    'use inject() instead of constructor injection',
  ]),
];

/** The declaration of a type, an interface or a class, as part of a regular expression. */
const KIND = '(?:declare\\s+)?(?:abstract\\s+)?(?:type|interface|class)';
// comments blanked (line breaks kept): an apostrophe in one inside the braces is not a quote; a string is
// matched first and kept, so a comment opener inside it opens none (B-215-T02)
const blankComments = (code) =>
  code.replace(
    /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (m) => (m[0] === '/' ? m.replace(/[^\n]/g, ' ') : m),
  );

/** Where a type, an interface or a class of this name is declared, or -1; `before`: what stands before it, a pattern. */
function declaredAt(code, name, before = '') {
  const plain = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = code.match(new RegExp(`^\\s*${before}${KIND}\\s+${plain}(?![\\w$])`, 'm'));
  return found ? found.index + found[0].search(/\S/) : -1;
}
/** Where a module's default export is declared, if it is a type, an interface or a class: in place, or by name; or -1. */
function defaultAt(code) {
  const found = code.match(new RegExp(`^\\s*export\\s+default\\s+${KIND}(?=[\\s{])`, 'm'));
  if (found) return found.index + found[0].indexOf('export');
  const name = code.match(/^\s*export\s+default\s+(\w+)\s*;?\s*$/m)?.[1];
  return name ? declaredAt(code, name) : -1;
}
// whether a module declares a shared thing: an exported type, interface or class, its default export included,
// declared there or by name below (`export default Name;`)
const declaresType = (code) => {
  if (new RegExp(`^\\s*export\\s+(?:default\\s+)?${KIND}[\\s{]`, 'm').test(code)) return true;
  const name = code.match(/^\s*export\s+default\s+(\w+)\s*;?\s*$/m)?.[1];
  return !!name && new RegExp(`^\\s*${KIND}\\s+${name}\\b`, 'm').test(code);
};

const IDENT = /^[A-Za-z_$][\w$]*$/;
/** F-157-T01: every type, interface, class or module that a page imports: Map of { file, name, index, pages }, by the file
 * that declares it. `text`: what each file says; `tsApp`: the source files of the app. */
export function sharedTypes(text, tsApp) {
  const resolveImport = (from, spec) => {
    // an explicit .ts extension is the file as written; a .js one names its .ts source
    const written = join(dirname(from), spec);
    const base = written.replace(/\.[mc]?js$/, '');
    return [written, `${base}.ts`, join(base, 'index.ts')].find((f) => tsApp.includes(f));
  };
  // file\0name (name * : the module as a whole, by a default or namespace import) -> the pages importing it
  const importers = new Map();
  for (const page of tsApp)
    for (const m of blankComments(text[page]).matchAll(
      /import\s+(?:type\s+)?([^;'"]*?)\s*from\s*['"](\.[^'"]*)['"]/g,
    )) {
      const target = resolveImport(page, m[2]);
      if (!target || target === page) continue;
      const names = (m[1].match(/\{([^}]*)\}/)?.[1] ?? '')
        .split(',')
        .map(
          (n) =>
            n
              .trim()
              .replace(/^type\s+/, '')
              .split(/\s+as\s+/)[0],
        )
        // only a name goes on (a comment in the braces does not): it is put into a regular expression below
        .filter((n) => IDENT.test(n));
      if (m[1].replace(/\{[^}]*\}/, '').replace(/[\s,]/g, '')) names.push('*');
      for (const n of names) {
        const key = `${target}\0${n}`;
        importers.set(key, (importers.get(key) ?? new Set()).add(page));
      }
    }
  // F-157-T02: a name is followed through `export [type] { X [as Y] } from` barrels to the file that declares it
  const declared = (file, name, seen = new Set()) => {
    if (seen.has(`${file}\0${name}`)) return null;
    seen.add(`${file}\0${name}`);
    const code = blankComments(text[file]);
    const index = declaredAt(code, name, 'export\\s+');
    if (index >= 0) return { file, name, index };
    for (const m of code.matchAll(
      /^\s*export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/gm,
    )) {
      const target = resolveImport(file, m[2]);
      if (!target) continue;
      for (const item of m[1].split(',')) {
        const [local, exported = local] = item
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/);
        if (exported === name && IDENT.test(local)) {
          const found = declared(target, local, seen);
          if (found) return found.name === 'default' ? { ...found, name: exported } : found;
        }
      }
    }
    // B-215-T03: `export { default as X } from` reaches the module's default export: a type, interface or class
    // declared there, or named below (`export default Name;`)
    if (name === 'default') {
      const at = defaultAt(code);
      if (at >= 0) return { file, name, index: at };
    }
    // B-215-T03: a name of a local `export [type] { X [as Y] }` list is declared above in the file, or imported
    // first (`import [type] { X [as L] } from`, or a default import): follow it; an import that cannot be
    // followed names the barrel
    for (const m of code.matchAll(/^\s*export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/gm)) {
      for (const item of m[1].split(',')) {
        const [local, exported = local] = item
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/);
        if (exported !== name || !IDENT.test(local)) continue;
        const at = declaredAt(code, local, '(?:export\\s+)?');
        if (at >= 0) return { file, name: local, index: at };
        for (const imp of code.matchAll(
          /^\s*import\s+(?:type\s+)?([^;'"]*?)\s*from\s*['"](\.[^'"]*)['"]/gm,
        )) {
          const braces = (imp[1].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map((n) =>
            n
              .trim()
              .replace(/^type\s+/, '')
              .split(/\s+as\s+/),
          );
          const original = braces.find(([n, alias = n]) => alias === local)?.[0];
          const viaDefault = imp[1].replace(/\{[^}]*\}/, '').replace(/[\s,]/g, '') === local;
          if (!viaDefault && !original) continue;
          const target = resolveImport(file, imp[2]);
          if (!target) return { file, name, index: m.index + m[0].indexOf('export'), open: true };
          const found = declared(target, viaDefault ? 'default' : original, seen);
          if (found) return found.name === 'default' ? { ...found, name: local } : found;
        }
      }
    }
    // a function, constant or enum, or a name of a local `export { }` list, is no shared type and ends the search
    const plain = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (
      new RegExp(
        `^\\s*export\\s+(?:declare\\s+)?(?:(?:async\\s+)?function\\s*\\*?|const\\s+enum|const|let|var|enum|namespace)\\s*${plain}(?![\\w$])`,
        'm',
      ).test(code) ||
      [...code.matchAll(/^\s*export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/gm)].some((m) =>
        m[1].split(',').some((item) => item.trim().split(/\s+/).at(-1) === name),
      )
    )
      return { value: true };
    // B-215-T01: `export [type] * from` re-exports every name: look in each target (a cycle ends at `seen`). A
    // barrel with a target that cannot be followed (no source file of the app) is named, never skipped silently.
    let unfollowed = null;
    for (const m of code.matchAll(/^\s*export\s+(?:type\s+)?\*\s*from\s*['"](\.[^'"]*)['"]/gm)) {
      const target = resolveImport(file, m[1]);
      if (!target) {
        unfollowed ??= { file, name, index: m.index + m[0].indexOf('export'), open: true };
        continue;
      }
      const found = declared(target, name, seen);
      if (found && !found.open) return found;
      unfollowed ??= found;
    }
    return unfollowed;
  };
  const shared = new Map();
  for (const [key, importing] of importers) {
    const [at, imported] = key.split('\0');
    // a module imported whole counts only when it declares a type, interface or class; a function-only one never
    const found =
      imported === '*'
        ? declaresType(blankComments(text[at]))
          ? { file: at, name: '*', index: 0 }
          : null
        : declared(at, imported);
    if (!found || found.value) continue;
    const id = `${found.file}\0${found.name}`;
    const entry = shared.get(id) ?? { ...found, pages: new Set() };
    for (const p of importing) entry.pages.add(p);
    shared.set(id, entry);
  }
  return shared;
}

/** The shared things that a registry (docs/entities.json) neither lists, by name or file, nor allows. */
export function unlisted({ root, entities, allow }, shared) {
  const of = (list) => (Array.isArray(list) ? list : []).filter((e) => e && typeof e === 'object');
  const [listed, allowed] = [of(entities), of(allow)];
  const at = (e) => (typeof e.file === 'string' ? join(root, e.file) : '');
  const files = new Set([...listed, ...allowed.filter((a) => a.name === undefined)].map(at));
  const names = new Set(listed.flatMap((e) => (Array.isArray(e.names) ? e.names : [])));
  const pairs = new Set(
    allowed.filter((a) => a.name !== undefined).map((a) => `${at(a)}\0${a.name}`),
  );
  return [...shared.values()].filter(
    ({ file, name, pages }) =>
      pages.size >= 2 &&
      !files.has(file) &&
      !(name !== '*' && (names.has(name) || pairs.has(`${file}\0${name}`))),
  );
}

// F-157-T03: docs/entities-baseline.json lists today's gaps (name, file) once; the list only shrinks. --baseline
// writes it the first time, and afterwards removes entries (listed since, or no longer shared); an entry gone from
// its file may be replaced by one new entry of the same name in another file (a move), never by a second one.
export function savedGaps({ root, defaultBranch, text, tsApp, gaps, problems, report }) {
  const fromHere = (f) => relative(root, f).split(sep).join('/');
  const baselineFile = join(root, 'docs/entities-baseline.json');
  const writingBase = process.argv.includes('--baseline');
  const keyOf = (file, name) => `${fromHere(file)}\0${name}`;
  /** The entries of a list, or null when the text is none. */
  const entriesOf = (list) => {
    try {
      const doc = JSON.parse(list);
      const fine = (e) =>
        typeof e?.file === 'string' &&
        typeof e.name === 'string' &&
        (e.name === '*' || IDENT.test(e.name));
      return doc?.version === 1 && Array.isArray(doc.entries) && doc.entries.every(fine)
        ? doc.entries
        : null;
    } catch {
      return null; // no JSON: the caller names the file
    }
  };
  const exists = existsSync(baselineFile);
  const base = exists ? entriesOf(readFileSync(baselineFile, 'utf8')) : null;
  if (exists && !base)
    problems.push(
      'docs/entities-baseline.json must hold { version: 1, entries: [{ name, file }] }',
    );
  const known = new Set((base ?? []).map((e) => keyOf(join(root, e.file), e.name)));
  // the list of the default branch holds too, as for hand-built parts: an entry written by hand, or a list taken
  // away and written anew, would take today's gaps in
  const git = (...args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 256 * 1024 * 1024,
      });
    } catch {
      return null; // no git here, or no such file there
    }
  };
  const from = git('merge-base', 'HEAD', `origin/${defaultBranch}`)?.trim();
  const onMain = (path) => (from ? git('show', `${from}:./${path}`) : null);
  const mainText = onMain('docs/entities-baseline.json');
  const mainFile = mainText === null ? null : entriesOf(mainText);
  if (mainText !== null && !mainFile)
    console.log(
      'docs/entities-baseline.json on main is broken: the list here is held to the gaps that main has, until this is there',
    );
  // without main nothing says what was there before: it is said, and refused on a computer of CI, which can fetch it
  if (!from && (exists || writingBase)) {
    const said = `origin/${defaultBranch} is not here, so nothing holds docs/entities-baseline.json to what it has: fetch it (fetch-depth: 0)`;
    if (process.env.CI && git('remote', 'get-url', 'origin')) problems.push(said);
    else console.log(said);
  }
  /** What main shares and its registry neither lists nor allows: its own files are read, so a name in a comment, one
   * that this branch makes shared, or one whose entry this branch takes out, is none. */
  const gapsOnMain = () => {
    let registry;
    try {
      registry = JSON.parse(onMain('docs/entities.json') ?? '{}') ?? {};
    } catch {
      console.log(
        'docs/entities.json on main cannot be read, so no gap of main is known: repair it in a change of its own first',
      );
      return [];
    }
    const all = (...args) => new Set((git(...args) ?? '').split('\0').filter(Boolean));
    const there = all('ls-tree', '-r', '--name-only', '-z', from);
    const changed = all('diff', '--name-only', '--no-renames', '--relative', '-z', from);
    const files = tsApp.filter((f) => there.has(fromHere(f)));
    const was = Object.fromEntries(
      files.map((f) => [f, changed.has(fromHere(f)) ? (onMain(fromHere(f)) ?? '') : text[f]]),
    );
    return unlisted({ ...registry, root }, sharedTypes(was, files)).map(({ file, name }) => ({
      file: fromHere(file),
      name,
    }));
  };
  const first = writingBase && !exists && !mainFile;
  const mainList = mainFile ?? (from && (base || first) ? gapsOnMain() : null);
  const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declares = (code, name) =>
    new RegExp(
      `^\\s*(?:export\\s+)?(?:default\\s+)?${KIND}\\s+${escaped(name)}(?![\\w$])`,
      'm',
    ).test(blankComments(code));
  /** Whether what an entry names still stands in its file: then one of that name elsewhere is a second one. */
  const stands = ({ file, name }) => {
    const code = text[join(root, file)];
    return code !== undefined && (name === '*' || declares(code, name));
  };
  const byHand = [];
  if (base && mainList) {
    const kept = new Set(mainList.map((e) => keyOf(join(root, e.file), e.name)));
    const left = mainList.filter(
      (e) => !known.has(keyOf(join(root, e.file), e.name)) && !stands(e),
    );
    for (const e of base) {
      if (kept.has(keyOf(join(root, e.file), e.name))) continue;
      const at = left.findIndex((old) => old.name === e.name);
      if (at < 0) byHand.push(e);
      else left.splice(at, 1);
    }
    for (const e of byHand)
      problems.push(
        `${e.name} (${e.file}) is in docs/entities-baseline.json and not in ${mainFile ? 'the list of main, which only gets shorter' : 'the gaps that main has'}: list it under an entity (file, names) or allow it with a reason`,
      );
  }
  const current = new Set(gaps.map((g) => keyOf(g.file, g.name)));
  const refused = [];
  const gone = (base ?? []).filter((e) => !current.has(keyOf(join(root, e.file), e.name)));
  const moved = new Set();
  if (base && writingBase)
    for (const g of gaps) {
      if (known.has(keyOf(g.file, g.name))) continue;
      const old = gone.find((e) => e.name === g.name && !moved.has(e) && !stands(e));
      if (old) moved.add(old);
      else refused.push(g);
    }
  // the first list takes the gaps that the default branch has, not what the same change brings
  if (first && mainList) {
    const there = new Set(mainList.map((e) => keyOf(join(root, e.file), e.name)));
    refused.push(...gaps.filter((g) => !there.has(keyOf(g.file, g.name))));
  }
  const takenAway = writingBase && !exists && !!mainFile && gaps.length > 0;
  if (takenAway)
    problems.push(
      `main has docs/entities-baseline.json and it is gone here: take it back (git checkout ${from.slice(0, 7)} -- docs/entities-baseline.json), then run --baseline`,
    );
  const baselining = writingBase && !takenAway && (!exists || !!base);
  for (const gap of gaps) {
    const { file, name, index, pages } = gap;
    if (baselining ? !refused.includes(gap) : known.has(keyOf(file, name))) continue;
    const list = [...pages].map(fromHere).sort().join(', ');
    if (baselining)
      problems.push(
        `--baseline only removes: ${name} (${fromHere(file)}) is imported by ${pages.size} pages (${list}) and is not in docs/entities-baseline.json${base ? '' : ', nor on main'}: list it under an entity (file, names) or allow it with a reason`,
      );
    else
      report(
        file,
        index,
        `${name === '*' ? 'this module' : name} is imported by ${pages.size} pages (${list}) and is neither in docs/entities.json entities nor in its allow list: list it under an entity (file, names) or allow it with a reason`,
      );
  }
  if (base && !writingBase)
    for (const e of gone)
      problems.push(
        `${e.file}: ${e.name} is in docs/entities-baseline.json but is listed, allowed or no longer shared: run node tools/check-conventions.mjs --baseline and commit it in this PR`,
      );
  if (baselining && !refused.length && !byHand.length && (base || gaps.length)) {
    const entries = gaps
      .map((g) => ({ name: g.name, file: fromHere(g.file) }))
      .sort((a, b) => (a.file === b.file ? (a.name < b.name ? -1 : 1) : a.file < b.file ? -1 : 1));
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(baselineFile, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
    console.log(`docs/entities-baseline.json: ${entries.length} entries`);
    if (!base)
      for (const e of entries) {
        if (e.name === '*') continue;
        const others = tsApp
          .filter((f) => fromHere(f) !== e.file && declares(text[f], e.name))
          .map(fromHere);
        if (others.length)
          console.log(`${e.name} (${e.file}) is declared again in ${others.join(', ')}`);
      }
  }
}
