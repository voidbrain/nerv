// B-516-T08: a job whose merged or closed PR lacks its newest commit offers Open the PR again.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { findCodingJob, readCodingJobView, type GhRunner } from '../src/coding-job-view.ts';
import { fakeGh, git, makeJob } from './fixtures/job-view.ts';

describe('B-516-T08 the work a job did after its PR', () => {
  it('says when the branch has work that its merged or closed PR does not', () => {
    const { repoPath, worktree, jobId } = makeJob();
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const first = readCodingJobView(loc, fakeGh([])).head;
    const as = (state: string) => {
      const asked: string[][] = [];
      // The PR has the first run's commit, and one GitHub added.
      const gh: GhRunner = (args) => {
        asked.push(args);
        const pr = JSON.parse(fakeGh([])(args, '')) as object;
        return JSON.stringify({ ...pr, state, commits: [{ oid: first }, { oid: 'a'.repeat(40) }] });
      };
      const { newWork } = readCodingJobView(loc, gh);
      assert.match(asked[0]!.at(-1)!, /commits/);
      return newWork;
    };
    assert.deepEqual(['OPEN', 'MERGED', 'CLOSED'].map(as), [false, false, false], 'all of it is in the PR');
    writeFileSync(join(worktree, 'index.ts'), 'export const value = 3;\n');
    git(worktree, 'commit', '-qam', 'another run');
    assert.deepEqual(['OPEN', 'MERGED', 'CLOSED'].map(as), [false, true, true]);
  });
});
