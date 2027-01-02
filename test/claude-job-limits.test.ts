// B-582, F-268-T16 (owner 2026-12-31, "yes, build both limits"): a claude job on the subscription is told above 3 dollars
// at list price and stops at 6; the limit of the paid API credit is another one. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { codingNoticeLevel } from '../src/notice-levels.ts';
import { claudeJobLimitUsd, validateQueueLimits } from '../src/queue-limits.ts';
import { Store } from '../src/store.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-claude-limits-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('the subscription has a limit of its own: claudeJobUsd, or 6 dollars when none is set', () => {
  assert.equal(claudeJobLimitUsd({ claudeJobUsd: 4 }), 4);
  assert.equal(claudeJobLimitUsd({ apiCredit: { jobUsd: 3, dayUsd: 50 } } as object), 6);
  assert.equal(validateQueueLimits({ claudeJobUsd: 0.5 }).claudeJobUsd, 0.5);
  for (const bad of [0, -1, 101, '6', NaN])
    assert.throws(() => validateQueueLimits({ claudeJobUsd: bad }), /above 0 to 100/);
});

test('a job that used more than 3 dollars goes on to its end, and the owner is told at once what it used', async () => {
  const repo = join(root, 'sample');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  git('commit', '-qm', 'a');
  const store = new Store(join(root, 'nerv.db'));
  const told: CodingJobNotice[] = [];
  let costUsd = 0;
  const jobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async () => ({ testPassed: true, testSummary: 'Done.', tokens: 9, costUsd }),
    notify: (_message, _actor, notice) => void (notice && told.push(notice)),
  });
  const ends = async (agent: 'claude' | 'claude-sdk', usd: number, spentUsd?: number) => {
    costUsd = usd;
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const more = spentUsd === undefined ? {} : { spentUsd };
    const { jobId } = jobs.start({ repoId: 'sample', agent, prompt: 'p', ...more }, sortie);
    await jobs.settled(jobId);
    const last = told.at(-1)!;
    return [last.outcome, last.usedUsd, codingNoticeLevel(last)];
  };
  try {
    assert.deepEqual(await ends('claude', 4.2), ['done', 4.2, 'important']);
    assert.deepEqual(await ends('claude', 2.9), ['done', undefined, 'info']);
    // Claude counts the earlier runs of a job that goes on in what it reports: they are not added again.
    assert.deepEqual(await ends('claude', 2.1, 1.6), ['done', undefined, 'info']);
    assert.deepEqual(await ends('claude', 4.2, 1.6), ['done', 4.2, 'important']);
    store.addCodingJobNotice('its card waits', undefined, { ...told.at(-1)!, outcome: 'waiting' }, 'debug');
    const [kept] = store.db.prepare('SELECT level FROM delivery_levels').all() as { level: string }[];
    assert.equal(kept!.level, 'important', 'a card that waits does not hide it');
    assert.deepEqual(await ends('claude-sdk', 4.2), ['done', undefined, 'info'], 'paid credit has its own words');
  } finally {
    store.close();
  }
});
