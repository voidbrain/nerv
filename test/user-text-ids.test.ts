import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import {
  ASTWithSource,
  Binary,
  Call,
  Conditional,
  Interpolation,
  ParenthesizedExpression,
  parseTemplate,
  PropertyRead,
  SafePropertyRead,
  TmplAstBoundAttribute,
  TmplAstBoundText,
  TmplAstRecursiveVisitor,
  tmplAstVisitAll,
  type AST,
} from '@angular/compiler';
import ts from 'typescript';

// B-102: backlog IDs (B-045, F-045) are for the repository, not for the owner. A string the code can show, send or
// prompt with never names one; comments may. Scans every string and template literal, so a new one fails here.
// B-158: the Angular workspace (web/src, inline templates included) and every script the browser loads count too.
const ID = /\b[BF]-\d{3}\b/;
// F-256-T15: the open step of a role is a link, not a text: the Roles section draws a button for it and never the ID
// (test/workshop-summary-rules.browser.mjs reads the section for one). Only that field, only there, only a whole step ID.
const isRoleStep = (file: string, node: ts.Node & { text: string }): boolean =>
  file === 'src/keeper-roles.ts' &&
  ts.isPropertyAssignment(node.parent) &&
  node.parent.name.getText() === 'step' &&
  /^[BF]-\d{3}-T\d{2}$/.test(node.text);
// F-256-T58: the same for the steps that will fill a hole in the list of troubles.
const isTroubleStep = (file: string, node: ts.Node & { text: string }): boolean =>
  file === 'src/troubles.ts' &&
  ts.isArrayLiteralExpression(node.parent) &&
  ts.isPropertyAssignment(node.parent.parent) &&
  node.parent.parent.name.getText() === 'steps' &&
  /^(?:project-harness:)?[BF]-\d{3}-T\d{2}$/.test(node.text);
const files = [...globSync('src/*.ts'), ...globSync('web/src/**/*.ts'), ...globSync('web/public/**/*.js')].map((f) =>
  f.replaceAll('\\', '/'),
);
function literalsWithIds(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      ID.test(node.text) &&
      !isRoleStep(file, node) &&
      !isTroubleStep(file, node)
    ) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      found.push(`${file}:${line}: ${node.text.slice(0, 100)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('B-102: no string shown to the owner or a model names a backlog ID', () => {
  for (const scanned of ['src/server.ts', 'web/src/dashboard/shell.ts', 'web/public/dashboard/dashboard.js'])
    assert.ok(files.includes(scanned), scanned + ' is scanned');
  assert.deepEqual(files.flatMap(literalsWithIds), []);
});

/**
 * B-650: the test above reads the words written in the code. A template also draws data, and a reference in it
 * (`{{ n.id }}`, `{{ n.home }}`) is as bare to the owner. A value that is a reference, drawn as it is in a text or in an
 * attribute a person reads, fails here: a step is named by its project, its area and its title (`namedStep` in
 * src/workshop-areas.ts, `titleLabel` in src/workshop-cards.ts; `refLabel` there takes the slug off a reference).
 */
const REFERENCE = new Set(['id', 'ref', 'stepId', 'step', 'recordId', 'home', 'repo', 'area']);
const READ_ALOUD = new Set(['aria-label', 'title', 'alt', 'placeholder', 'label', 'heading', 'summary', 'text']);
/** Where a reference stands on its own, and why. A new line here needs a reason the style guide gives. */
const ALLOWED: Readonly<Record<string, string>> = {
  'web/src/work-graph.ts: sel.id': "the step's own panel shows its ID, with a copy button",
  'web/src/holds-up.ts: .id': "the chip of the one chain drawn, put on from the step's panel",
  'web/src/mock-compare.ts: s.step': "inside the step's panel: which step the picture is of",
  'web/src/work-graph.ts: p.id': "inside the step's panel: a proposal's own number, before its title",
  'web/src/work-graph.ts: n.stepId': "a Your turn card: after the project's icon and name, the title under it",
  'web/src/work-graph.ts: node.stepId': "a card of the Steps tab: after the project's icon, the title under it",
  'web/src/sorties-panel.ts: s.id': 'the number of a sortie, no step',
  // B-650-T02 gives these two the project's name and takes them off the list.
  'web/src/work-graph.ts: node.id': 'a Tree row: the reference before the title',
  'web/src/live-index-search.ts: h.ref': "a found record: after the project's icon and name, the title under it",
};
/** The bare references an expression shows: what it reads itself, never what a function makes a name of. */
function bare(ast: AST): string[] {
  if (ast instanceof ASTWithSource) return bare(ast.ast);
  if (ast instanceof ParenthesizedExpression) return bare(ast.expression);
  if (ast instanceof Interpolation) return ast.expressions.flatMap(bare);
  if (ast instanceof Conditional) return [...bare(ast.trueExp), ...bare(ast.falseExp)];
  // The right of ?? and || stands in for a name that is missing.
  if (ast instanceof Binary)
    return ast.operation === '+'
      ? [...bare(ast.left), ...bare(ast.right)]
      : ast.operation === '&&'
        ? bare(ast.right)
        : bare(ast.left);
  if (ast instanceof Call && ast.receiver instanceof PropertyRead && ast.receiver.name === 'replace')
    return [...bare(ast.receiver.receiver), ...ast.args.flatMap(bare)];
  if ((ast instanceof PropertyRead || ast instanceof SafePropertyRead) && REFERENCE.has(ast.name)) {
    const of = ast.receiver instanceof PropertyRead ? ast.receiver.name : '';
    return [`${of}.${ast.name}`];
  }
  return [];
}
class Shown extends TmplAstRecursiveVisitor {
  readonly found: string[] = [];
  override visitBoundText(text: TmplAstBoundText): void {
    this.found.push(...bare(text.value));
  }
  override visitBoundAttribute(attribute: TmplAstBoundAttribute): void {
    if (READ_ALOUD.has(attribute.name)) this.found.push(...bare(attribute.value));
  }
}
function shownReferences(template: string): string[] {
  const { nodes, errors } = parseTemplate(template, 'template.html');
  assert.deepEqual(errors ?? [], []);
  const shown = new Shown();
  tmplAstVisitAll(shown, nodes);
  return shown.found;
}
function templatesOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === 'template' && ts.isStringLiteralLike(node.initializer))
      found.push(node.initializer.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('B-650: a bare reference is found in a text and in an attribute, a name made of it is not', () => {
  assert.deepEqual(shownReferences('<b>{{ n.id }}</b> {{ n.home }}'), ['n.id', 'n.home']);
  assert.deepEqual(shownReferences('@for (n of now(); track n.id) {<b [title]="n.ref">{{ n.title }}</b>}'), ['n.ref']);
  assert.deepEqual(shownReferences("{{ t().ask.replace('{step}', m.id) }}"), ['m.id']);
  assert.deepEqual(shownReferences("{{ open ? s.stepId : '' }}"), ['s.stepId']);
  assert.deepEqual(shownReferences('<b [id]="n.id" [attr.data-id]="n.id">{{ refLabel(repos(), n.id) }}</b>'), []);
  assert.deepEqual(shownReferences('{{ r?.name ?? n.repo }} {{ times().get(n.id) }} {{ n.id === x ? 1 : 2 }}'), []);
});

test('B-650: no template of the workspace draws a bare reference to a step, a record, a project or an area', () => {
  const shown = globSync('web/src/**/*.ts').flatMap((f) => {
    const file = f.replaceAll('\\', '/');
    return templatesOf(file).flatMap((template) => shownReferences(template).map((r) => `${file}: ${r}`));
  });
  assert.ok(shown.length > 0, 'the templates are read');
  assert.deepEqual(
    [...new Set(shown)].filter((s) => !(s in ALLOWED)),
    [],
  );
  assert.deepEqual(
    Object.keys(ALLOWED).filter((a) => !shown.includes(a)),
    [],
    'an allowed place that is gone',
  );
});
