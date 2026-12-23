// B-516-T07: the nervous process of test/queue-start-two-processes.test.ts: its own Store on the home in argv[2], one
// coding job on alpha's F-001-T01 that commits when the parent says so (argv[3] `design`: a design document too), and queue.startStep. Invented data.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodingJobAgentRunner } from '../../src/coding-job.ts';
import type { StartStepParams } from '../../src/queue-start.ts';
import { Store } from '../../src/store.ts';

const home = process.argv[2]!;
const store = new Store(join(home, 'nerv.db'), undefined, { home });
let finish = () => {};
const told = new Promise<void>((done) => (finish = done));
store.codingAgentRunner = (): CodingJobAgentRunner => async (worktree) => {
  await told;
  writeFileSync(join(worktree, 'b.txt'), '2\n');
  if (process.argv[3] === 'design') {
    mkdirSync(join(worktree, 'docs', 'design'), { recursive: true });
    writeFileSync(join(worktree, 'docs', 'design', 'F-001.md'), '# Invented\n');
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', worktree, ...args], { stdio: 'ignore' });
  git('add', '.');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'invented work');
  return { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
};
process.on('message', (m: 'finish' | StartStepParams) => {
  if (m === 'finish') finish();
  else process.send!({ reply: store.queueStartStep(m) });
});
process.on('disconnect', () => process.exit(0));
const sortieId = store.ledger.openSortie('owner', 'An invented job', 'trusted');
const { jobId } = store.codingJobs!.start(
  { repoId: 'alpha', agent: 'claude', prompt: 'Invented.', stepId: 'F-001-T01' },
  sortieId,
);
process.send!({ jobId });
