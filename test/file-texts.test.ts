import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readFileTexts } from '../src/file-texts.ts';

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
mkdirSync(join(root, 'docs'));
symlinkSync('a.txt', join(root, 'link'));
const one = commit({ 'a.txt': 'one\n', 'docs/b*.md': 'star\n', 'docs/bc.md': 'other\n' });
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
  assert.deepEqual((await at('docs/b*.md')).before, { text: 'star\n', hidden: false });
  const renamed = await readFileTexts(root, { commit: one, path: 'a.txt' }, { commit: two, path: 'new.txt' });
  assert.deepEqual(renamed.after, { text: 'new\n', hidden: false });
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
