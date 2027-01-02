import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CodingJobHistory } from '../src/coding-job-history.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { checkNumbers, type NumberCheck, numberRound, runningJobs, sayFinding } from '../src/number-check.ts';

const OPEN = { en: 'open jobs', it: 'lavori aperti' };
const down = () => {
  throw new Error('down');
};

test('a shown number that differs from its source is a finding with both values', async () => {
  const found = await checkNumbers([{ name: OPEN, shown: () => 4, source: () => 5 }]);
  assert.deepEqual(found, [{ name: OPEN, kind: 'differs', shown: 4, source: 5 }]);
  assert.match(sayFinding(found[0]!, 'en'), /open jobs.*4.*5/);
  assert.match(sayFinding(found[0]!, 'it'), /lavori aperti.*4.*5/);
});

test('numbers that agree are no finding', async () => {
  assert.deepEqual(await checkNumbers([{ name: OPEN, shown: () => 4, source: async () => 4 }]), []);
});

test('a number that changed between the two readings is read again before it is a finding', async () => {
  let reads = 0;
  assert.deepEqual(await checkNumbers([{ name: OPEN, shown: () => (reads++ ? 5 : 4), source: () => 5 }]), []);
});

test('a source that does not answer is said, never equal', async () => {
  const found = await checkNumbers([
    { name: OPEN, shown: () => 0, source: () => null },
    { name: OPEN, shown: () => 0, source: () => NaN },
    { name: OPEN, shown: () => 0, source: down },
  ]);
  assert.deepEqual(
    found.map((f) => f.kind),
    ['no-source', 'no-source', 'no-source'],
  );
  assert.match(sayFinding(found[2]!, 'en'), /open jobs.*could not be checked.*down/);
  assert.match(sayFinding(found[2]!, 'it'), /lavori aperti.*down/);
});

test('a shown number that cannot be read is said, and those after it are still compared', async () => {
  const found = await checkNumbers([
    { name: OPEN, shown: down, source: () => 1 },
    { name: OPEN, shown: () => 1, source: () => 2 },
  ]);
  assert.deepEqual(
    found.map((f) => f.kind),
    ['not-shown', 'differs'],
  );
});

test('the round runs once a day, also when the service starts again', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-numbers-'));
  try {
    const lines: string[] = [];
    const round = (at: string) =>
      numberRound(
        {
          home,
          checks: [{ name: OPEN, shown: () => 1, source: () => 2 }],
          language: () => 'en',
          say: async (line) => void lines.push(line),
        },
        new Date(at),
      );
    await round('2026-12-31T08:00:00Z');
    await round('2026-12-31T09:00:00Z');
    assert.equal(lines.length, 1);
    await round('2027-01-01T08:00:00Z');
    assert.equal(lines.length, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the running jobs of the jobs list are compared with the receipts of the jobs', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-numbers-'));
  const path = join(home, 'nerv.db');
  const db = new DatabaseSync(path);
  try {
    const history = new CodingJobHistory(db);
    const check: NumberCheck = runningJobs(path, async () => history.page({ limit: 1 }).of?.running);
    assert.equal((await checkNumbers([check]))[0]?.kind, 'no-source', 'no receipts yet');
    const receipts = new EvaJobs(db);
    const started = '2026-12-31T08:00:00.000Z';
    receipts.begin({ id: 'coding-job-0000000a', sortieId: 's', key: 'coding:alpha', hash: 'claude:' });
    receipts.begin({ id: 'other-1', sortieId: 's', key: 'other', hash: '' });
    history.begin({
      jobId: 'job-0000000a',
      worktreeJob: 'job-0000000a',
      repoId: 'alpha',
      agent: 'claude',
      model: null,
      stepId: null,
      started,
      state: 'running',
    });
    assert.deepEqual(await checkNumbers([check]), []);
    receipts.finish('coding-job-0000000a', 'completed');
    assert.deepEqual(await checkNumbers([check]), [{ name: check.name, kind: 'differs', shown: 1, source: 0 }]);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
