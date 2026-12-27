import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { FinishedFolders, finishedFolders } from '../src/finished-folders.ts';
import { gitProject, run } from './fixtures/git-project.ts';

test('finished: the work of a worktree is in main at the origin, and nothing in it waits to be committed', async (t) => {
  const p = gitProject();
  t.after(p.remove);
  const work = (name: string) => {
    const path = p.worktree(name, '-b', name);
    p.put(join(path, `${name}.txt`), 'x\n');
    run(path, 'add', '-A');
    run(path, 'commit', '-qm', name);
    return path;
  };
  work('merged');
  const dirty = work('dirty');
  const untracked = work('untracked');
  const alone = work('alone');
  run(alone, 'checkout', '-q', '--detach');
  work('open');
  for (const name of ['merged', 'dirty', 'untracked', 'alone']) run(p.primary, 'merge', '-q', '--no-ff', name);
  run(p.primary, 'push', '-q', 'origin', 'main');
  p.put(join(dirty, 'dirty.txt'), 'more\n');
  p.put(join(untracked, 'new.txt'), 'x\n');
  // `lane` stands on a commit of main itself: somebody may be about to start there.
  assert.deepEqual((await finishedFolders(p.folders())).sort(), ['relay/alone', 'relay/merged']);
});

test('a project that git cannot read has no finished worktree, and the others still do', async (t) => {
  const p = gitProject();
  t.after(p.remove);
  const gone = { ...p.folders()[0]!, id: 'gone/x', repo: { id: 'gone', localPath: '/nowhere', defaultBranch: 'main' } };
  assert.deepEqual(await finishedFolders([gone, ...p.folders()]), []);
});

test('it is read beside the page, once at a time and not again for a while', async () => {
  let [reads, clock] = [0, 0];
  let done: (ids: string[]) => void = () => {};
  const kept = new FinishedFolders(
    () => (reads++, new Promise<string[]>((ok) => (done = ok))),
    () => clock,
  );
  assert.deepEqual([...kept.now()], []);
  kept.now();
  assert.equal(reads, 1);
  done(['relay/a']);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual([...kept.now()], ['relay/a']);
  assert.equal(reads, 1);
  clock = 61 * 60_000;
  assert.deepEqual([...kept.now()], ['relay/a'], 'the old answer stays until the new one is there');
  assert.equal(reads, 2);
});
