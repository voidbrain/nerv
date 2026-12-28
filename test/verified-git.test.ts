// B-436-T15: what src/verified-git.ts takes for certain, and what it throws on. An invented repository only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { changedPaths, folderAt, readTree, rootFile } from '../src/verified-git.ts';

describe('B-436-T15 git reads that are certain', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nerv-verified-git-'));
  after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const git = (args: string[], input: string | Buffer = '') =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, input })
      .toString()
      .trim();
  git(['init', '-q', '-b', 'main']);
  const read = { cwd, env: process.env };
  const blob = git(['hash-object', '-w', '--stdin'], 'x\n');
  const entry = (mode: string, name: string, id: string) =>
    Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')]);
  const tree = (...entries: Buffer[]) =>
    git(['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'], Buffer.concat(entries));
  const commit = (id: string) => git(['commit-tree', id, '-m', 'c']);
  const file = entry('100644', 'a.txt', blob);
  const folder = tree(file);

  it('lists files, folders, links and submodules by their paths', async () => {
    const before = commit(folder);
    const now = commit(
      tree(
        file,
        entry('40000', 'dir', folder),
        entry('120000', 'link', blob),
        entry('100664', 'old', blob),
        entry('100755', 'run', blob),
        entry('160000', 'sub', before),
      ),
    );
    const paths = ['dir/a.txt', 'link', 'old', 'run', 'sub'];
    assert.deepEqual((await changedPaths(read, before, now)).sort(), paths);
    assert.deepEqual((await changedPaths(read, now, before)).sort(), paths);
    assert.deepEqual([...(await folderAt(read, now, 'dir')).keys()], ['a.txt']);
    assert.equal((await folderAt(read, now, 'none/here')).size, 0);
  });

  it('throws on a folder list that git does not write', async () => {
    const before = commit(folder);
    const lists: Buffer[][] = [
      [entry('040000', 'dir', folder)],
      [entry('40755', 'dir', folder)],
      [entry('100600', 'b', blob)],
      [entry('100644', '', blob)],
      [entry('100644', '.', blob)],
      [entry('40000', '..', folder)],
      [entry('100644', 'dir/b', blob)],
      [file, entry('100755', 'a.txt', blob)],
      [file, entry('100644', 'b', blob).subarray(0, -3)],
      [file, Buffer.from('100644 b')],
      [file, Buffer.from('100644')],
    ];
    for (const [i, list] of lists.entries()) {
      const id = tree(...list);
      await assert.rejects(readTree(read, id), /no list of files|git does not write/, `case ${i + 1}`);
      await assert.rejects(changedPaths(read, before, commit(id)), `case ${i + 1}, as a commit`);
    }
  });

  it('says that a file is not there, and throws on one that is no plain file', async () => {
    assert.equal(await rootFile(read, commit(folder), 'a.txt'), 'x\n');
    assert.equal(await rootFile(read, commit(folder), 'b.txt'), null);
    for (const [mode, id] of [
      ['100755', blob],
      ['120000', blob],
      ['40000', folder],
    ] as const)
      await assert.rejects(rootFile(read, commit(tree(entry(mode, 'a.txt', id))), 'a.txt'), /no plain file/, mode);
  });

  it('a read that was stopped throws', async () => {
    await assert.rejects(rootFile({ ...read, signal: AbortSignal.abort() }, commit(folder), 'b.txt'));
  });
});
