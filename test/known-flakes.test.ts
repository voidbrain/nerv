// B-441-T13 (third review of #2242): the check of docs/work/known-flakes.json runs with check:backlog, which every PR
// runs, so the PR that closes a listed record is the one that is told, and it can pass. Invented records.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tool = join(root, 'tools/check-known-flakes.mjs');
const flake = (record: string, name: string) => ({ record, checks: ['windows-1'], file: 'test/a.test.ts', test: name });

/** Runs the check on a project whose records have these step statuses. */
function check(t: TestContext, flakes: unknown, records: Record<string, string[]>) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-known-flakes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put('docs/work/known-flakes.json', JSON.stringify({ repo: 'nerv', aggregates: {}, flakes }));
  put('docs/work/tasks/README.md', '');
  put('test/a.test.ts', "test('one', f);\ntest('two', f);\ntest(`three (${language})`, f);\n");
  for (const [id, steps] of Object.entries(records)) {
    put(`docs/work/records/${id}.json`, JSON.stringify({ id }));
    steps.forEach((status, i) => put(`docs/work/tasks/${id}-T0${i + 1}.json`, JSON.stringify({ parent: id, status })));
  }
  const run = spawnSync(process.execPath, [tool, dir], { encoding: 'utf8' });
  return { passed: run.status === 0, said: run.stderr.trim() };
}

test('B-441-T13: a listed test whose record has an open step passes', (t) => {
  const list = [flake('B-1', 'one'), flake('B-1', 'three (it)')];
  assert.deepEqual(check(t, list, { 'B-1': ['closed', 'planned'] }), { passed: true, said: '' });
});

test('B-441-T13: a closed record names all its entries in one message', (t) => {
  const list = [flake('B-1', 'one'), flake('B-2', 'three (en)'), flake('B-1', 'two')];
  const { passed, said } = check(t, list, { 'B-1': ['closed', 'verified'], 'B-2': ['planned'] });
  assert.ok(!passed);
  assert.equal(said.split('\n').filter((l) => l.includes('B-1')).length, 1, said);
  for (const name of ['one', 'two', 'docs/work/known-flakes.json']) assert.ok(said.includes(name), said);
  assert.ok(!said.includes('B-2') && !said.includes('three'), said);
});

test('B-441-T13: the last listed record closes: with its entries taken out the empty list passes', (t) => {
  assert.ok(!check(t, [flake('B-1', 'one')], { 'B-1': ['closed'] }).passed);
  assert.deepEqual(check(t, [], { 'B-1': ['closed'] }), { passed: true, said: '' });
});

test('B-441-T13: an unknown record, a renamed test and an unreadable list fail', (t) => {
  assert.match(check(t, [flake('B-9', 'one')], {}).said, /B-9/);
  assert.match(check(t, [flake('B-1', 'gone')], { 'B-1': ['planned'] }).said, /test\/a\.test\.ts.*gone/);
  assert.ok(!check(t, undefined, {}).passed);
});

test('B-441-T13: check:backlog, which every PR runs, checks this repository list', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.match(scripts['check:backlog']!, /&& node tools\/check-known-flakes\.mjs$/);
  assert.match(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'), /\n {6}- run: npm run check:backlog\n/);
  const run = spawnSync(process.execPath, [tool], { encoding: 'utf8', cwd: root });
  assert.equal(run.status, 0, run.stderr);
});
