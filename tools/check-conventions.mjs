// The stack conventions (docs/agents/angular.md) a script can check, and exports nothing uses. A rule nobody checks drifts.
// Heuristic: the rules are text patterns and the unused-export count is a word count, not type analysis, so a match in a
// string, an alias or a same-named identifier can mislead it. ESLint owns what it can check; a false result here is
// fixed in this script (a release), never silenced in the code.
import {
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

const root = fileURLToPath(new URL('..', import.meta.url));
// Framework-free folders (relative to the repo root) and the @angular/core names each may import, from .harness.json
// (conventions.pureDirs), e.g. [["src/app/core/", ["signal", "computed", "untracked"]]]. Signal primitives run without
// the framework, so a folder may allow them and stay unit-testable. None: no framework-free layer.
const stamp = join(root, '.harness.json');
const conventions = existsSync(stamp)
  ? JSON.parse(readFileSync(stamp, 'utf8')).conventions
  : undefined;
const PURE_DIRS = conventions?.pureDirs ?? [];
// F-098: the app's source folders (relative to the repo root) from .harness.json (conventions.sourceDirs), e.g.
// ["apps/client/src"] for an app outside src/. Without the setting, src/ as before.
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
// B-182: files the project declares as its public API besides package.json's (conventions.publicEntries), relative to
// the repository root, e.g. ["src/index.ts"].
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
// Ignored folders are listed once, with a trailing slash. Outside a git checkout nothing is skipped.
let ignoredPaths = [];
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
const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (ignored(path)) continue;
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|html|mjs)$/.test(name)) out.push(path);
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
// F-098-T04: with sourceDirs set, only files inside a named folder are app code; the /src/ path heuristic (which a
// parent folder named src or a stray src/ under tools/ or e2e/ also matches) applies only without the setting.
const app = files.filter(
  (f) =>
    (configured ? sourceRoots.some((dir) => f.startsWith(dir)) : f.includes('/src/')) &&
    !f.endsWith('.spec.ts') &&
    !fromRoot(f).includes('/testing/'),
);
// A configured folder with no app files checks nothing: say so (a misspelt or moved folder), without failing.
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

const RULES = [
  ...(angularMajor >= 20 ? [[/standalone:\s*true/g, 'standalone: true is the default']] : []),
  ...(angularMajor >= 22 ? [[/ChangeDetectionStrategy\.OnPush/g, 'OnPush is the default']] : []),
  [/@(HostBinding|HostListener)\(/g, 'use the host object of the decorator'],
  [/@(Input|Output)\(/g, 'use input() / output()'],
  [
    /\b(ngClass|ngStyle|CommonModule)\b/g,
    'use class / style bindings and import only what the template uses',
  ],
  [/\*ng(If|For|Switch)\b/g, 'use @if / @for / @switch'],
  [/:\s*any\b|\bas any\b|<any>/g, 'avoid any; use unknown'],
  // a static image needs NgOptimizedImage; bound sources (thumbnails, data URLs) are exempt
  [/<img\b[^>]*\ssrc="[^"]+"/g, 'static images use NgOptimizedImage (ngSrc)'],
  // `this.r?.f(this.sig())` skips sig() while r is missing: the effect never subscribes (AGENTS known pitfall)
  [
    /effect\(\(\) => this\.\w+\?\.\w+\([^)]*\b\w+\(\)/g,
    'read signals before an optional-chained call in effect()',
  ],
];
for (const file of app) {
  for (const [pattern, message] of RULES)
    for (const m of text[file].matchAll(pattern)) report(file, m.index, message);
  for (const [dir, allowed] of PURE_DIRS)
    if (fromRoot(file).includes(`/${dir}`))
      for (const m of text[file].matchAll(/import\s+([^;]*?)\s+from '@angular\/([^']+)'/g))
        if (
          m[2] !== 'core' ||
          !/^\{[^}]*\}$/.test(m[1]) ||
          m[1]
            .slice(1, -1)
            .split(',')
            .some((n) => !allowed.includes(n.trim()))
        )
          report(
            file,
            m.index,
            `${dir} stays plain TypeScript${allowed.length ? ` (only ${allowed.join(' / ')} from @angular/core)` : ' (no Angular imports)'}`,
          );
  // injectable classes use inject(); plain classes (tool controllers, renderers) may take constructor parameters
  if (/@(Component|Directive|Injectable|Service|Pipe)\(/.test(text[file]))
    for (const m of text[file].matchAll(/constructor\((private|public|protected|readonly)\s/g))
      report(file, m.index, 'use inject() instead of constructor injection');
}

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
  try {
    entities = JSON.parse(readFileSync(registry, 'utf8')).entities;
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
  }
}

// F-139-T02: reuse the shared UI library. Its role map ships in the library (owner 2026-12-14: "Bricks itself"; in a
// consumer it is read from the installed package, so CI needs no network); conventions.uiRoles names it, e.g.
// "node_modules/@voidbrain/bricks/ui-roles.json". Each role gives the library's part and what hand-builds it: a tag
// ("dialog") or an ARIA role ("[role=tablist]", also set as role: in a host object or [attr.role]). A component that
// hand-builds a role is reported, unless it is the part itself (its selector, or its component's for a template) or
// conventions.uiExceptions lists the file and role with a reason; an exception that no longer matches is reported.
// Not configured: nothing is checked. Lexical path checks only: a linked node_modules may resolve outside the root.
const badPath = (path) =>
  typeof path !== 'string' ||
  !path ||
  isAbsolute(path) ||
  path.includes('\\') ||
  path.split('/').some((part) => part === '..' || part === '.');
const ui = { roles: conventions?.uiRoles, exceptions: conventions?.uiExceptions };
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
  const used = new Set();
  // F-139-T04: counted, not reported, once docs/ui-baseline.json exists or --baseline writes it the first time
  const ledgerFile = join(root, 'docs/ui-baseline.json');
  const writing = process.argv.includes('--baseline');
  const ledger = existsSync(ledgerFile) || writing ? ledgerFile : null;
  const counts = {};
  for (const { role, part, match } of roles ?? []) {
    const builds = match.map((m) =>
      m.startsWith('[role=')
        ? new RegExp(
            `(?<![\\w-])(?:attr\\.)?role\\]?\\s*[:=]\\s*["'\`]{0,2}${m.slice(6, -1)}(?![\\w-])`,
            'gi',
          )
        : new RegExp(`<${m}(?=[\\s>/])`, 'gi'),
    );
    const selector = new RegExp(`selector:\\s*["'\`]${part}(?=["'\`,\\s])`);
    for (const file of app.filter((f) => /\.(ts|html)$/.test(f))) {
      const component = file.endsWith('.html') ? text[file.replace(/\.html$/, '.ts')] : text[file];
      if (selector.test(component ?? '')) continue;
      const code = uncommented(text[file]);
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
  if (roles)
    for (const e of exceptions)
      if (!used.has(e))
        problems.push(
          `conventions.uiExceptions: ${e.file} builds no ${e.role} the role map lists: remove the exception`,
        );
  // F-139-T04: with docs/ui-baseline.json the hand-built roles, and --bx- token assignments outside
  // conventions.uiTokenMap (the one token map), are counted per file and held to the baseline, which only goes down: a
  // count above it fails, and a lower total fails until --baseline rewrites the file in the same PR. --baseline refuses
  // a role whose total rose, so hand-built code may move between files but never grow; without a file it writes the
  // first one.
  if (ledger && roles) {
    const tokenMap = conventions.uiTokenMap;
    if (tokenMap !== undefined && (badPath(tokenMap) || !existsSync(join(root, tokenMap))))
      problems.push('conventions.uiTokenMap must name a file inside the repository');
    const styled = SOURCE_DIRS.flatMap((dir) =>
      existsSync(join(root, dir))
        ? readdirSync(join(root, dir), { recursive: true })
            .map((f) => join(root, dir, String(f)))
            .filter(
              (f) =>
                /\.(css|scss|ts|html)$/.test(f) &&
                !f.endsWith('.spec.ts') &&
                !/\/(testing|node_modules)\//.test(fromRoot(f)) &&
                !ignored(f) &&
                statSync(f).isFile(),
            )
        : [],
    );
    for (const file of styled) {
      const rel = relative(root, file).split(sep).join('/');
      if (rel === tokenMap) continue;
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
        base.total === sum(base.files));
    if (!valid)
      problems.push(
        'docs/ui-baseline.json must hold { version: 1, total, files: { <file>: { <role>: count } } }, total the sum of the counts',
      );
    else if (writing) {
      const was = base.files ? byRole(base.files) : null;
      const rose = was ? Object.entries(byRole(flat)).filter(([r, n]) => n > (was[r] ?? 0)) : [];
      if (rose.length)
        problems.push(
          ...rose.map(
            ([r, n]) => `--baseline only lowers: hand-built ${r} rose from ${was[r] ?? 0} to ${n}`,
          ),
        );
      else
        writeFileSync(
          ledgerFile,
          `${JSON.stringify({ version: 1, total: sum(flat), files: flat }, null, 2)}\n`,
        );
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
      if (!rose && JSON.stringify(flat) !== JSON.stringify(known))
        problems.push(
          `hand-built UI went down to ${sum(flat)} (baseline ${base.total}): run node tools/check-conventions.mjs --baseline and commit docs/ui-baseline.json in this PR`,
        );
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
