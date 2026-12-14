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

describe('F-166-T21 tokens per review session', () => {
  // F-166-T27 (owner 2026-12-14, "build jobs too"): coding jobs count now, with their activity; was review only.
  it('reads the counted review and build jobs per repository with their activity; unknown counts are left out', () => {
    const base = inventedStore();
    try {
      assert.deepEqual(readReviewTokens(base), [
        { repo: 'alpha', activity: 'review', started: '2026-11-20T09:00:00.000Z', tokens: 1800 },
        { repo: 'alpha', activity: 'coding', started: '2026-11-21T09:00:00.000Z', tokens: 10000 },
        { repo: 'alpha', activity: 'review', started: '2026-11-30T09:00:00.000Z', tokens: 1000 },
      ]);
      assert.deepEqual(readReviewTokens(join(base, 'missing')), []);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('compares the average per job of the accepted run with the next: fewer worked, same no change, more worse', () => {
    const runs = [run('2026-11-18'), run('2026-11-25'), run('2026-12-02')];
    const job = (started: string, tokens: number) => ({ repo: 'alpha', activity: 'review' as const, started, tokens });
    const split = (before: number, after: number) => ({ byActivity: [{ activity: 'review', before, after }] });
    const before = [job('2026-11-19T10:00:00Z', 1800), job('2026-11-25T08:00:00Z', 1000)];
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-12-01T10:00:00Z', 1000)]), {
      state: 'worked',
      before: 1400,
      after: 1000,
      ...split(1400, 1000),
    });
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-12-02T10:00:00Z', 1400)]), {
      state: 'no change',
      before: 1400,
      after: 1400,
      ...split(1400, 1400),
    });
    assert.deepEqual(adoptionEffect(runs, mark, [...before, job('2026-11-30T10:00:00Z', 2000)]), {
      state: 'worse',
      before: 1400,
      after: 2000,
      ...split(1400, 2000),
    });
    // jobs of another repository, before the previous run or after the next one do not count
    const outside = [
      job('2026-11-17T10:00:00Z', 9000),
      job('2026-12-03T10:00:00Z', 9000),
      { repo: 'beta', activity: 'review' as const, started: '2026-12-01T10:00:00Z', tokens: 9000 },
    ];
    assert.deepEqual(adoptionEffect(runs, mark, [...before, ...outside]), { state: 'not measured', why: 'tokens' });
    assert.deepEqual(adoptionEffect(runs, mark), { state: 'not measured', why: 'tokens' });
    // F-166-T27: build jobs count with review jobs; each activity measured on both sides is shown on its own.
    const build = (started: string, tokens: number) => ({ ...job(started, tokens), activity: 'coding' as const });
    assert.deepEqual(
      adoptionEffect(runs, mark, [
        ...before,
        build('2026-11-20T10:00:00Z', 4000),
        job('2026-12-01T10:00:00Z', 1000),
        build('2026-12-01T11:00:00Z', 3000),
      ]),
      {
        state: 'worked',
        before: 2267,
        after: 2000,
        byActivity: [
          { activity: 'review', before: 1400, after: 1000 },
          { activity: 'coding', before: 4000, after: 3000 },
        ],
      },
    );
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
});
