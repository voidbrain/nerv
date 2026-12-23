import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readCodingJobChanges, readCodingJobFile } from '../src/coding-job-changes.ts';
import { codingJobWorktree, findCodingJob } from '../src/coding-job-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const TOKEN = 'ghp_inventedINVENTED0123456789ABCD';
const root = mkdtempSync(join(tmpdir(), 'nerv-job-changes-'));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, 'sample');
const jobId = 'job-ab12cd34';
const folder = codingJobWorktree(repo, jobId);
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
const write = (cwd: string, files: Record<string, string | Buffer>) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
};
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
write(repo, { 'a.ts': 'one\ntwo\n', 'old.ts': 'gone\n', 'name.ts': 'a\nb\nc\nd\n', 'pic.bin': Buffer.from([1, 0, 2]) });
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'start');
mkdirSync(join(root, 'sample.worktrees'));
git(repo, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, folder);
write(folder, { 'a.ts': `one\n2\nkey ${TOKEN}\n`, 'new.md': '# New\n', 'pic.bin': Buffer.from([1, 0, 3, 4, 5]) });
write(folder, { [`${TOKEN}.txt`]: 'x\n', 'plan.lock': 'x'.repeat(256 * 1024 + 1) });
rmSync(join(folder, 'old.ts'));
renameSync(join(folder, 'name.ts'), join(folder, 'renamed.ts'));
git(folder, 'add', '-A');
git(folder, 'commit', '-qm', 'job');
// main goes on after the job began: that is not the job's change.
write(repo, { 'later.ts': 'x\n', 'a.ts': 'main\n' });
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'later');
const location = () => findCodingJob([{ localPath: repo, defaultBranch: 'main' }], jobId)!;

test("a job's changed files with their state and lines, its own only, names with a secret hidden", async () => {
  const { head, files } = await readCodingJobChanges(location());
  assert.equal(head, git(folder, 'rev-parse', 'HEAD'));
  assert.deepEqual(files, [
    { path: 'a.ts', state: 'modified', added: 2, removed: 1, hides: true },
    { path: '[redacted].txt', state: 'added', added: 1, removed: 0 },
    { path: 'new.md', state: 'added', added: 1, removed: 0 },
    { path: 'old.ts', state: 'deleted', added: 0, removed: 1 },
    { path: 'pic.bin', state: 'modified', missing: 'binary', before: 3, after: 5 },
    { path: 'plan.lock', state: 'added', missing: 'large', after: 262145 },
    { path: 'renamed.ts', from: 'name.ts', state: 'renamed', added: 0, removed: 0 },
  ]);
});

test("a changed file's two texts, by its place in that list, from the commit the list was read at", async () => {
  const { head } = await readCodingJobChanges(location());
  const at = async (n: number) => {
    const file = await readCodingJobFile(location(), head, n);
    assert.ok(file !== 'moved');
    return file;
  };
  assert.deepEqual(await at(0), {
    before: { text: 'one\ntwo\n', hidden: false },
    after: { text: 'one\n2\nkey [redacted]\n', hidden: true },
  });
  assert.deepEqual((await at(2))!.before, { missing: 'absent' });
  assert.deepEqual((await at(3))!.after, { missing: 'absent' });
  assert.deepEqual((await at(4))!.after, { missing: 'binary', size: 5 });
  assert.deepEqual((await at(5))!.after, { missing: 'large', size: 262145 });
  assert.deepEqual((await at(6))!.before, { text: 'a\nb\nc\nd\n', hidden: false });
  assert.equal(await at(7), undefined);
  assert.equal(await readCodingJobFile(location(), git(repo, 'rev-parse', 'main'), 0), 'moved');
});

test('the page reads both signed in only; a list that is out of date says so', async () => {
  const find = (id: string) => findCodingJob([{ localPath: repo, defaultBranch: 'main' }], id);
  const store = Object.assign(new Store(':memory:'), {
    codingJobChanges: async (id: string) => {
      const job = find(id);
      return job && readCodingJobChanges(job);
    },
    codingJobFile: async (id: string, head: string, n: number) => {
      const job = find(id);
      return job && readCodingJobFile(job, head, n);
    },
  });
  const token = 'c'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/coding/jobs/`;
    const get = (path: string, auth = true) =>
      fetch(base + path, auth ? { headers: { Authorization: 'Bearer ' + token } } : {});
    assert.equal((await get(`${jobId}/changes`, false)).status, 401);
    assert.equal((await get('job-00000000/changes')).status, 404);
    assert.equal((await get('Bad%20id/changes')).status, 400);
    const { head, files } = (await (await get(`${jobId}/changes`)).json()) as { head: string; files: unknown[] };
    assert.equal(files.length, 7);
    assert.equal((await get(`${jobId}/changes/0?head=${head}`, false)).status, 401);
    const file = await get(`${jobId}/changes/0?head=${head}`);
    assert.equal(file.status, 200);
    assert.match(await file.text(), /key \[redacted\]/);
    assert.equal((await get(`${jobId}/changes/7?head=${head}`)).status, 404);
    assert.equal((await get(`${jobId}/changes/0?head=main`)).status, 400);
    assert.equal((await get(`${jobId}/changes/0`)).status, 400);
    assert.equal((await get(`${jobId}/changes/0?head=${'f'.repeat(40)}`)).status, 409);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
