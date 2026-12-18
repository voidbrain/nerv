// B-440-T01: the runtime's two helpers for the disk guard: the least free space of the repos' disks, and the sweep
// run in each repo that has the tool. Fake statfs and a fake runner; invented paths.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { minFreeGB, sweepRepos } from '../src/worktree-sweep-runner.ts';

const GB = 1024 ** 3;

describe('B-440-T01 worktree sweep runner', () => {
  it('minFreeGB takes the smallest disk and skips a path it cannot read', () => {
    const statfs = ((p: string) => {
      if (p === '/gone') throw new Error('ENOENT');
      return { bavail: p === '/a' ? 50 : 8, bsize: GB };
    }) as never;
    assert.equal(minFreeGB(['/a', '/b', '/gone'], statfs), 8);
    assert.equal(minFreeGB(['/gone'], statfs), null);
    assert.equal(minFreeGB([], statfs), null);
  });

  it('sweepRepos runs --apply in each repo that has the tool, and goes on after a failure', async () => {
    const calls: string[][] = [];
    await sweepRepos(
      [
        { id: 'alpha', localPath: '/r/alpha' },
        { id: 'none', localPath: '/r/none' },
        { id: 'beta', localPath: '/r/beta' },
      ],
      async (_file, args, cwd) => {
        calls.push([cwd, ...args.slice(1)]);
        if (cwd === '/r/alpha') throw new Error('boom');
      },
      (p) => !p.startsWith('/r/none'),
    );
    assert.deepEqual(calls, [
      ['/r/alpha', '--apply'],
      ['/r/beta', '--apply'],
    ]);
  });
});
