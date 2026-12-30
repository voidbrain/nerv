// B-474-T01: git that reaches another computer is started by src/remote-git.ts alone, which ends all that git started.
// This reads the source: a list of git's words with fetch, push, ls-remote, clone or pull in it goes to that file's own
// functions, or to a function here that hands such a call on to them. Anything else is refused, by file and line.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { isRemoteGitArgs } from '../src/remote-git.ts';

const RUNNERS = /\b(?:runRemoteGitSync|runRemoteGitAsync|remoteGitText|isRemoteGitArgs|REMOTE_GIT_PROGRAM)\b/;
/** What this reader cannot follow, looked at by a person: file, what takes the words, and why that is right. */
const FOLLOWED: Record<string, string> = {
  'src/coding-job.ts own': 'a fetch from a folder of this Mac by its file address, into a folder of its own',
  'src/coding-job.ts push':
    'handed back to pushBranchAndOpenPr, which gives it to runRemoteGitSync or runRemoteGitAsync',
  'src/coordinator-liveness.ts git': 'runUpdateGit (src/update-availability.ts)',
  'src/git-view.ts GIT_ACTIONS': 'the names of the buttons in the Git window, no call',
  'src/install-move.ts prepare': 'a clone from one folder of this Mac to another; no other computer',
  'src/nerv-update.ts deps.git': 'runUpdateGit (src/update-availability.ts)',
  'src/node-bootstrap.ts step': 'the words of the plan that is shown; src/node-bootstrap-execution.ts runs its own',
  'src/node-lifecycle-mac.ts run': 'command (src/node-lifecycle-execution.ts), which asks isRemoteGitArgs',
  'src/package-upgrade.ts fetch': 'given to remoteGitText as [...GIT_GUARD, ...fetch]',
  'src/update-availability.ts NETWORK_COMMANDS': 'names compared with, no call',
  'src/update-availability.ts git': 'runUpdateGit, given by its callers',
};

/** An element as git would get it: its text, or a word that stands for one known only at run time. */
const word = (e: ts.Expression) =>
  ts.isStringLiteralLike(e) ? e.text : ts.isSpreadElement(e) ? '--some' : 'known-later';

/** The calls of git with a remote command in a source text, with what takes them, that no runner has. */
function direct(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const bodies = new Map<string, string>();
  const found: { node: ts.Node; words: string[] }[] = [];
  const inner: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) bodies.set(node.name.text, node.getText());
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer)
      if (/=>|function/.test(node.initializer.getText())) bodies.set(node.name.getText(), node.initializer.getText());
    if (ts.isArrayLiteralExpression(node)) found.push({ node, words: node.elements.map(word) });
    // `own('fetch', '-q', …)`: the words one by one; a second one that is an option tells them from another use.
    if (ts.isCallExpression(node) && /^-/.test(node.arguments[1] ? word(node.arguments[1]) : ''))
      found.push({ node: node.arguments[0]!, words: node.arguments.map(word) });
    // A program that is written out for another computer.
    if (ts.isTaggedTemplateExpression(node) && ts.isNoSubstitutionTemplateLiteral(node.template))
      if (node.template.rawText?.includes("'git'")) inner.push(node.template.rawText);
    ts.forEachChild(node, visit);
  };
  visit(source);

  const good = (name: string, seen = new Set<string>()): boolean => {
    const body = bodies.get(name.split('.').at(-1)!);
    if (RUNNERS.test(name)) return true;
    if (!body || seen.has(name)) return false;
    seen.add(name);
    return RUNNERS.test(body) || [...bodies.keys()].some((k) => body.includes(`${k}(`) && good(k, seen));
  };
  /** What a node is given to: the call around it, or the name it is kept under. */
  const taker = (node: ts.Node): string => {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isCallExpression(at)) return at.expression.getText();
      if (ts.isPropertyAssignment(at) || ts.isVariableDeclaration(at)) return at.name.getText();
      if (ts.isBlock(at)) break;
    }
    return '?';
  };
  const wrong = found.flatMap(({ node, words }) => {
    if (!isRemoteGitArgs(words)) return [];
    let to = taker(node);
    // Kept under a name first: every call that is given that name takes it.
    let block: ts.Node = node;
    while (block.parent && !ts.isBlock(block)) block = block.parent;
    const calls: string[] = [];
    const uses = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.arguments.some((a) => new RegExp(`^(?:\\.\\.\\.)?${to}$`).test(a.getText())))
        calls.push(n.expression.getText());
      ts.forEachChild(n, uses);
    };
    if (/^\w+$/.test(to) && ts.isVariableDeclaration(node.parent)) uses(block);
    const takers = calls.length ? calls : [to];
    to = takers.find((t) => !good(t)) ?? '';
    if (!to || `${file} ${to}` in FOLLOWED) return [];
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    return [`${file}:${line} gives git ${words.find((w) => isRemoteGitArgs([w]))} to ${to}, not to src/remote-git.ts`];
  });
  return [...wrong, ...inner.flatMap((program) => direct(file, program))];
}

test('no file of src/ starts git for another computer by itself', () => {
  const files = readdirSync(new URL('../src/', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((path) => `src/${path.replaceAll('\\', '/')}`)
    .filter((path) => /\.m?[jt]s$/.test(path) && !path.startsWith('src/remote-git'));
  assert.ok(files.length > 100);
  assert.deepEqual(
    files.flatMap((file) => direct(file, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'))),
    [],
  );
});

test('a new direct call is refused, also through a function, a name or a program for another computer', () => {
  const refused = (text: string) => direct('src/lantern.ts', text).length;
  assert.equal(refused("execFileSync('git', ['-C', at, 'fetch', 'origin']);"), 1);
  assert.equal(refused("const git = (a) => execFileSync('git', a); git(['push', 'origin', 'x']);"), 1);
  assert.equal(refused("function f() { const args = ['clone', url]; spawn('git', args); }"), 1);
  assert.equal(refused("const own = (...a) => run('git', a); own('ls-remote', '--', url);"), 1);
  assert.equal(refused("const P = String.raw`const go=(p,a)=>cp.spawnSync(p,a);go('git',['clone','--',u]);`;"), 1);
  assert.equal(refused("runRemoteGitSync(['fetch', 'origin'], { timeoutMs: 1 });"), 0);
  assert.equal(refused("const git = (a) => (isRemoteGitArgs(a) ? far(a) : near(a)); git(['pull']);"), 0);
  assert.equal(refused("execFileSync('git', ['log', '-1', 'push']);"), 0);
  assert.equal(refused("record(id, 'push', 'failed');"), 0);
});
