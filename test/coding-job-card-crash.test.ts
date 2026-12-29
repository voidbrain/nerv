// B-564-T04: NERV stops between the end of a finished job's row and its Open PR card: at the next start the card is
// proposed once, the owner is told in one line, and the repository is let go. Across the runner, the store and the
// recovery at start. A copy of the database taken at the end of the row is the file a crash leaves. Invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { Store } from '../src/store.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-b564t04-'));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, 'sample');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'a.txt'), '1\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'a');

let n = 0;
const newDb = () => join(mkdtempSync(join(root, `db-${n++}-`)), 'nerv.db');

interface Run {
  /** What the agent does in its worktree. */
  work?: (worktree: string) => void;
  output?: Partial<CodingJobAgentOutput>;
}

const deps = (store: Store, told: string[], cards: unknown[], run: Run = {}, onJobEnd?: () => void) => ({
  db: store.db,
  allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
  runnerFor:
    () =>
    async (worktree: string): Promise<CodingJobAgentOutput> => {
      run.work?.(worktree);
      return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0, ...run.output };
    },
  notify: (line: string) => void told.push(line),
  proposePr: (card: unknown) => void cards.push(card),
  ...(onJobEnd ? { onJobEnd } : {}),
});

const commits = (worktree: string) => {
  writeFileSync(join(worktree, 'b.txt'), '2\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'work');
};

/** Runs a job to its end, and returns the database file as a crash at the end of its row leaves it. */
async function crashedAtItsEnd(run: Run): Promise<string> {
  const path = newDb();
  const copy = newDb();
  const store = new Store(path);
  try {
    store.codingJobs = new CodingJobs(
      deps(store, [], [], run, () => {
        store.db.exec(`VACUUM INTO '${copy}'`);
      }),
    );
    const { jobId } = store.codingJobs.start(
      { repoId: 'sample', agent: 'claude', prompt: 'p' },
      store.ledger.openSortie('owner', 'x', 'trusted'),
    );
    await store.codingJobs.settled(jobId);
  } finally {
    store.close();
  }
  return copy;
}

/** The next start of NERV on that file, its runner gone; what it proposed and told. */
async function nextStart(path: string, starts = 1) {
  const told: string[] = [];
  const cards: unknown[] = [];
  const store = new Store(path);
  store.codingJobs = new CodingJobs(deps(store, told, cards));
  try {
    for (let i = 0; i < starts; i++) {
      store.db.exec("UPDATE eva_jobs SET runner=999999, runner_started='gone' WHERE state='running'");
      store.recoverQueues();
      await store.codingJobs.proposeMissingCards();
    }
    const states = (store.db.prepare('SELECT state FROM eva_jobs').all() as { state: string }[]).map((r) => r.state);
    return { told, cards, states };
  } finally {
    store.close();
  }
}

describe('B-564-T04 a finished job whose Open PR card was lost in a crash gets it at the next start', () => {
  it('proposes the card once, tells the owner in one line, and lets the repository go', async () => {
    const copy = await crashedAtItsEnd({ work: commits });
    const first = await nextStart(copy);
    assert.equal(first.cards.length, 1);
    assert.equal(first.told.length, 1);
    assert.deepEqual(first.states, ['completed']);
    const second = await nextStart(copy);
    assert.equal(second.cards.length, 0);
    assert.equal(second.told.length, 0);
  });

  it('a second start in the same process proposes nothing more', async () => {
    const copy = await crashedAtItsEnd({ work: commits });
    const { cards, told } = await nextStart(copy, 2);
    assert.equal(cards.length, 1);
    assert.equal(told.length, 1);
  });

  for (const [what, run] of [
    ['a job with no commits', {}],
    ['a job whose agent reports a problem', { work: commits, output: { testPassed: false } }],
    [
      'a job whose newest commit is the WIP commit',
      {
        work: (w: string) => {
          writeFileSync(join(w, 'c.txt'), '3\n');
          git(w, 'add', '.');
          git(w, 'commit', '-qm', 'WIP: job stopped');
        },
      },
    ],
  ] as [string, Run][])
    it(`${what} gets no card`, async () => {
      const { cards } = await nextStart(await crashedAtItsEnd(run));
      assert.equal(cards.length, 0);
    });
});
