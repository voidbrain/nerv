// F-256-T12: what the keeper reads from the live index's clones, with an invented template and project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cloneReadings, folderReading, keeperReaders, mainOf } from '../src/keeper-readers.ts';
import { finishedFolders } from '../src/finished-folders.ts';
import { looksAt } from '../src/keeper-duties.ts';
import type { Reading } from '../src/keeper.ts';
import { gitProject, run } from './fixtures/git-project.ts';

const found = (r: Reading | undefined) => (r && 'found' in r ? r.found : assert.fail(`not read: ${JSON.stringify(r)}`));
const unread = (r: Reading | undefined) => (r && 'unread' in r ? r.unread : assert.fail(`read: ${JSON.stringify(r)}`));

/** Bare clones as the live index keeps them: `write` commits files on a repository's main, with a tag when named. */
function clones() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-keeper-'));
  const write = (repo: string, files: Record<string, string | null>, tag?: string) => {
    const work = join(root, 'work', repo);
    mkdirSync(work, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: work,
        stdio: 'pipe',
      });
    git('init', '-q', '-b', 'main');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      if (text === null) rmSync(join(work, path));
      else writeFileSync(join(work, path), text);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
    if (tag) git('tag', tag);
    git('push', '-q', '--tags', '--force', bare(repo), 'main');
  };
  const bare = (repo: string) => {
    const path = join(root, `${repo}.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path]);
    return path;
  };
  return { root, write, remove: () => rmSync(root, { recursive: true, force: true }) };
}
const stamp = (version = '3.1.0') =>
  JSON.stringify({
    template: { repo: 'https://example.invalid/team/template' },
    version,
    copied: { 'tools/one.mjs': 'core/tools/one.mjs', 'tools/two.mjs': 'core/tools/two.mjs' },
  });
const project = {
  '.harness.json': stamp(),
  'tools/one.mjs': 'one\n',
  'tools/two.mjs': 'two\n',
  'docs/rules-enforced.json': '{"open":0}',
  'tools/rules-enforced.json': '{"open":0}',
};

test('F-256-T12: a copied file changed or gone is a finding until it is the template’s again', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['copied-files']), []);
  c.write('alpha', { 'tools/one.mjs': 'mine\n', 'tools/two.mjs': null });
  const [f, ...more] = found((await cloneReadings(c.root, 'alpha'))['copied-files']);
  assert.equal(more.length, 0);
  assert.match(f!.what, /2 copied files.*tools\/one\.mjs, tools\/two\.mjs/);
  c.write('alpha', { 'tools/one.mjs': 'one\n', 'tools/two.mjs': 'two\n' });
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['copied-files']), []);
});

test('F-256-T12: a harness behind the newest release of its template is a finding until it is reconciled', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['harness-version']), []);
  c.write('template', { note: 'x' }, 'v3.10.0');
  c.write('template', { note: 'y' }, 'v4.0.0-beta.1');
  const [f] = found((await cloneReadings(c.root, 'alpha'))['harness-version']);
  assert.match(f!.what, /3\.1\.0.*3\.10\.0/);
  c.write('alpha', { '.harness.json': stamp('3.10.0') });
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['harness-version']), []);
});

test('F-256-T12: open rules of the project and of the harness are one finding until none is open', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', { ...project, 'docs/rules-enforced.json': '{"open":2}', 'tools/rules-enforced.json': '{"open":1}' });
  assert.match(found((await cloneReadings(c.root, 'alpha'))['rules-open'])[0]!.what, /3 rules/);
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['rules-open']), []);
});

test('F-256-T12: a clone, a template version or a file that cannot be read is unread, never in order', async (t) => {
  const c = clones();
  t.after(c.remove);
  const none = await cloneReadings(c.root, 'alpha');
  assert.ok(unread(none['copied-files']) && unread(none['rules-open']) && unread(none['harness-version']));
  c.write('alpha', project);
  assert.match(unread((await cloneReadings(c.root, 'alpha'))['copied-files']), /template/);
  assert.match(unread((await cloneReadings(c.root, 'alpha'))['harness-version']), /./);
  c.write('alpha', { 'docs/rules-enforced.json': '{"open":"none"}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', { 'docs/rules-enforced.json': null });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', { '.harness.json': 'not json' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['copied-files']));
  c.write('alpha', { '.harness.json': '{"version":"3.1.0"}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['copied-files']));
});

test('F-256-T12: main of a clone moves with a merge, and is null without a clone', async (t) => {
  const c = clones();
  t.after(c.remove);
  assert.equal(await mainOf(c.root, 'alpha'), null);
  c.write('alpha', { a: '1' });
  const before = await mainOf(c.root, 'alpha');
  assert.match(before!, /^[0-9a-f]{40}$/);
  c.write('alpha', { a: '2' });
  assert.notEqual(await mainOf(c.root, 'alpha'), before);
});

test('F-256-T12: finished folders left on disk are a finding; a project git cannot read is unread', async (t) => {
  const p = gitProject();
  t.after(p.remove);
  assert.deepEqual(found(await folderReading(p.folders(), 'relay')), []);
  const done = p.worktree('done', '-b', 'done');
  p.put(join(done, 'done.txt'), 'x\n');
  run(done, 'add', '-A');
  run(done, 'commit', '-qm', 'done');
  run(p.primary, 'merge', '-q', '--no-ff', 'done');
  run(p.primary, 'push', '-q', 'origin', 'main');
  assert.match(found(await folderReading(p.folders(), 'relay'))[0]!.what, /1 folder.*relay\/done/);
  assert.ok(unread(await folderReading(p.folders(), 'elsewhere')), 'NERV knows no folder of that project');
  const gone = { ...p.folders()[0]!, id: 'gone/x', repo: { id: 'gone', localPath: '/nowhere', defaultBranch: 'main' } };
  assert.ok(unread(await folderReading([gone], 'gone')));
  const names: string[] = [];
  await finishedFolders([{ ...gone, kind: 'worktree' }], (repo) => names.push(repo));
  assert.deepEqual(names, ['gone']);
});

test('F-256-T12: the join: index, clones, GitHub and folders give every hourly duty a reading, and a silent source says so', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  const now = new Date('2030-03-10T12:00:00Z');
  const asked: string[][] = [];
  const alpha = { repo: 'alpha', harnessVersion: '3.1.0', lastAudit: null, reviews: [], readAt: now.toISOString() };
  let answers = true;
  const readers = keeperReaders({
    health: async () =>
      answers ? { state: 'ready', projects: [alpha] } : { state: 'failed', reason: 'invented silence' },
    folders: () => [],
    known: () => ['alpha'],
    clones: c.root,
    gh: async (args) => {
      asked.push(args);
      if (!answers) throw new Error('invented refusal');
      return '[{"number":7,"updated_at":"2030-03-01T00:00:00Z"}]';
    },
    now: () => now,
  });
  assert.deepEqual(await readers.projects(), { projects: ['alpha'], complete: true });
  const read = await readers.look('alpha', { night: false });
  assert.deepEqual(
    Object.keys(read).sort(),
    looksAt('alpha')
      .map((d) => d.id)
      .sort(),
  );
  assert.deepEqual(found(read['copied-files']), []);
  assert.equal(found(read['idle-prs'])[0]?.subject, '#7');
  assert.equal(asked.length, 1, 'one request a project');
  answers = false;
  assert.deepEqual(await readers.projects(), { projects: ['alpha'], complete: false });
  const silent = await readers.look('alpha', { night: false });
  for (const d of looksAt('alpha')) assert.ok(unread(silent[d.id]), d.id);
  assert.match(unread(silent['main-ci']), /invented silence/);
  assert.match(unread(silent['idle-prs']), /invented refusal/);
});
