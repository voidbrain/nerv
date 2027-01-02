#!/usr/bin/env node
// F-173-T14: code nothing uses, in every stack: an exported function, class or constant whose name stands nowhere but in
// its own declaration, and a source file whose name no other tracked file holds. "Replacing a feature removes its state,
// helpers and tests too: no dead code."
// It reads the tracked .mjs, .js, .cjs, .ts and .mts files the project owns: not the harness's copies (.harness.json
// `copied`) and, in an Angular project, not the folders check:conventions reads (conventions.sourceDirs). What a package
// that is not private exports is used outside, with what its entries re-export. A word count, not type analysis: a name
// used under the same spelling elsewhere passes. Settings, .harness.json `unused`:
//   ignore  path prefixes to skip, e.g. fixtures a tool reads by folder
//   allow   [{ "file", "name"?, "reason" }]: one that stays although nothing names it; an entry with nothing to excuse
//           fails, so the list only gets shorter
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:[mc]?js|[mc]?ts)$/;
const TEXT = /\.(?:[mc]?js|[mc]?ts|json|ya?ml|md|html|css|sh|zsh|toml)$/;
const TEST =
  /(?:^|\/)(?:tests?|e2e|fixtures)\/|(?:\.|-|_)(?:spec|test)\.[mc]?[jt]s$|(?:^|\/)test-[^/]*$|\.config\.[mc]?[jt]s$|\.d\.ts$/;
const EXPORT =
  /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm;
const LIST = /^export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/gm;

const strings = (value) =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

/** Files and names that are the package's API: what the entries of a package that is not private export. */
function published(pkg, text) {
  const files = new Set();
  const source = (path) => {
    const p = posix.normalize(path);
    return [p, p.replace(/^dist\//, 'src/').replace(/\.d\.ts$|\.[mc]?js$/, '.ts'), `${p}.ts`].find((f) => text.has(f));
  };
  const add = (file) => {
    if (!file || files.has(file)) return;
    files.add(file);
    for (const m of text.get(file).matchAll(/^\s*export\s+\*\s*(?:as\s+\w+\s*)?from\s*['"](\.[^'"]*)['"]/gm))
      add(source(posix.join(posix.dirname(file), m[1])));
  };
  if (pkg.private !== true) for (const e of [pkg.exports, pkg.main, pkg.types].flatMap(strings)) add(source(e));
  return files;
}

/** The problems of `files` ([path, text]); settings: { pkg, skip (prefixes), copied, allow }. */
export function unused(files, { pkg = {}, skip = [], copied = [], allow = [] } = {}) {
  const text = new Map(files);
  const own = [...text.keys()].filter(
    (f) => CODE.test(f) && !TEST.test(f) && !copied.includes(f) && !skip.some((prefix) => f.startsWith(prefix)),
  );
  const api = published(pkg, text);
  const counts = new Map(); // every word of the code files, counted once for all names
  const tested = new Map(); // the same in tests: what only its own test uses is not used
  for (const [f, t] of text)
    if (CODE.test(f)) {
      const into = TEST.test(f) ? tested : counts;
      for (const w of t.match(/[A-Za-z_$][\w$]*/g) ?? []) into.set(w, (into.get(w) ?? 0) + 1);
    }
  const found = [];
  for (const file of own) {
    if (api.has(file)) continue;
    const name = basename(file).replace(CODE, '');
    const word = new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
    if (name !== 'index' && ![...text].some(([f, t]) => f !== file && word.test(t)))
      found.push({ file, message: 'no other file names it' });
    const source = text.get(file);
    const exported = [...source.matchAll(EXPORT)].map((m) => [m[1], m.index, 1]);
    for (const m of source.matchAll(LIST))
      for (const part of m[1].split(',')) {
        const [local, as] = part
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/);
        // declared here and named in the list: two words that are no use of it
        if (local && as !== 'default') exported.push([as ?? local, m.index, as ? 1 : 2]);
      }
    // a file that only tests name, and not only the test that has its name, is there for them
    const users = [...text].filter(([f, t]) => f !== file && CODE.test(f) && word.test(t)).map(([f]) => f);
    const helper =
      /fixture|helper|mock/i.test(name) ||
      (users.every((f) => TEST.test(f)) && users.some((f) => !basename(f).includes(name)));
    for (const [symbol, index, own] of exported)
      if ((counts.get(symbol) ?? 0) <= own && !(helper && tested.has(symbol)))
        found.push({
          file,
          name: symbol,
          line: source.slice(0, index).split('\n').length,
          message: tested.has(symbol) ? `${symbol} is used by its test only` : `${symbol} is exported but never used`,
        });
  }
  const excused = new Set();
  const left = found.filter((p) => {
    const at = allow.findIndex((a) => a.file === p.file && a.name === p.name);
    if (at >= 0) excused.add(at);
    return at < 0;
  });
  return [
    ...left.map((p) => `${p.file}${p.line ? `:${p.line}` : ''}: ${p.message}`),
    ...allow.flatMap((a, i) =>
      !a?.file || !String(a.reason ?? '').trim()
        ? [`unused.allow: entry ${i + 1} needs a file and a reason`]
        : excused.has(i)
          ? []
          : [`unused.allow: ${a.file}${a.name ? ` ${a.name}` : ''} excuses nothing now: remove it`],
    ),
  ];
}

const ROUTE = /\b(?:app|router|server|api)\.(?:get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`]*)['"`]/g;
const PART = /selector:\s*['"]([\w-]+)['"][^]*?\bclass\s+(\w+)/g;
const LISTS = /^(?!docs\/(?:work|archive)\/)(?:\.github\/.*|.*\.(?:json|md))$/; // scripts, workflows, settings, guides

/**
 * F-173-T76: what is built and never reached, which the export and file-name checks above cannot see: a route no page
 * or program calls (its static path stands in no other file), a tool in tools/ that no script, workflow, settings
 * file or guide names and no other code imports, and a component whose selector no template holds and no route or bootstrap
 * names. A text search, like the checks above. `files` are [path, text]; settings: { copied }.
 */
export function neverReached(files, { copied = [] } = {}) {
  const own = files.filter(([f]) => !copied.includes(f) && !TEST.test(f));
  const line = (text, index) => text.slice(0, index).split('\n').length;
  const found = [];
  for (const [file, text] of own) {
    if (CODE.test(file))
      for (const m of text.matchAll(ROUTE)) {
        const fixed = m[1].split(/[:*]/)[0];
        if (fixed.length > 1 && !own.some(([f, t]) => f !== file && t.includes(fixed)))
          found.push(`${file}:${line(text, m.index)}: route ${m[1]} is never called`);
      }
    if (/\.ts$/.test(file))
      for (const m of text.matchAll(PART)) {
        const tag = new RegExp(`<${m[1]}(?![\\w-])`);
        const named = new RegExp(`(?<![\\w$])${m[2]}(?![\\w$])`);
        if (
          !own.some(
            ([f, t]) =>
              f !== file &&
              (tag.test(t) || (/\b(?:component|loadComponent|bootstrapApplication)\b/.test(t) && named.test(t))),
          )
        )
          found.push(`${file}:${line(text, m.index)}: part ${m[1]} is shown by no page`);
      }
    if (/^tools\/[^/]+\.m?js$/.test(file)) {
      const name = basename(file)
        .replace(CODE, '')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const imported = new RegExp(`(?:from|import)\\s*\\(?\\s*['"][^'"]*/${name}(?:\\.m?js)?['"]`);
      const listed = (f, t) => (LISTS.test(f) ? t.includes(file) : f !== file && CODE.test(f) && imported.test(t));
      if (!files.some(([f, t]) => !copied.includes(f) && listed(f, t))) found.push(`${file}: no list offers it`);
    }
  }
  return found;
}

export function check(root) {
  const json = (path) => (existsSync(join(root, path)) ? JSON.parse(readFileSync(join(root, path), 'utf8')) : {});
  const stamp = json('.harness.json');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((f) => TEXT.test(f) && existsSync(join(root, f)));
  const angular = (stamp.stacks ?? []).includes('angular');
  const dirs = angular ? (stamp.conventions?.sourceDirs ?? ['src']) : [];
  const copied = Array.isArray(stamp.copied) ? stamp.copied : Object.keys(stamp.copied ?? {});
  const files = tracked.map((f) => [f, readFileSync(join(root, f), 'utf8')]);
  const ignore = stamp.unused?.ignore ?? [];
  return [
    ...unused(files, {
      pkg: json('package.json'),
      skip: [...dirs.map((d) => `${d.replace(/\/$/, '')}/`), ...ignore],
      copied,
      allow: stamp.unused?.allow ?? [],
    }),
    ...neverReached(
      files.filter(([f]) => !ignore.some((prefix) => f.startsWith(prefix))),
      { copied },
    ),
  ];
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  const problems = check(dirname(dirname(realpathSync(fileURLToPath(import.meta.url)))));
  for (const p of problems) console.error(p);
  if (problems.length) {
    console.error(
      `${problems.length} thing(s) nothing uses: remove them, or name one in unused.allow (.harness.json) with its reason.`,
    );
    process.exitCode = 1;
  } else console.log('No unused export or file outside what check:conventions reads.');
}
