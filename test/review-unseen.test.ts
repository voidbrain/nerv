// F-192-T04: what a diff leaves out. Git shows no text of a file with a NUL or with an attribute, no picture, and of a
// lockfile thousands of lines: the reader is told of each, and a yes that opened none of them counts for nothing. Its
// tokens are read as it goes, so one that would pass its share is stopped. Real git, a script for the claude program.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockfileChanges } from '../src/lockfile-changes.ts';
import { layOut, NoVerdict, question, review, type ReviewTask } from '../src/review-run.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-unseen-')));
after(() => rmSync(root, { recursive: true, force: true }));
const skip = process.platform === 'win32' ? 'the reader does not run on Windows' : false;

const repo = join(root, 'alpha');
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();
mkdirSync(repo);
git('init', '-q', '-b', 'main');
/** One commit that writes these files (null: removes), and the task to read it. */
function change(files: Record<string, string | Buffer | null>): ReviewTask {
  const from = git('rev-parse', 'HEAD');
  for (const [name, what] of Object.entries(files))
    if (what === null) rmSync(join(repo, name));
    else writeFileSync(join(repo, name), what);
  git('add', '-A');
  git('commit', '-qm', 'next');
  return { repo: 'alpha', pr: 1, title: 'x', class: 'design', head: git('rev-parse', 'HEAD'), from, model: 'm' };
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 1]);
const lock = (packages: object) => JSON.stringify({ lockfileVersion: 3, packages }, null, 2);
const one = { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-one' };
const other = { version: '1.0.0', resolved: 'https://elsewhere.example/a.tgz', integrity: 'sha512-two' };
writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n');
writeFileSync(join(repo, 'old.png'), PNG);
writeFileSync(join(repo, 'package-lock.json'), lock({ 'node_modules/a': one }));
writeFileSync(join(repo, '.gitattributes'), 'quiet.ts -diff\n');
git('add', '.');
git('commit', '-qm', 'first');

let folders = 0;
const lay = async (task: ReviewTask) => {
  const at = join(root, `laid-${++folders}`);
  mkdirSync(at);
  const laid = await layOut(repo, task, at);
  return { ...laid, diff: readFileSync(join(at, 'change.diff'), 'utf8'), at };
};

describe('what the diff leaves out', { skip }, () => {
  it('text with a NUL, or that an attribute hides, is in the diff all the same', async () => {
    const laid = await lay(
      change({ 'a.ts': '// \0\nexport const a = everything();\n', 'quiet.ts': 'export const q = 2;\n' }),
    );
    assert.match(laid.diff, /^\+export const a = everything\(\);$/m);
    assert.match(laid.diff, /^\+\/\/ \u2400$/m);
    assert.match(laid.diff, /^\+export const q = 2;$/m);
    assert.deepEqual(laid.open, []);
  });

  it('a picture must be opened, one that is gone is named, and what no reader can open has no reader', async () => {
    const task = change({ 'new.png': PNG, 'old.png': null });
    const laid = await lay(task);
    assert.deepEqual([laid.open, laid.removed], [['files/new.png'], ['old.png']]);
    const asked = question(task, laid.changed, laid);
    assert.match(asked, /open each of them.*"files\/new\.png"/);
    assert.match(asked, /are gone: "old\.png"/);
    await assert.rejects(
      lay(change({ 'a.bin': PNG })),
      (e: unknown) => e instanceof NoVerdict && e.last && e.tokens === 0 && /no reader can open a\.bin/.test(e.message),
    );
  });

  it('a lockfile: which packages, addresses and checksums change', async () => {
    const task = change({ 'package-lock.json': lock({ 'node_modules/a': other }) });
    const laid = await lay(task);
    assert.deepEqual(laid.open, ['lockfiles.txt']);
    const said = readFileSync(join(laid.at, 'lockfiles.txt'), 'utf8');
    assert.match(
      said,
      /"node_modules\/a": address ".*npmjs.*" -> "https:\/\/elsewhere\.example.*; checksum .*NOT FROM THE NPM/,
    );
    assert.match(question(task, laid.changed, laid), /lockfiles\.txt names every package/);
    const next = { ...one, version: '1.0.1', hasInstallScript: true };
    assert.deepEqual(
      lockfileChanges(
        'l',
        lock({ a: one, b: one }),
        lock({ a: next, c: { version: '2.0.0', resolved: one.resolved } }),
      ).map((l) => l.split(':')[0]),
      ['"l"', '  changed "a"', '  removed "b"', '  added "c"'],
    );
    assert.match(lockfileChanges('l', null, 'not one').join(), /cannot be read as a lockfile/);
  });
});

describe('what the reader did', { skip }, () => {
  const stub = join(root, 'claude');
  const env = { ...process.env, NERV_TEST_CLAUDE: stub };
  const run = (task: ReviewTask, lines: object[], more = '', tokens?: number) => {
    const says = lines.map((l) => `console.log(${JSON.stringify(JSON.stringify(l))});`).join('');
    writeFileSync(stub, `#!/usr/bin/env node\nprocess.stdin.resume().on('end', () => {${says}${more}});\n`);
    chmodSync(stub, 0o755);
    return review(repo, task, {
      signal: new AbortController().signal,
      limitMs: 20_000,
      env,
      ...(tokens ? { tokens } : {}),
    });
  };
  const yes = (task: ReviewTask) => ({
    type: 'result',
    result: 'x',
    usage: { input_tokens: 10, output_tokens: 5 },
    structured_output: { head: task.head, verdict: 'APPROVE', findings: [] },
  });
  const opens = (path: string, failed = false) => [
    {
      type: 'assistant',
      message: { id: path, content: [{ type: 'tool_use', id: `t${path}`, name: 'Read', input: { file_path: path } }] },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${path}`, is_error: failed }] } },
  ];

  it('a yes counts only once it opened what the diff could not show', async () => {
    const task = change({ 'more.png': PNG });
    const unseen = (e: unknown) => e instanceof NoVerdict && /did not open files\/more\.png/.test(e.message);
    await assert.rejects(run(task, [yes(task)]), unseen);
    await assert.rejects(run(task, [...opens('files/more.png', true), yes(task)]), unseen);
    assert.equal((await run(task, [...opens('files/more.png'), yes(task)])).verdict, 'APPROVE');
  });

  it('one that would pass its share is stopped, for good, and nobody knows what it used in the end', async () => {
    const task = change({ 'a.ts': 'export const a = 3;\n' });
    const message = (id: string, n: number) => ({
      type: 'assistant',
      message: { id, content: [], usage: { input_tokens: 1, cache_read_input_tokens: n - 1, output_tokens: 0 } },
    });
    const hangs = 'setInterval(() => {}, 1000);';
    await assert.rejects(run(task, [message('a', 400), message('b', 500)], hangs, 1200), (e: unknown) => {
      assert.ok(e instanceof NoVerdict);
      assert.match(e.message, /needs more than/);
      assert.deepEqual([e.tokens, e.last, e.usage.length], [null, true, 2]);
      return true;
    });
    assert.equal((await run(task, [message('a', 400), message('a', 400), yes(task)], '', 1200)).tokens, 15);
  });
});
