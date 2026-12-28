// F-174-T08: a project's commits as the graph draws them: the chips, what works on a branch, the two sides of a commit.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GitHistory } from '../src/git-history.ts';
import { commitSides, graphCommits, historyNotes } from '../src/history-view.ts';
import { openPrBranches } from '../src/landing-zone.ts';

const commit = (hash: string, parents: string[], refs: GitHistory['commits'][number]['refs'] = []) => ({
  hash,
  parents,
  subject: `commit ${hash}`,
  author: 'Test',
  at: '2031-01-02T10:05:00Z',
  refs,
});
const history: GitHistory = {
  repo: 'relay',
  commits: [
    commit(
      'd',
      ['b'],
      [
        { name: 'coding/x-1', kind: 'branch' },
        { name: 'job-x-1', kind: 'worktree', worktree: 'job-x-1' },
      ],
    ),
    commit('c', ['b', 'a'], [{ name: 'work', kind: 'branch', worktree: 'lane' }]),
    commit('b', ['a'], [{ name: 'apart', kind: 'worktree', worktree: 'apart' }]),
    commit('a', [], [{ name: 'origin/main', kind: 'remote' }]),
  ],
  more: false,
  hidden: 0,
  nothing: 'commit:0e',
};
const now = new Date('2031-01-05T12:00:00Z');

describe('F-174-T08 the graph of the commits', () => {
  it('names each branch with its open PRs and running jobs, and the open one apart', () => {
    const marks = {
      jobs: [
        { repoId: 'relay', worktreeJob: 'x-1', state: 'running' as const },
        { repoId: 'relay', worktreeJob: 'y-2', state: 'completed' as const },
        { repoId: 'other', worktreeJob: 'x-1', state: 'running' as const },
      ],
      prs: [
        { repo: 'relay', number: 7, branch: 'work' },
        { repo: 'relay', number: 9, branch: 'work' },
        { repo: 'other', number: 8, branch: 'work' },
      ],
    };
    const drawn = graphCommits(history, marks, 'work', 'en', { now, timeZone: 'UTC' });
    assert.deepEqual(
      drawn.map((c) => c.refs),
      [
        [{ name: 'coding/x-1 · job running', kind: 'branch' }],
        [{ name: 'work · PR #7 · PR #9', kind: 'head' }],
        [{ name: 'worktree apart', kind: 'tag' }],
        [{ name: 'origin/main', kind: 'branch' }],
      ],
    );
    assert.deepEqual([drawn[0]!.date, drawn[1]!.parents], ['2 Jan 10:05', ['b', 'a']]);
    const it = graphCommits(history, marks, 'work', 'it', { now, timeZone: 'UTC' });
    assert.deepEqual(it[0]!.refs![0]!.name, 'coding/x-1 · job in corso');
  });

  it('puts three names in a row, those at work first, and keeps them all beside it', () => {
    const refs = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, kind: 'branch' as const }));
    const marks = { jobs: [], prs: [{ repo: 'relay', number: 7, branch: 'e' }] };
    const [drawn] = graphCommits({ ...history, commits: [commit('x', [], refs)] }, marks, 'd', 'en', { now });
    assert.deepEqual(
      drawn!.refs.map((r) => r.name),
      ['d', 'e · PR #7', 'a', '+2'],
    );
    assert.deepEqual(drawn!.names, ['d', 'e · PR #7', 'a', 'b', 'c']);
  });

  it('compares a commit with its first parent, and the first commit with nothing', () => {
    assert.deepEqual(commitSides(history, 'c'), { repo: 'relay', from: 'commit:b', to: 'commit:c' });
    assert.deepEqual(commitSides(history, 'a'), { repo: 'relay', from: 'commit:0e', to: 'commit:a' });
    assert.equal(commitSides(history, 'gone'), null);
    assert.equal(commitSides(history, null), null);
  });

  it('says what is not drawn', () => {
    assert.deepEqual(historyNotes(history, 'en'), []);
    assert.deepEqual(historyNotes({ ...history, more: true, hidden: 1 }, 'en'), [
      'The newest 4 commits. There are older ones.',
      'Names not shown, because of a secret or a sign NERV does not take: 1.',
    ]);
  });

  it('takes the branch of each open PR of the repository itself', () => {
    const row = (number: number, extra: object) => ({ number, state: 'OPEN', headRefName: `b${number}`, ...extra });
    assert.deepEqual(
      openPrBranches('relay', [row(1, {}), row(2, { state: 'MERGED' }), row(3, { isCrossRepository: true }), null]),
      [{ repo: 'relay', number: 1, branch: 'b1' }],
    );
    assert.deepEqual(openPrBranches('relay', 'no list'), []);
  });
});
