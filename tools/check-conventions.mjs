// The stack conventions (docs/agents/angular.md) a script can check, and exports nothing uses. A rule nobody checks drifts.
// Heuristic: the rules are text patterns and the unused-export count is a word count, not type analysis, so a match in a
// string, an alias or a same-named identifier can mislead it; the avoid-any and hand-built role rules use the parser.
// ESLint owns what it can check; a false result here is fixed in this script (a release), never silenced in the code.
import {
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameworkImports, looseTypes, shapes } from './convention-imports.mjs';
import { builds as buildsOf, drawn, handBuilt, joinedParts, kindsIn } from './hand-built.mjs';
import { libraryStyles } from './library-styles.mjs';
import { literalColours } from './literal-colours.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// Framework-free folders and the @angular/core names each may import (conventions.pureDirs in .harness.json), e.g.
// [["src/app/core/", ["signal", "computed", "untracked"]]]: signals run without the framework. None: no such layer.
const stamp = join(root, '.harness.json');
const { conventions, defaultBranch = 'main' } = existsSync(stamp)
  ? JSON.parse(readFileSync(stamp, 'utf8'))
  : {};
const PURE_DIRS = conventions?.pureDirs ?? [];
// F-098: the app's source folders (conventions.sourceDirs), e.g. ["apps/client/src"]; without the setting, src/.
const configured = conventions?.sourceDirs !== undefined;
const SOURCE_DIRS = configured ? conventions.sourceDirs : ['src'];
const badSource = (dir) =>
  typeof dir !== 'string' ||
  !dir ||
  isAbsolute(dir) ||
  dir.includes('\\') ||
  dir.split('/').some((part) => part === '..' || part === '.') ||
  !existsSync(join(root, dir)) ||
  !statSync(join(root, dir)).isDirectory() ||
  relative(realpathSync(root), realpathSync(join(root, dir))).split(sep)[0] === '..';
if (
  configured &&
  (!Array.isArray(SOURCE_DIRS) || !SOURCE_DIRS.length || SOURCE_DIRS.some(badSource))
) {
  console.error(
    `conventions.sourceDirs in .harness.json must list existing folders inside the repository: ${JSON.stringify(SOURCE_DIRS)}`,
  );
  process.exit(1);
}
const sourceRoots = SOURCE_DIRS.map((dir) => join(root, dir) + sep);
// B-182: files that are the public API besides package.json's (conventions.publicEntries), e.g. ["src/index.ts"].
const PUBLIC_ENTRIES = conventions?.publicEntries ?? [];
if (
  !Array.isArray(PUBLIC_ENTRIES) ||
  PUBLIC_ENTRIES.some(
    (f) =>
      typeof f !== 'string' ||
      !f ||
      isAbsolute(f) ||
      f.includes('\\') ||
      f.split('/').includes('..'),
  )
) {
  console.error(
    `conventions.publicEntries in .harness.json must list files inside the repository: ${JSON.stringify(PUBLIC_ENTRIES)}`,
  );
  process.exit(1);
}
// Version-specific defaults must not reject explicit settings on older supported projects.
const packageFile = join(root, 'package.json');
const pkg = existsSync(packageFile) ? JSON.parse(readFileSync(packageFile, 'utf8')) : {};
const installedCore = join(root, 'node_modules/@angular/core/package.json');
const angularVersion = existsSync(installedCore)
  ? JSON.parse(readFileSync(installedCore, 'utf8')).version
  : (pkg.dependencies?.['@angular/core'] ?? pkg.devDependencies?.['@angular/core']);
// An uninstalled version range may cross a default-changing release. Do not guess from it.
const angularMajor =
  existsSync(installedCore) || /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(angularVersion ?? '')
    ? Number(String(angularVersion).split('.')[0])
    : null;
if (!angularMajor)
  console.warn(
    'Angular default checks skipped: install locked dependencies to determine the workspace version. Other convention checks still run.',
  );
const ts = createRequire(join(root, 'package.json'))('typescript');
// B-176: what git ignores (a local build's output under a source folder) is not the project's code: the walks skip it.
let ignoredPaths = []; // a folder once, with a trailing slash; outside a git checkout nothing is skipped
try {
  ignoredPaths = execFileSync(
    'git',
    ['-C', root, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  )
    .split('\0')
    .filter(Boolean);
} catch {
  /* not a git checkout */
}
const ignored = (path) => {
  const rel = relative(root, path).split(sep).join('/');
  return ignoredPaths.some((p) => (p.endsWith('/') ? `${rel}/`.startsWith(p) : rel === p));
};
const walk = (dir, out = [], kind = /\.(ts|html|mjs)$/) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (ignored(path)) continue;
    if (statSync(path).isDirectory()) walk(path, out, kind);
    else if (kind.test(name)) out.push(path);
  }
  return out;
};
const files = [
  ...new Set([
    ...SOURCE_DIRS.flatMap((dir) => walk(join(root, dir))),
    ...walk(join(root, 'tools')),
    ...walk(join(root, 'e2e')),
  ]),
];
const text = Object.fromEntries(files.map((f) => [f, readFileSync(f, 'utf8')]));
// B-052: folder tests read the path from the repository root, so a parent folder's name never hides or reclassifies.
const fromRoot = (f) => `/${relative(root, f).split(sep).join('/')}`;
// F-098-T04: with sourceDirs set, only files inside a named folder are app code, never by the /src/ in their path.
const app = files.filter(
  (f) =>
    (configured ? sourceRoots.some((dir) => f.startsWith(dir)) : f.includes('/src/')) &&
    !f.endsWith('.spec.ts') &&
    !fromRoot(f).includes('/testing/'),
);
if (configured)
  for (const dir of SOURCE_DIRS)
    if (!app.some((f) => f.startsWith(join(root, dir) + sep)))
      console.warn(
        `conventions.sourceDirs: ${dir} holds no app files (.ts, .html, .mjs); nothing is checked there.`,
      );
const problems = [];
const report = (file, index, message) => {
  const line = text[file].slice(0, index).split('\n').length;
  if (/^\s*(\/\/|\*|\/\*)/.test(text[file].split('\n')[line - 1])) return; // prose in a comment
  problems.push(`${relative(root, file)}:${line}: ${message}`);
};

problems.push(...looseTypes(root, Number.parseInt(ts.versionMajorMinor, 10)));

const RULES = [
  ...(angularMajor >= 20 ? [[/standalone:\s*true/g, 'standalone: true is the default']] : []),
  ...(angularMajor >= 22 ? [[/ChangeDetectionStrategy\.OnPush/g, 'OnPush is the default']] : []),
  [/@NgModule\(/g, 'use standalone components'],
  [
    /\b(?:templateUrl|styleUrls?):\s*\[?\s*['"`]\//g,
    "name the template and the styles from the component's own folder",
  ],
  [/@(HostBinding|HostListener)\(/g, 'use the host object of the decorator'],
  [/@(Input|Output)\(/g, 'use input() / output()'],
  [
    /\b(ngClass|ngStyle|CommonModule)\b/g,
    'use class / style bindings and import only what the template uses',
  ],
  [/\*ng(If|For|Switch)\b/g, 'use @if / @for / @switch'],
  // a static image needs NgOptimizedImage; a bound source is exempt, also one filled in with ${…} (B-220)
  [/<img\b[^>]*\ssrc="(?![^"]*\$\{)[^"]+"/g, 'static images use NgOptimizedImage (ngSrc)'],
  // `this.r?.f(this.sig())` skips sig() while r is missing: the effect never subscribes (AGENTS known pitfall)
  [
    /effect\(\(\) => this\.\w+\?\.\w+\([^)]*\b\w+\(\)/g,
    'read signals before an optional-chained call in effect()',
  ],
];
// A folder there at the root is meant from the root (src/ is not web/src/); else any folder of that name.
const inPure = (file, dir) =>
  existsSync(join(root, dir))
    ? fromRoot(file).startsWith(`/${dir}`)
    : fromRoot(file).includes(`/${dir}`);
const framework = (file) => {
  for (const [dir, allowed] of PURE_DIRS)
    if (inPure(file, dir))
      for (const index of frameworkImports(text[file], allowed))
        report(
          file,
          index,
          `${dir} stays plain TypeScript${allowed.length ? ` (only ${allowed.join(' / ')} from @angular/core)` : ' (no Angular imports)'}`,
        );
};
// a framework-free folder outside sourceDirs (a shared package) is held too, for this rule only
for (const [dir] of PURE_DIRS)
  for (const file of existsSync(join(root, dir)) ? walk(join(root, dir)) : [])
    if (!app.includes(file)) {
      text[file] ??= readFileSync(file, 'utf8');
      framework(file);
    }
for (const file of app) {
  for (const [pattern, message] of RULES)
    for (const m of text[file].matchAll(pattern)) report(file, m.index, message);
  for (const [index, message] of shapes(ts, file, text[file])) report(file, index, message);
  framework(file);
}

// F-173-T16: styles use tokens only (literal-colours.mjs).
const inSources = (kind) =>
  SOURCE_DIRS.flatMap((dir) => walk(join(root, dir), [], kind)).filter(
    (f) => !f.endsWith('.spec.ts') && !/\/(testing|node_modules)\//.test(fromRoot(f)),
  );
const coloured = inSources(/\.(s?css|ts|html)$/).map((f) => [
  fromRoot(f).slice(1),
  text[f] ?? readFileSync(f, 'utf8'),
]);
problems.push(...literalColours(coloured, conventions));
problems.push(...libraryStyles(root, coloured, SOURCE_DIRS));

// B-182: a package's API is used outside the repository. What its declared entries export (the files package.json's
// exports and types name in a package that is not private, a .js path read as its .ts source, and
// conventions.publicEntries) is public, with what they re-export: all of a module's exports through `export *`, the
// named ones through `export { … } from`. A source folder's index.ts and a private app's main are not API.
const sourceOf = (path) =>
  [path, path.replace(/\.m?js$/, '.ts'), `${path}.ts`, join(path, 'index.ts')].find(
    (f) => text[f] !== undefined,
  );
const reexports = (file) =>
  [...text[file].matchAll(/^\s*export\s+(?:\*|\{([^}]*)\})\s*from\s*['"](\.[^'"]*)['"]/gm)].map(
    (m) => ({
      target: sourceOf(join(dirname(file), m[2])),
      // the exported name and the name it has in the target; none: export *
      names: m[1]
        ?.split(',')
        .map((n) => n.trim().replace(/^type\s+/, ''))
        .filter(Boolean)
        .map((n) => n.split(/\s+as\s+/))
        .map(([local, exported = local]) => ({ local, exported })),
    }),
  );
const publicFiles = new Set();
const publicNames = new Set();
const seen = new Set();
// name: one exported name of the file; undefined: all of them
const publish = (file, name) => {
  const key = `${file}\0${name ?? '*'}`;
  if (!file || seen.has(key)) return;
  seen.add(key);
  if (name === undefined) publicFiles.add(file);
  else publicNames.add(`${file}\0${name}`);
  for (const { target, names } of reexports(file))
    if (!names) publish(target, name);
    else
      for (const n of names)
        if (name === undefined || n.exported === name) publish(target, n.local);
};
const declared = (value) =>
  typeof value === 'string'
    ? [value]
    : value && typeof value === 'object'
      ? Object.values(value).flatMap(declared)
      : [];
for (const entry of [
  ...(pkg.private === true ? [] : [pkg.exports, pkg.types, pkg.typings].flatMap(declared)),
  ...PUBLIC_ENTRIES,
])
  publish(sourceOf(join(root, entry)));

// An exported function, class or constant whose name appears nowhere but its own declaration is dead code.
for (const file of app.filter((f) => f.endsWith('.ts'))) {
  const source = ts.createSourceFile(file, text[file], ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (!ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const names = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.map((d) => d.name).filter(ts.isIdentifier)
      : statement.name &&
          ts.isIdentifier(statement.name) &&
          !ts.isInterfaceDeclaration(statement) &&
          !ts.isTypeAliasDeclaration(statement)
        ? [statement.name]
        : [];
    for (const name of names) {
      const word = new RegExp(`\\b${name.text}\\b`, 'g');
      const uses = files.reduce((n, f) => n + (text[f].match(word)?.length ?? 0), 0);
      if (uses <= 1 && !publicFiles.has(file) && !publicNames.has(`${file}\0${name.text}`))
        report(file, name.getStart(), `${name.text} is exported but never used`);
    }
  }
}

// F-130-T02: one version of each thing. An optional concept registry, docs/entities.json, gives an entity the `file` that
// owns it and the `names` that define it (its own and known copies); a listed name declared in any other source file is a
// second version. An entity without them, or no registry, checks nothing.
const registry = join(root, 'docs/entities.json');
if (existsSync(registry)) {
  let entities = null;
  let allow;
  try {
    const doc = JSON.parse(readFileSync(registry, 'utf8'));
    entities = doc.entities;
    allow = doc.allow;
  } catch {
    // named below
  }
  if (
    !Array.isArray(entities) ||
    entities.some((e) => !e || typeof e !== 'object' || Array.isArray(e))
  )
    problems.push('docs/entities.json must hold an entities list of objects');
  else {
    const IDENT = /^[A-Za-z_$][\w$]*$/;
    // B-161: a const, let or var defines a helper again only when it holds a function (or is typed as one); a local
    // array or value with the helper's name does not.
    const FUNCTION_VALUE =
      /^\s*(?::\s*(?:<[^>]*>\s*)?\(|(?::[^=;]*?)?=\s*(?:async\b|function\b|(?:<[^>]*>\s*)?\([^()]*\)\s*(?::[^=;]*?)?=>|[\w$]+\s*=>))/;
    // B-143: `import { type X }` and `export { type X } from` name X, they do not define it; their lists are blanked
    // (line breaks kept, so reported lines stay right).
    const specifiersBlanked = (code) =>
      code.replace(
        /\b(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{[^}]*\}\s*from\s*['"][^'"]*['"]/g,
        (m) => m.replace(/[^\n]/g, ' '),
      );
    for (const e of entities) {
      if (e.file === undefined && e.names === undefined) continue;
      const own = typeof e.file === 'string' ? join(root, e.file) : null;
      if (
        !own ||
        !app.includes(own) ||
        !Array.isArray(e.names) ||
        !e.names.length ||
        e.names.some((n) => typeof n !== 'string' || !IDENT.test(n))
      ) {
        problems.push(
          `docs/entities.json: entity ${e.id ?? '(no id)'} needs file (a source file) and names (a list of identifiers)`,
        );
        continue;
      }
      // Bounded on both sides with $ as a word character: isOwner$ is not isOwner, and state$ matches itself.
      const defines = new RegExp(
        `(?<![\\w$])(function|const|let|var|class|interface|type|enum)\\s+(${e.names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w$])`,
        'g',
      );
      for (const file of app.filter((f) => f !== own && /\.(ts|mjs)$/.test(f))) {
        const code = specifiersBlanked(text[file]);
        for (const m of code.matchAll(defines))
          if (
            !/^(?:const|let|var)$/.test(m[1]) ||
            FUNCTION_VALUE.test(code.slice(m.index + m[0].length))
          )
            report(
              file,
              m.index,
              `${m[2]} defines ${e.id} again: import it from ${e.file} (docs/entities.json)`,
            );
      }
    }

    // F-157-T01: completeness. A shared thing is an exported type, interface or class, or a module, that two or more
    // pages (app source files) import; a function or constant never is (owner 2026-12-19). Each must be listed (an entity's names, or its file) or allow-listed
    // (docs/entities.json `allow`: name or module, file, reason), so the registry cannot silently miss one.
    const sourceFile = (p) => typeof p === 'string' && app.includes(join(root, p));
    const allowList = allow ?? [];
    if (
      !Array.isArray(allowList) ||
      allowList.some(
        (a) =>
          !a ||
          typeof a !== 'object' ||
          (typeof a.name === 'string'
            ? !IDENT.test(a.name)
            : typeof a.module !== 'string' || !a.module.trim()) ||
          !sourceFile(a.file) ||
          typeof a.reason !== 'string' ||
          !a.reason.trim(),
      )
    )
      problems.push(
        'docs/entities.json allow: each entry needs a name or module, a file (a source file) and a reason',
      );
    else {
      const ownFiles = entities.map((e) => e.file).filter((f) => typeof f === 'string');
      const listedFiles = new Set(
        [...ownFiles, ...allowList.filter((a) => a.name === undefined).map((a) => a.file)].map(
          (f) => join(root, f),
        ),
      );
      const listedNames = new Set(
        entities
          .flatMap((e) => (Array.isArray(e.names) ? e.names : []))
          .filter((n) => typeof n === 'string'),
      );
      const allowedNames = new Set(
        allowList
          .filter((a) => a.name !== undefined)
          .map((a) => `${join(root, a.file)}\0${a.name}`),
      );
      const tsApp = app.filter((f) => f.endsWith('.ts'));
      const resolveImport = (from, spec) => {
        // an explicit .ts extension is the file as written; a .js one names its .ts source
        const written = join(dirname(from), spec);
        const base = written.replace(/\.[mc]?js$/, '');
        return [written, `${base}.ts`, join(base, 'index.ts')].find((f) => tsApp.includes(f));
      };
      // file\0name (name * : the module as a whole, by a default or namespace import) -> the pages importing it
      const importers = new Map();
      // comments blanked (line breaks kept): an apostrophe in one inside the braces is not a quote; a string is
      // matched first and kept, so a comment opener inside it opens none (B-215-T02)
      const blankComments = (code) =>
        code.replace(
          /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
          (m) => (m[0] === '/' ? m.replace(/[^\n]/g, ' ') : m),
        );
      // whether a module declares a shared thing: an exported type, interface or class, its default export included,
      // declared there or by name below (`export default Name;`)
      const KIND = '(?:declare\\s+)?(?:abstract\\s+)?(?:type|interface|class)';
      const declaresType = (code) => {
        if (new RegExp(`^\\s*export\\s+(?:default\\s+)?${KIND}[\\s{]`, 'm').test(code)) return true;
        const name = code.match(/^\s*export\s+default\s+(\w+)\s*;?\s*$/m)?.[1];
        return !!name && new RegExp(`^\\s*${KIND}\\s+${name}\\b`, 'm').test(code);
      };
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
        const declaration = code.match(
          new RegExp(
            `^\\s*export\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:type|interface|class)\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`,
            'm',
          ),
        );
        if (declaration)
          return { file, name, index: declaration.index + declaration[0].indexOf('export') };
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
              if (found) return found;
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
        for (const m of code.matchAll(
          /^\s*export\s+(?:type\s+)?\*\s*from\s*['"](\.[^'"]*)['"]/gm,
        )) {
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
      for (const { file, name, index, pages } of shared.values()) {
        if (pages.size < 2) continue;
        const key = `${file}\0${name}`;
        if (
          listedFiles.has(file) ||
          (name !== '*' && (listedNames.has(name) || allowedNames.has(key)))
        )
          continue;
        const list = [...pages]
          .map((p) => relative(root, p).split(sep).join('/'))
          .sort()
          .join(', ');
        report(
          file,
          index,
          `${name === '*' ? 'this module' : name} is imported by ${pages.size} pages (${list}) and is neither in docs/entities.json entities nor in its allow list: list it under an entity (file, names) or allow it with a reason`,
        );
      }
    }
  }
}

const ofFile = (f) => [fromRoot(f).slice(1), text[f] ?? readFileSync(f, 'utf8')];
// A style file beside its component reaches that component only; any other reaches every page.
const globalSheet = (file) =>
  !existsSync(file.replace(/\.(css|scss)$/, '.ts')) &&
  !existsSync(file.replace(/\.(css|scss)$/, '.html'));

// F-139-T02: reuse the shared UI library. Its role map ships in the library (owner 2026-12-14: "Bricks itself"; in a
// consumer it is read from the installed package, so CI needs no network); conventions.uiRoles names it, e.g.
// "node_modules/@voidbrain/bricks/ui-roles.json". Each role gives the library's part and what hand-builds it: a tag
// ("dialog") or an ARIA role ("[role=tablist]", also set as role: in a host object or [attr.role]). A component that
// hand-builds a role is reported, unless it is the part itself (its selector, or its component's for a template) or
// conventions.uiExceptions lists the file and role with a reason; an exception that no longer matches is reported.
// F-173-T01 (owner 2026-12-29): no setting switches this on. Without conventions.uiRoles the map is found in the
// dependency that ships one, and a project with components and no such library says why (conventions.noUiLibrary): a
// check that is off silently let hand-built headers through for weeks. Lexical path checks only: a linked node_modules
// may resolve outside the root.
const badPath = (path) =>
  typeof path !== 'string' ||
  !path ||
  isAbsolute(path) ||
  path.includes('\\') ||
  path.split('/').some((part) => part === '..' || part === '.');
const shipped = () => {
  let pkg = {};
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch {
    // a project without package.json has no dependencies
  }
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
    .map((name) => `node_modules/${name}/ui-roles.json`)
    .find((path) => existsSync(join(root, path)));
};
const ui = {
  roles: conventions?.uiRoles ?? shipped(),
  exceptions: conventions?.uiExceptions,
};
if (
  ui.roles === undefined &&
  !String(conventions?.noUiLibrary ?? '').trim() &&
  app.some((f) => f.endsWith('.ts') && /@Component\s*\(/.test(text[f]))
)
  problems.push(
    'no shared UI library: this project has components, and no installed dependency ships ui-roles.json. Install it (npm ci), or give the reason in conventions.noUiLibrary in .harness.json',
  );
if (ui.exceptions !== undefined && ui.roles === undefined)
  problems.push('conventions.uiExceptions needs conventions.uiRoles');
if (ui.roles !== undefined) {
  let roles = null;
  if (badPath(ui.roles) || !existsSync(join(root, ui.roles)))
    problems.push(
      `conventions.uiRoles: ${typeof ui.roles === 'string' ? ui.roles : JSON.stringify(ui.roles)} is missing or not a path inside the repository (install dependencies, or a library release that ships its role map)`,
    );
  else {
    try {
      roles = JSON.parse(readFileSync(join(root, ui.roles), 'utf8')).roles;
    } catch {
      // named below
    }
    const TAG = /^[a-z][a-z0-9-]*$/;
    if (
      !Array.isArray(roles) ||
      roles.some(
        (r) =>
          typeof r?.role !== 'string' ||
          !TAG.test(r.part ?? '') ||
          !Array.isArray(r.match) ||
          !r.match.length ||
          r.match.some(
            (m) => typeof m !== 'string' || !(TAG.test(m) || /^\[role=[a-z]+\]$/.test(m)),
          ),
      )
    ) {
      problems.push(
        `${ui.roles}: each role needs role, part and match (part a tag; match a tag such as "dialog" or an ARIA role such as "[role=tablist]")`,
      );
      roles = null;
    }
  }
  const exceptions = ui.exceptions ?? [];
  if (
    !Array.isArray(exceptions) ||
    exceptions.some(
      (e) =>
        badPath(e?.file) ||
        typeof e.role !== 'string' ||
        typeof e.reason !== 'string' ||
        !e.reason.trim(),
    )
  ) {
    problems.push(
      'conventions.uiExceptions: each entry needs file, role and a reason (file a path inside the repository)',
    );
    roles = null;
  }
  // HTML comments are blanked (line breaks kept), so commented-out markup is not reported.
  const uncommented = (code) => code.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  // B-205: in a .ts file the comments, which are all the parser leaves between two tokens, and the regular expressions
  // are blanked too. Every string stays: a template may be held in a constant or set as innerHTML.
  const markupOf = (file, patterns) => {
    const code = text[file];
    if (!file.endsWith('.ts') || patterns.every((p) => code.search(p) < 0))
      return uncommented(code);
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    let out = '';
    const visit = (node) => {
      const children = node.getChildren(source).filter((child) => !ts.isJSDoc(child)); // comments too
      for (const child of children) visit(child);
      if (children.length) return;
      const kept = ts.isRegularExpressionLiteral(node) ? node.end : node.getStart(source);
      out += code.slice(out.length, kept).replace(/[^\n]/g, ' ') + code.slice(kept, node.end);
    };
    visit(source);
    return uncommented(out);
  };
  /** The parts that are drawn more often than they are written since their markup was joined: against the default branch,
   * or as the list here says when that is not in this checkout. */
  const joinedNow = (counted, byRole, listed) => {
    const git = (...args) => {
      try {
        return execFileSync('git', ['-C', root, ...args], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          maxBuffer: 256 * 1024 * 1024,
        });
      } catch {
        return null;
      }
    };
    const inApp = (rel) =>
      /\.(ts|html)$/.test(rel) && !rel.endsWith('.spec.ts') && !`/${rel}`.includes('/testing/');
    const kinds = kindsIn(roles, all);
    const kindsOf = (rel, tag) =>
      kinds(tag).filter((kind) => !exceptions.some((e) => e.file === rel && e.role === kind));
    const now = drawn(
      app.map(ofFile).filter(([rel]) => inApp(rel)),
      kindsOf,
    );
    const from = git('merge-base', 'HEAD', `origin/${defaultBranch}`)?.trim();
    if (!from) return joinedParts({ was: listed, before: now, now, fell: {} });
    let list = null;
    try {
      list = JSON.parse(git('show', `${from}:./docs/ui-baseline.json`));
    } catch {
      // there was none: nothing was counted yet
    }
    if (!list?.files) return {};
    const fell = Object.fromEntries(
      Object.entries(byRole(list.files)).map(([r, n]) => [r, n - (counted[r] ?? 0)]),
    );
    const files =
      Object.values(fell).some((n) => n > 0) || list.joined
        ? (git('ls-tree', '-r', '-z', '--name-only', from, '--', ...SOURCE_DIRS) ?? '')
            .split('\0')
            .filter(inApp)
        : null;
    if (!files) return {};
    const changed = new Set(
      (git('diff', '--name-only', '--relative', '-z', from) ?? '').split('\0'),
    );
    const before = drawn(
      files.map((rel) => [
        rel,
        (changed.has(rel) ? git('show', `${from}:./${rel}`) : ofFile(join(root, rel))[1]) ?? '',
      ]),
      kindsOf,
    );
    return joinedParts({ was: list.joined, before, now, fell });
  };
  const used = new Set();
  // F-139-T04: counted, not reported, once docs/ui-baseline.json exists or --baseline writes it the first time
  const ledgerFile = join(root, 'docs/ui-baseline.json');
  const writing = process.argv.includes('--baseline');
  const ledger = existsSync(ledgerFile) || writing ? ledgerFile : null;
  const counts = {};
  for (const { role, part, match } of roles ?? []) {
    const builds = match.map(buildsOf);
    const selector = new RegExp(`selector:\\s*["'\`]${part}(?=["'\`,\\s])`);
    for (const file of app.filter((f) => /\.(ts|html)$/.test(f))) {
      const component = file.endsWith('.html') ? text[file.replace(/\.html$/, '.ts')] : text[file];
      if (selector.test(component ?? '')) continue;
      const code = markupOf(file, builds);
      const at = [
        ...new Set(
          builds.flatMap((pattern) =>
            [...code.matchAll(pattern)].map((m) => code.lastIndexOf('\n', m.index) + 1),
          ),
        ),
      ];
      const exception = exceptions.find((e) => e.role === role && join(root, e.file) === file);
      if (exception) {
        if (at.length) used.add(exception);
        continue;
      }
      if (!ledger)
        for (const index of at)
          report(file, index, `hand-built ${role}: use ${part} (conventions.uiRoles)`);
      else if (at.length) {
        const n = builds.reduce((sum, pattern) => sum + [...code.matchAll(pattern)].length, 0);
        ((counts[relative(root, file).split(sep).join('/')] ??= {})[role] ??= { n: 0, part }).n +=
          n;
      }
    }
  }
  // F-173-T01: in a project that uses the library, everything it builds by hand counts, whatever the part. The library
  // itself (its role map is its own file, not an installed one) builds parts: only the roles above count there.
  const all = String(ui.roles).startsWith('node_modules/');
  if (roles && all)
    for (const [rel, own] of handBuilt(
      [...new Set([...app.filter((f) => /\.(ts|html)$/.test(f)), ...inSources(/\.s?css$/)])].map(
        ofFile,
      ),
      new Set(roles.flatMap((r) => r.match)),
      (rel) => globalSheet(join(root, rel)),
    ))
      for (const [kind, n] of Object.entries(own)) {
        const exception = exceptions.find((e) => e.role === kind && e.file === rel);
        if (exception) used.add(exception);
        else if (ledger)
          (counts[rel] ??= {})[kind] = { n, part: 'the shared UI library, or add it there first' };
        else
          problems.push(
            `${rel}: ${n} hand-built ${kind}: use the shared UI library, or add it there first (what stood before this check: --baseline once)`,
          );
      }
  if (roles)
    for (const e of exceptions)
      if (!used.has(e))
        problems.push(
          `conventions.uiExceptions: ${e.file} builds no ${e.role} the role map lists: remove the exception`,
        );
  // F-139-T04: with docs/ui-baseline.json the hand-built roles, and --bx- token assignments outside
  // conventions.uiTokenMap (the token sources), are counted per file and held to the baseline, which only goes down: a
  // count above it fails, and a lower total fails until --baseline rewrites the file in the same PR. --baseline refuses
  // a role whose total rose, so hand-built code may move between files but never grow; without a file it writes the
  // first one. B-198-T01: uiTokenMap is a file or a list; an entry ending in / covers every file under that folder.
  if (ledger && roles) {
    const raw = conventions?.uiTokenMap;
    const entries = raw === undefined ? [] : [raw].flat();
    const tokenSource = (entry) => {
      if (badPath(entry) || !existsSync(join(root, entry))) return false;
      return entry.endsWith('/')
        ? statSync(join(root, entry)).isDirectory()
        : statSync(join(root, entry)).isFile();
    };
    if ((raw !== undefined && !entries.length) || !entries.every(tokenSource))
      problems.push('conventions.uiTokenMap must name a file or folder inside the repository');
    const tokenMap = entries.filter((entry) => typeof entry === 'string');
    for (const file of inSources(/\.(s?css|ts|html)$/)) {
      const rel = relative(root, file).split(sep).join('/');
      if (tokenMap.some((entry) => (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry)))
        continue;
      const n = (readFileSync(file, 'utf8').match(/--bx-[\w-]+\s*:/g) ?? []).length;
      if (n) (counts[rel] ??= {}).tokens = { n, part: 'the token map (conventions.uiTokenMap)' };
    }
    // Files and roles sorted, zero counts left out, so two baselines compare by value.
    const tidy = (files) =>
      Object.fromEntries(
        Object.keys(files)
          .sort()
          .map((f) => [
            f,
            Object.fromEntries(
              Object.keys(files[f])
                .sort()
                .filter((r) => files[f][r] > 0)
                .map((r) => [r, files[f][r]]),
            ),
          ])
          .filter(([, roleCounts]) => Object.keys(roleCounts).length),
      );
    const flat = tidy(
      Object.fromEntries(
        Object.entries(counts).map(([f, rs]) => [
          f,
          Object.fromEntries(Object.entries(rs).map(([r, c]) => [r, c.n])),
        ]),
      ),
    );
    const sum = (files) =>
      Object.values(files).reduce((a, f) => a + Object.values(f).reduce((b, n) => b + n, 0), 0);
    const add = (counts) => Object.values(counts ?? {}).reduce((a, n) => a + n, 0);
    const byRole = (files) => {
      const out = {};
      for (const f of Object.values(files))
        for (const [r, n] of Object.entries(f)) out[r] = (out[r] ?? 0) + n;
      return out;
    };
    let base = existsSync(ledgerFile) ? null : { version: 1, total: 0, files: null };
    if (!base)
      try {
        base = JSON.parse(readFileSync(ledgerFile, 'utf8'));
      } catch {
        // named below
      }
    const valid =
      base?.files === null ||
      (base &&
        typeof base.files === 'object' &&
        !Array.isArray(base.files) &&
        Object.values(base.files).every(
          (f) =>
            f &&
            typeof f === 'object' &&
            Object.values(f).every((n) => Number.isInteger(n) && n >= 0),
        ) &&
        Object.values(base.joined ?? {}).every((n) => Number.isInteger(n) && n > 0) &&
        base.total === sum(base.files) + add(base.joined));
    // Version 2 names the role map's kinds it counted; the check's own (tokens, looks) are always counted. A kind the
    // list never counted enters once, with what stands today (F-173).
    const counted = (list, was, r) =>
      list.kinds ? list.kinds.includes(r) || !roles.some(({ role }) => role === r) : r in was;
    // The default branch's list holds too: a list emptied or replaced in a change would take today's parts in anew.
    let main = null;
    try {
      main = JSON.parse(
        execFileSync('git', ['-C', root, 'show', 'origin/main:./docs/ui-baseline.json'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          maxBuffer: 256 * 1024 * 1024,
        }),
      );
    } catch {
      // new there, or the default branch is not in this checkout
    }
    if (valid && main?.files) {
      const was = byRole(main.files);
      for (const [r, n] of Object.entries(byRole(flat)))
        if (counted(main, was, r) && n > (was[r] ?? 0))
          problems.push(`hand-built ${r}: ${n}, and main has ${was[r] ?? 0}: use the shared part`);
    }
    // F-174-T05: markup that is written once now and drawn as often as before stays in the count
    const joined = valid ? joinedNow(byRole(flat), byRole, base.joined) : {};
    const total = sum(flat) + add(joined);
    const more = Object.entries(joined).filter(([r, n]) => n > (base.joined?.[r] ?? 0));
    const still = more.map(([r, n]) => `${n} ${r}`).join(', ');
    const stays = `hand-built UI: markup was joined, and what it draws is still drawn (${still}), so the count stays ${total}: it falls when a shared part takes their place or they leave the page`;
    if (!valid)
      problems.push(
        'docs/ui-baseline.json must hold { version: 2, kinds, total, files: { <file>: { <role>: count } } }, total the sum of the counts (with "joined": { <role>: count }, when there is one)',
      );
    else if (writing) {
      const was = base.files ? byRole(base.files) : null;
      const rose = was
        ? Object.entries(byRole(flat)).filter(
            ([r, n]) => counted(base, was, r) && n > (was[r] ?? 0),
          )
        : [];
      if (rose.length)
        problems.push(
          ...rose.map(
            ([r, n]) => `--baseline only lowers: hand-built ${r} rose from ${was[r] ?? 0} to ${n}`,
          ),
        );
      else {
        mkdirSync(join(root, 'docs'), { recursive: true });
        writeFileSync(
          ledgerFile,
          `${JSON.stringify({ version: 2, kinds: roles.map((r) => r.role).sort(), total, ...(add(joined) && { joined }), files: flat }, null, 2)}\n`,
        );
        if (more.length) console.log(stays);
      }
    } else {
      const known = tidy(base.files);
      let rose = false;
      for (const [f, roleCounts] of Object.entries(flat))
        for (const [r, n] of Object.entries(roleCounts))
          if (n > (known[f]?.[r] ?? 0)) {
            rose = true;
            problems.push(
              `${f}: ${n} hand-built ${r}, baseline ${known[f]?.[r] ?? 0}: use ${counts[f][r].part} (docs/ui-baseline.json); moved from another file? run --baseline`,
            );
          }
      const write =
        'run node tools/check-conventions.mjs --baseline and commit docs/ui-baseline.json in this PR';
      if (more.length) problems.push(`${stays}. To write down where they stand, ${write}`);
      const lists = (files, parts = {}) =>
        JSON.stringify([files, Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1))]);
      if (
        !rose &&
        !(more.length && total >= base.total) &&
        lists(flat, joined) !== lists(known, base.joined)
      )
        problems.push(`hand-built UI went down to ${total} (baseline ${base.total}): ${write}`);
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(
    `${problems.length} convention problem(s) found by text patterns; see the stack conventions (docs/agents/angular.md). A false one is a defect of this check: report it to the harness.`,
  );
  process.exit(1);
}
console.log(`${app.length} files follow the checked stack conventions; no unused exports.`);
