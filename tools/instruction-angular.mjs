// F-173-T26: what docs/agents/angular.md asks and a script can see beside check-conventions.mjs. Copied from the project
// harness `angular/tools/`; tools/check-instructions.mjs runs these rules where this file is, and counts what stands today
// in docs/instruction-counts.json. The effect rule reads the parsed code; the others are text patterns.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { routePaths, settingsProblems, unlisted } from './page-settings.mjs';

const source = (here) => {
  const dirs = here.stamp.conventions?.sourceDirs ?? ['src'];
  return here.files.filter(
    (f) =>
      dirs.some((d) => f.startsWith(`${d.replace(/\/$/, '')}/`)) &&
      /\.(?:ts|html)$/.test(f) &&
      !/\.(?:spec|test|e2e)\.ts$|\.d\.ts$/.test(f),
  );
};
const scripts = (here) => source(here).filter((f) => f.endsWith('.ts'));
const bare = (text) => text.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\w])\/\/.*$/gm, '');
const major = (here) => {
  const pkg = here.parse(here.read('package.json')) ?? {};
  const said = { ...pkg.devDependencies, ...pkg.dependencies }['@angular/core'];
  const inside = here.files
    .filter((f) => /^[^/]+(?:\/[^/]+)?\/package\.json$/.test(f))
    .map((f) => here.parse(here.read(f)) ?? {})
    .map((p) => ({ ...p.devDependencies, ...p.dependencies })['@angular/core'])
    .find(Boolean);
  return Number(/\d+/.exec(said ?? inside ?? '')?.[0] ?? 0);
};
// before an install there is no parser; CI has one, and there it counts
const NO_PARSER = ['package.json', 'no TypeScript to read the code: npm ci comes first'];
const parser = (here) => {
  try {
    return createRequire(join(here.root, 'package.json'))('typescript');
  } catch {
    return null;
  }
};

const SIGNAL =
  /^(?:signal|computed|linkedSignal|input|model|viewChild|viewChildren|contentChild|contentChildren|toSignal)$/;
/** Each signal an effect reads only behind a guard that no signal decides: it is not tracked while the guard is false. */
export function untrackedReads(ts, name, text) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const signals = new Set(),
    out = [];
  const callee = (n) => {
    let e = n.expression;
    while (ts.isPropertyAccessExpression(e) && e.expression.kind !== ts.SyntaxKind.ThisKeyword)
      e = e.expression;
    return ts.isIdentifier(e) ? e.text : '';
  };
  const fixed = new Set(); // what never changes while a component lives: its readonly members, and constants of the file
  const collect = (n) => {
    if (
      ts.isPropertyDeclaration(n) &&
      n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    )
      fixed.add(n.name.getText(file));
    if (
      ts.isVariableStatement(n) &&
      n.parent === file &&
      n.declarationList.flags & ts.NodeFlags.Const
    )
      for (const d of n.declarationList.declarations) fixed.add(d.name.getText(file));
    if (
      (ts.isPropertyDeclaration(n) || ts.isVariableDeclaration(n)) &&
      n.initializer &&
      ts.isCallExpression(n.initializer)
    )
      if (SIGNAL.test(callee(n.initializer))) signals.add(n.name.getText(file));
    ts.forEachChild(n, collect);
  };
  collect(file);
  /** The signal this call reads, or ''. */
  const reads = (n) => {
    if (!ts.isCallExpression(n) || n.arguments.length) return '';
    const e = n.expression;
    const id = ts.isIdentifier(e)
      ? e.text
      : ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword
        ? e.name.text
        : '';
    return signals.has(id) ? id : '';
  };
  const changes = (n) => {
    if (ts.isTypeOfExpression(n)) return false;
    if (ts.isPropertyAccessExpression(n))
      return n.expression.kind === ts.SyntaxKind.ThisKeyword
        ? !fixed.has(n.name.text)
        : changes(n.expression);
    if (ts.isIdentifier(n)) return !fixed.has(n.text) && n.text !== 'undefined';
    let any = false;
    ts.forEachChild(n, (c) => {
      any ||= changes(c);
    });
    return any;
  };
  const effect = (body) => {
    const tracked = new Set(),
      live = new Set(); // locals that hold what a signal said
    /** A signal decides this condition, or nothing that changes does: what stands behind it is read all the same. */
    const decides = (n) => {
      let yes = !changes(n);
      const look = (x) => {
        // a call of something unknown may read a signal, so it decides too
        if (ts.isCallExpression(x) || (ts.isIdentifier(x) && live.has(x.text))) yes = true;
        else ts.forEachChild(x, look);
      };
      look(n);
      return yes;
    };
    const walk = (n, guarded) => {
      if (!n || (ts.isFunctionLike(n) && n !== body)) return;
      const signal = reads(n);
      if (signal) {
        if (!guarded) tracked.add(signal);
        else if (!tracked.has(signal))
          out.push({ signal, line: file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1 });
        return;
      }
      if (ts.isCallExpression(n) && callee(n) === 'untracked') return;
      if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) {
        const [test, yes, no] = ts.isIfStatement(n)
          ? [n.expression, n.thenStatement, n.elseStatement]
          : [n.condition, n.whenTrue, n.whenFalse];
        walk(test, guarded);
        const behind = guarded || !decides(test);
        walk(yes, behind);
        walk(no, behind);
        return;
      }
      if (ts.isBinaryExpression(n) && ['&&', '||', '??'].includes(n.operatorToken.getText(file))) {
        walk(n.left, guarded);
        walk(n.right, guarded || !decides(n.left));
        return;
      }
      if (ts.isCallExpression(n) && ts.isOptionalChain(n)) {
        walk(n.expression, guarded);
        for (const a of n.arguments) walk(a, guarded || !decides(n.expression));
        return;
      }
      if (ts.isVariableDeclaration(n) && n.initializer && decides(n.initializer))
        for (const id of n.name.getText(file).match(/[\w$]+/g) ?? []) live.add(id);
      if (ts.isBlock(n)) {
        // after `if (!r) return;` the rest stands behind that guard
        let behind = guarded;
        for (const s of n.statements) {
          walk(s, behind);
          const ends =
            ts.isIfStatement(s) &&
            !s.elseStatement &&
            /^\{?\s*return\b/.test(s.thenStatement.getText(file));
          if (ends && !decides(s.expression)) behind = true;
        }
        return;
      }
      ts.forEachChild(n, (c) => walk(c, guarded));
    };
    walk(body, false);
  };
  const find = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'effect') {
      const fn = n.arguments[0];
      if (fn && ts.isFunctionLike(fn)) {
        const body = fn.body;
        if (body) effect(body);
      }
    }
    ts.forEachChild(n, find);
  };
  find(file);
  return out;
}

const LENGTH =
  '(?:(?:min|max)-)?(?:width|height)|top|left|right|bottom|(?:margin|padding|inset|gap|row-gap|column-gap|border-radius|font-size|flex-basis)(?:-[a-z]+)*';
/** What a style binding gives without a unit: a number, a sum, or a member that is a number. */
export function bareLengths(text, component = text) {
  const re = new RegExp(
    `\\[style\\.(${LENGTH})\\]['"]?\\s*(?:=|:)\\s*(["'\`])([\\s\\S]*?)\\2`,
    'g',
  );
  const number = (expression) => {
    const e = expression.trim();
    if (/^-?(?:[1-9]\d*|0?\.\d+|\d+\.\d+)$/.test(e)) return true;
    if (/['"`]/.test(e)) return false;
    const id = /^(?:this\.)?(\w+)(?:\(\))?$/.exec(e)?.[1];
    if (id)
      return new RegExp(
        `\\b${id}\\s*(?::\\s*number\\b|=\\s*(?:signal|input|model|linkedSignal)(?:\\.required)?(?:<number>|\\(\\s*-?\\d)|=\\s*computed<number>|=\\s*-?\\d)`,
      ).test(component);
    return /^[\w.()\s*/+-]+$/.test(e) && /[*/]|\s-\s/.test(e);
  };
  return [...text.matchAll(re)].filter(([, , , e]) => number(e)).map(([, name]) => name);
}

/** Where the app's routes stand: pageCheck.routesIn, else app.routes.ts. `app`: a file that starts an app, or gives it
 * its routes, wherever it is; `why`: nobody can say what its routes are, and no count of them is 0. */
function routesOf(here) {
  const named = [here.stamp.pageCheck?.routesIn ?? []].flat().filter((f) => typeof f === 'string');
  const gone = named.filter((f) => !here.files.includes(f));
  const files = named.length
    ? named.filter((f) => here.files.includes(f))
    : scripts(here).filter((f) => /(?:^|\/)app\.routes\.ts$/.test(f));
  if (files.length || here.template) return { files, gone, why: '' };
  const code = here.files.filter(
    (f) =>
      /\.ts$/.test(f) &&
      !/\.(?:spec|test|e2e)\.ts$|\.d\.ts$|(?:^|\/)(?:e2e|node_modules)\//.test(f),
  );
  const app = code.find((f) =>
    /\b(?:bootstrapApplication|bootstrapModule|provideRouter|RouterModule\.forRoot)\(/.test(
      bare(here.read(f)),
    ),
  );
  if (!app) return { files, gone, why: '' };
  const onePage = !code.some((f) => /['"]@angular\/router['"]/.test(here.read(f)));
  const why = onePage
    ? ''
    : 'no routes file is found, so no page was looked at: name it in pageCheck.routesIn (.harness.json), together with the page check';
  return { files, gone, app, onePage, why };
}
const runsPageCheck = (here) =>
  here.files.some(
    (f) => /\.[cm]?[jt]s$/.test(f) && !/^tools\//.test(f) && /\bpage-check\.mjs/.test(here.read(f)),
  );
/** The browser tests that look with axe. */
const axeTests = (here) => {
  const app = source(here);
  return here.files.filter(
    (f) =>
      /\.[cm]?[jt]s$/.test(f) &&
      !app.includes(f) &&
      !/^tools\//.test(f) &&
      /\baxe\b/i.test(here.read(f)),
  );
};
const NO_PAGES = 'no "pageCheck" in .harness.json: no check looks at the pages';
const NO_RUN = 'no browser test runs tools/page-check.mjs';
const NO_AXE = 'no browser test tagged @axe looks at the main routes';

// `idle`: why a rule looks at nothing in this project yet, or ''. check:rules lets only such a check be called open.
export const ANGULAR = [
  {
    name: 'template-forms',
    asks: ['64a0931e'],
    counted: true,
    find: (here) =>
      source(here).flatMap((f) =>
        (
          bare(here.read(f)).match(/\bFormsModule\b(?=[\s\S]*@angular\/forms)|\[\(ngModel\)\]/g) ??
          []
        )
          .slice(0, 1)
          .map(() => [
            f,
            'a template-driven form: Signal Forms (@angular/forms/signals), else reactive forms',
          ]),
      ),
  },
  {
    name: 'root-service',
    asks: ['5ee8bd58'],
    counted: true,
    find: (here) =>
      major(here) < 22
        ? []
        : scripts(here).flatMap((f) =>
            (
              bare(here.read(f)).match(
                /@Injectable\(\s*\{\s*providedIn:\s*['"]root['"]\s*,?\s*\}\s*\)/g,
              ) ?? []
            ).map(() => [f, "@Injectable({ providedIn: 'root' }): a new service takes @Service()"]),
          ),
  },
  {
    name: 'two-way-model',
    asks: ['748511bb'],
    counted: true,
    find: (here) =>
      scripts(here).flatMap((f) =>
        bare(here.read(f))
          .split(/^(?=(?:export )?(?:default )?(?:abstract )?class )/m)
          .flatMap((c) =>
            [...c.matchAll(/\b(\w+)\s*=\s*input\b/g)]
              .filter(([, name]) => new RegExp(`\\b${name}Change\\s*=\\s*output\\b`).test(c))
              .map(([, name]) => [f, `${name} and ${name}Change are one model()`]),
          ),
      ),
  },
  {
    name: 'length-unit',
    asks: ['3c8e41b5'],
    counted: true,
    find: (here) =>
      source(here).flatMap((f) => {
        const component = f.endsWith('.html')
          ? here.read(f.replace(/\.html$/, '.ts'))
          : here.read(f);
        return bareLengths(here.read(f), component).map((name) => [
          f,
          `[style.${name}] gets a number without a unit, which is ignored: [style.${name}.px]`,
        ]);
      }),
  },
  {
    name: 'effect-reads-first',
    asks: ['94ce9e46'],
    counted: true,
    find: (here) => {
      const files = scripts(here).filter((f) => /\beffect\(/.test(here.read(f)));
      if (!files.length) return [];
      const ts = parser(here);
      if (!ts) return process.env.GITHUB_ACTIONS ? [NO_PARSER] : null;
      return files.flatMap((f) =>
        untrackedReads(ts, f, here.read(f)).map(({ signal, line }) => [
          f,
          `line ${line}: ${signal}() is read behind a guard and may never be tracked: read it first`,
        ]),
      );
    },
  },
  {
    name: 'axe-per-route',
    asks: ['2161e7b4'],
    counted: true,
    idle: (here) =>
      routesOf(here).why || (/@axe\b/.test(axeTests(here).map(here.read).join('\n')) ? '' : NO_AXE),
    find: (here) => {
      const { files: routed } = routesOf(here); // none found: routes-read says so
      if (!routed.length) return [];
      const tests = axeTests(here);
      const said = tests.map(here.read).join('\n');
      if (!/@axe\b/.test(said)) return [[routed[0], NO_AXE]];
      const out = [];
      if (here.files.includes('tools/axe-routes.mjs') && !/axe-routes\.mjs/.test(said))
        out.push([tests[0], 'the axe pass does not use tools/axe-routes.mjs']);
      for (const f of routed)
        for (const [, path] of bare(here.read(f)).matchAll(
          /^ {2}\{\s*path:\s*['"]([\w/-]+)['"](?![^{}]*redirectTo)/gm,
        ))
          if (!new RegExp(`['"\`/#]${path}(?:['"\`/?#]|$)`, 'm').test(said))
            out.push([f, `the axe pass leaves out /${path}`]);
      return out;
    },
  },
  {
    // F-173-T93: a rule of its own, so that --write takes in what stands and the counts of the two others stay
    name: 'routes-read',
    asks: [],
    counted: true,
    find: (here) => {
      const { files, gone, app, onePage, why } = routesOf(here);
      const out = gone.map((f) => [
        '.harness.json',
        `pageCheck.routesIn: ${f} is not in this project`,
      ]);
      if (why && !gone.length) out.push([app, why]);
      const opens = [here.stamp.pageCheck?.routes ?? []].flat().includes('/');
      if (onePage && !(opens && runsPageCheck(here)))
        out.push([
          app,
          'an app of one page, and the page check does not open it (pageCheck.routes: "/")',
        ]);
      if (!files.length) return out;
      const ts = parser(here);
      if (!ts)
        return process.env.GITHUB_ACTIONS && /"typescript"/.test(here.read('package.json'))
          ? [...out, NO_PARSER]
          : out.length
            ? out
            : null;
      const exists = (f) => here.files.includes(f);
      for (const f of files) {
        const unread = [],
          lists = [];
        routePaths(ts, f, here.read, exists, { unread, lists });
        if (!lists.length) out.push([f, 'it holds no list of routes: name the file that does']);
        for (const u of unread)
          out.push([
            u.file,
            `line ${u.line}: ${u.text} is no route written out, so its pages are not compared: write its path here`,
          ]);
      }
      return out;
    },
  },
  {
    name: 'pages-checked',
    asks: ['1e2fe08b', 'fbe08f56'],
    counted: true,
    idle: (here) =>
      routesOf(here).why || (here.stamp.pageCheck ? (runsPageCheck(here) ? '' : NO_RUN) : NO_PAGES),
    find: (here) => {
      const { files: routed } = routesOf(here); // none found: routes-read says so
      const pages = here.stamp.pageCheck;
      if (!routed.length) return [];
      if (!pages) return [[routed[0], NO_PAGES]];
      const wrong = settingsProblems(pages);
      if (wrong.length) return wrong.map((w) => ['.harness.json', w]);
      const out = [];
      if (!runsPageCheck(here)) out.push([routed[0], NO_RUN]);
      const ts = parser(here);
      if (!ts)
        if (process.env.GITHUB_ACTIONS && /"typescript"/.test(here.read('package.json')))
          out.push(NO_PARSER);
      if (!ts) return out.length ? out : null;
      const exists = (f) => here.files.includes(f);
      for (const f of routed)
        for (const path of unlisted(routePaths(ts, f, here.read, exists), pages))
          out.push([
            f,
            `the page check leaves out ${path} (list it in pageCheck.routes, or in pageCheck.leftOut with its reason)`,
          ]);
      return out;
    },
  },
];
