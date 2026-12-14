// The stack conventions (docs/agents/angular.md) a script can check, and exports nothing uses. A rule nobody checks drifts.
// Heuristic: the rules are text patterns and the unused-export count is a word count, not type analysis, so a match in a
// string, an alias or a same-named identifier can mislead it. ESLint owns what it can check; a false result here is
// fixed in this script (a release), never silenced in the code.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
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
const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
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
      if (uses <= 1) report(file, name.getStart(), `${name.text} is exported but never used`);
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

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(
    `${problems.length} convention problem(s) found by text patterns; see the stack conventions (docs/agents/angular.md). A false one is a defect of this check: report it to the harness.`,
  );
  process.exit(1);
}
console.log(`${app.length} files follow the checked stack conventions; no unused exports.`);
