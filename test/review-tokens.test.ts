// F-166-T21: tokens per session for an accepted review result. The harness work-usage store (outside git) keeps one
// file per job (repository, activity, started) and one per imported usage event ({ job, usage }); NERV reads the token
// counts of each repository's review jobs privately and compares the average per job of the accepted run with the run
// after it: fewer worked, the same no change, more worse. A job with no counted event is unknown, never zero.
// Invented store in a throwaway folder; neutral data.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { adoptionEffect } from '../src/review-marks.ts';
import { readReviewTokens } from '../src/review-tokens.ts';
import type { PrReviews } from '../src/pr-reviews.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

function inventedStore(): string {
  const base = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
  mkdirSync(join(base, 'jobs'));
  mkdirSync(join(base, 'events'));
  const job = (id: string, repository: string, activity: string, started: string) =>
    writeFileSync(
      join(base, 'jobs', id + '.json'),
      JSON.stringify({
        version: 1,
        id,
        repository,
        item: null,
        task: null,
        agent: 'claude',
        model: null,
        activity,
        started,
      }),
    );
  let n = 0;
  const usage = (jobId: string, inputTokens: number | null, outputTokens: number | null) =>
    writeFileSync(
      join(base, 'events', String(++n).padStart(64, 'a') + '.json'),
      JSON.stringify({
        job: jobId,
        usage: {
          version: 1,
          kind: 'delta',
          source: 's',
          eventId: 'e' + n,
          activity: 'review',
          provider: null,
          model: null,
          inputTokens,
          outputTokens,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          reasoningTokens: null,
        },
      }),
    );
  job('r1', 'alpha', 'review', '2026-11-20T09:00:00.000Z');
  usage('r1', 1000, 200);
  usage('r1', 500, 100);
  job('r2', 'alpha', 'review', '2026-11-30T09:00:00.000Z');
  usage('r2', 900, 100);
  job('c1', 'alpha', 'coding', '2026-11-21T09:00:00.000Z');
  usage('c1', 5000, 5000);
  job('r3', 'alpha', 'review', '2026-11-22T09:00:00.000Z'); // no events: unknown
  job('r4', 'beta', 'review', '2026-11-22T09:00:00.000Z');
  usage('r4', 700, null); // an unknown count: the job is unknown
  writeFileSync(join(base, 'jobs', 'r1.finished.json'), JSON.stringify({ coverage: 'complete', outcome: 'done' }));
  writeFileSync(
    join(base, 'jobs', 'r1.phase.x.json'),
    JSON.stringify({ activity: 'review', at: '2026-11-20T09:10:00Z' }),
  );
  return base;
}

const run = (date: string) => ({ date, result: `docs/audits/${date}.md`, skills: null, openFindings: null });
const mark = {
  repo: 'alpha',
  file: 'docs/audits/2026-11-25.md',
  last: '2026-11-25',
  mark: 'accepted' as const,
  note: '',
  measure: 'tokens' as const,
  skill: '',
};

/** A review as NERV's own writer keeps it: asked, begun and ended with a verdict `hoursAgo`. */
function reviewed(reviews: PrReviews, repo: string, pr: number, tokens: number, hoursAgo: number): void {
  const at = new Date(Date.now() - hoursAgo * 3_600_000);
  const key = { repo, pr, head: String(pr).padStart(40, 'a'), base: 'main' };
  const row = reviews.ask({ ...key, class: 'design', builders: [] }, at);
  assert.ok(reviews.begins(row.id, { reader: `r${pr}`, model: 'invented', why: 'invented' }, at));
  assert.ok(reviews.says(row.id, `r${pr}`, { verdict: 'APPROVE', findings: [], tokens }, at));
}

describe('F-166-T21 tokens per review session', () => {
  it('reads the counted review jobs per repository; coding jobs and unknown counts are left out', () => {
    const base = inventedStore();
    try {
      assert.deepEqual(readReviewTokens(base), [
        { repo: 'alpha', started: '2026-11-20T09:00:00.000Z', tokens: 1800 },
        { repo: 'alpha', started: '2026-11-30T09:00:00.000Z', tokens: 1000 },
      ]);
      assert.deepEqual(readReviewTokens(join(base, 'missing')), []);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('compares the average per job of the accepted run with the next: fewer worked, same no change, more worse', () => {
    const runs = [run('2026-11-18'), run('2026-11-25'), run('2026-12-02')];
    const job = (started: string, tokens: number) => ({ repo: 'alpha', started, tokens });
    const before = [job('2026-11-19T10:00:00Z', 1800), job('2026-11-25T08:00:00Z', 1000)];
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-12-01T10:00:00Z', 1000)]), {
      state: 'worked',
      before: 1400,
      after: 1000,
    });
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-12-02T10:00:00Z', 1400)]), {
      state: 'no change',
      before: 1400,
      after: 1400,
    });
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-11-30T10:00:00Z', 2000)]), {
      state: 'worse',
      before: 1400,
      after: 2000,
    });
    // jobs of another repository, before the previous run or after the next one do not count
    const outside = [
      job('2026-11-17T10:00:00Z', 9000),
      job('2026-12-03T10:00:00Z', 9000),
      { repo: 'beta', started: '2026-12-01T10:00:00Z', tokens: 9000 },
    ];
    assert.deepEqual(adoptionEffect(runs, mark, [...before, ...outside]), { state: 'not measured', why: 'tokens' });
    assert.deepEqual(adoptionEffect(runs, mark), { state: 'not measured', why: 'tokens' });
  });

  it('the review marks answer carries the counted review jobs from the store, and none without one', async () => {
    const base = inventedStore();
    const store = new Store(':memory:');
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome', usageStore: base });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const res = await fetch(origin + '/api/live-index/review-marks', {
        headers: { authorization: 'Bearer ' + token },
      });
      const data = (await res.json()) as { tokens: unknown[] };
      assert.equal(res.status, 200);
      assert.deepEqual(data.tokens, readReviewTokens(base));
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('F-192-T24: the answer names the large reviews of the last 24 hours with their pull request', async () => {
    const base = inventedStore();
    const store = new Store(':memory:');
    const { reviews } = store.prThreads;
    reviewed(reviews, 'alpha', 7, 3_500_000, 1);
    reviewed(reviews, 'alpha', 8, 3_000_000, 1); // not more than 3 million
    reviewed(reviews, 'beta', 9, 4_000_000, 25); // a day ago
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome', usageStore: base });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const res = await fetch(origin + '/api/live-index/review-marks', {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.deepEqual(((await res.json()) as { large: unknown }).large, [{ repo: 'alpha', pr: 7, tokens: 3_500_000 }]);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
      rmSync(base, { recursive: true, force: true });
    }
  });
});
