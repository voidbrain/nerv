import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readChangedFiles, readFileTexts, repositoryGit } from '../src/file-texts.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-file-texts-'));
after(() => rmSync(root, { recursive: true, force: true }));
const git = (...args: string[]) =>
  execFileSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
const commit = (files: Record<string, string | Buffer>) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  git('add', '-A');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
};
git('init', '-q', '-b', 'main');
// The same on Windows, where Git by default writes no links and turns line ends.
git('config', 'core.symlinks', 'true');
git('config', 'core.autocrlf', 'false');
mkdirSync(join(root, 'docs'));
symlinkSync('a.txt', join(root, 'link'));
const one = commit({ 'a.txt': 'one\n', 'docs/b[c].md': 'star\n', 'docs/bc.md': 'other\n' });
const two = commit({
  'a.txt': 'two\ntoken ghp_inventedINVENTED0123456789ABCD\n',
  'new.txt': 'new\n',
  'pic.bin': Buffer.from([1, 0, 2]),
  'long.txt': 'x'.repeat(256 * 1024 + 1),
});
writeFileSync(join(root, 'a.txt'), 'not committed\n');
const at = (path: string, before = one, now = two) =>
  readFileTexts(root, { commit: before, path }, { commit: now, path });

test("a file's two texts come from the commits, secrets hidden, never from the working files", async () => {
  const { before, after: now } = await at('a.txt');
  assert.deepEqual(before, { text: 'one\n', hidden: false });
  assert.deepEqual(now, { text: 'two\ntoken [redacted]\n', hidden: true });
  assert.deepEqual((await at('docs/b[c].md')).before, { text: 'star\n', hidden: false });
  const renamed = await readFileTexts(root, { commit: one, path: 'a.txt' }, { commit: two, path: 'new.txt' });
  assert.deepEqual(renamed.after, { text: 'new\n', hidden: false });
});

// Review of F-216-T04: a job writes these files, so a marker in a comment must not hide its code from the owner.
const BEGIN = '-----BEGIN PRIVATE KEY-----';
const END = '-----END PRIVATE KEY-----';
const KEY = Array.from({ length: 9 }, (_, i) => `Inv${i}ented`.padEnd(64, 'aB3+/xY9'));
/** What the owner sees of a text a job committed. */
const seen = async (text: string) => {
  const commitAt = commit({ 'seen.ts': text });
  const { after: now } = await at('seen.ts', one, commitAt);
  return now;
};

test('the marker of a private key hides no code: alone, on the line, around it, and in a new file', async () => {
  for (const code of [
    `// ${BEGIN}\nexport const go = () => {\n  return CALL();\n};\n`,
    `/* ${BEGIN} */ return CALL();\n`,
    `// ${BEGIN}\nexport const go = () => {\n  return CALL();\n};\n// ${END}\n`,
    `/* ${BEGIN} */ return CALL(); /* ${END} */\n`,
  ])
    for (const call of ['safe', 'sendAway'])
      assert.deepEqual(await seen(code.replace('CALL', call)), { text: code.replace('CALL', call), hidden: false });
});

test('a real private key is hidden: whole, with no last line, in a list, in a comment, in one string', async () => {
  const lines = (before: string, after: string, end = END) =>
    [BEGIN, ...KEY, 'AbCd==', end].map((l) => before + l + after).join('\n');
  for (const key of [
    lines('', ''),
    lines('', '', 'after the key'),
    lines('  "', '",'),
    lines('  "', '\\\\n" +'),
    lines(' * ', ''),
    `const k = "${[BEGIN, ...KEY, 'AbCd==', END].join('\\\\n')}";`,
  ]) {
    const shown = await seen(`first();\n${key}\nlast();\n`);
    assert.ok('text' in shown && shown.hidden, key);
    assert.doesNotMatch(shown.text, /Inv\dented|AbCd/);
    assert.match(shown.text, /^first\(\);\n/);
    assert.match(shown.text, /\nlast\(\);\n$/);
  }
});

test('the list says which files hide a value in a changed line, and what else changed', async () => {
  const names = ['c.yml', 'far.yml', 'run.sh', 'turn', 'z.txt'];
  const far = 'password: hunter1INVENTED\n' + 'x\n'.repeat(9);
  const start = commit({
    'c.yml': 'password: hunter1INVENTED\n',
    'far.yml': far,
    'run.sh': 'x\n',
    turn: 'x\n',
    'z.txt': 'x\n',
  });
  chmodSync(join(root, 'run.sh'), 0o755);
  // Windows has no such mode on disk: Git keeps it in its index.
  git('update-index', '--chmod=+x', 'run.sh');
  rmSync(join(root, 'turn'));
  symlinkSync('a.txt', join(root, 'turn'));
  const end = commit({
    'c.yml': 'password: hunter2INVENTED\n',
    'far.yml': far + 'y\n',
    'z.txt': 'token ghp_inventedINVENTED0123456789ABCD\n',
  });
  const files = await readChangedFiles(root, start, end);
  assert.deepEqual(
    files.map((f) => f.path),
    names,
  );
  assert.deepEqual(files, [
    { path: 'c.yml', state: 'modified', added: 1, removed: 1, hides: 2 },
    { path: 'far.yml', state: 'modified', added: 1, removed: 0 },
    { path: 'run.sh', state: 'modified', added: 0, removed: 0, turned: 'program' },
    { path: 'turn', state: 'modified', added: 1, removed: 1, turned: 'link' },
    { path: 'z.txt', state: 'modified', added: 1, removed: 1, hides: 1 },
  ]);
  const back = await readChangedFiles(root, end, start);
  assert.deepEqual([back[2]!.turned, back[3]!.turned], ['plain', 'file']);
});

test('a file whose name is not UTF-8 says so', async () => {
  // This disk takes no such name, so Git is told of the file without one.
  const id = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], {
    input: 'x\n',
    encoding: 'utf8',
  }).trim();
  const entry = Buffer.concat([Buffer.from(`100644 ${id}\tna`), Buffer.from([0xff]), Buffer.from('me.ts\0')]);
  execFileSync('git', ['-C', root, 'update-index', '-z', '--index-info'], { input: entry });
  git('commit', '-qm', 'name');
  const now = git('rev-parse', 'HEAD');
  const files = await readChangedFiles(root, git('rev-parse', 'HEAD~1'), now);
  assert.deepEqual(files, [{ path: 'na\uFFFDme.ts', state: 'added', missing: 'name' }]);
  assert.deepEqual((await at('na\uFFFDme.ts', two, now)).after, { missing: 'name' });
  git('reset', '-q', '--hard', 'HEAD~1');
});

test('a missing text says why', async () => {
  assert.deepEqual((await at('new.txt')).before, { missing: 'absent' });
  assert.deepEqual((await at('docs')).after, { missing: 'absent' });
  assert.deepEqual((await at('link')).after, { missing: 'link' });
  assert.deepEqual((await at('pic.bin')).after, { missing: 'binary', size: 3 });
  assert.deepEqual((await at('long.txt')).after, { missing: 'large', size: 262145 });
});

test('a path outside the repository, a name instead of a hash and an unknown commit are refused', async () => {
  for (const path of ['../x', '/etc/hosts', 'docs/../../x', 'docs/']) await assert.rejects(at(path), /path inside/);
  await assert.rejects(at('a.txt', 'main'), /full commit hash/);
  await assert.rejects(at('a.txt', '--help'), /full commit hash/);
  await assert.rejects(at('a.txt', 'f'.repeat(40)));
});

test('a line in a file that reads like the start of a diff marks no other file', async () => {
  const token = 'token ghp_inventedINVENTED0123456789ABCD\n';
  const was = commit({ 'pa.js': 'a\n', 'pb.yml': 'b\n', 'pc.txt': 'c\n' });
  const now = commit({
    'pa.js': 'one\rdiff --git a/q b/q\ntwo\u2028diff --git a/q b/q\n',
    'pb.yml': token + token,
    'pc.txt': 'd\n',
  });
  const hides = (await readChangedFiles(root, was, now)).map((f) => [f.path, f.hides]);
  assert.deepEqual(hides, [
    ['pa.js', undefined],
    ['pb.yml', 2],
    ['pc.txt', undefined],
  ]);
});

test('a job with more text than Git may print at once keeps its list, without what it hides', async () => {
  const was = git('rev-parse', 'HEAD');
  const now = commit(
    Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`big${i}.txt`, `${i} invented\n`.repeat(16_000)])),
  );
  const files = await readChangedFiles(root, was, now);
  assert.equal(files.length, 90);
  assert.ok(files.every((f) => f.added === 16_000 && !('hides' in f)));
});

test('F-216-T04: a git that ends before it read its input does not stop NERV', async () => {
  const git = await repositoryGit(root);
  assert.match((await git(['--version'], 'x'.repeat(1024 * 1024))).toString(), /^git version/);
  await assert.rejects(git(['no-such-command'], 'x'.repeat(1024 * 1024)));
});
