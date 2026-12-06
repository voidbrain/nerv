// F-166-T10: the owner marks a review result Accepted or Declined (with an optional note); the mark is kept in NERV's
// SQLite per result document and run date, so a newer run reads To check again. The join from the HTTP API into the
// store, and the Summary's count of results to check. Neutral invented data.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { resultsToCheck } from '../src/review-marks.ts';

describe('F-166-T10 review result marks, through the HTTP API into SQLite', () => {
  it('saves, replaces, lists and refuses a malformed mark', async () => {
    const store = new Store(':memory:');
    const token = 'm'.repeat(32);
    // F-166-T21: no work-usage store, so the answer's counted review jobs are none.
    const usageStore = join(tmpdir(), `nerv-no-usage-${process.pid}`);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome', usageStore });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown, query = '') => {
      const res = await fetch(origin + '/api/live-index/review-marks' + query, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as { marks?: Record<string, unknown>[] } };
    };
    const result = { repo: 'alpha', file: 'docs/audits/2026-12-02.md', last: '2026-12-02' };
    try {
      assert.deepEqual((await call('GET')).data, { marks: [], tokens: [] });
      assert.equal((await call('PUT', { ...result, mark: 'declined', note: '  too broad  ' })).status, 200);
      assert.equal((await call('PUT', { ...result, mark: 'accepted' })).status, 200);
      assert.equal((await call('PUT', { ...result, last: '2026-11-25', mark: 'declined' })).status, 200);
      const marks = (await call('GET')).data.marks!;
      assert.deepEqual(
        marks.map((m) => [m.repo, m.file, m.last, m.mark, m.note]),
        [
          ['alpha', 'docs/audits/2026-12-02.md', '2026-11-25', 'declined', ''],
          ['alpha', 'docs/audits/2026-12-02.md', '2026-12-02', 'accepted', ''],
        ],
      );
      for (const bad of [
        { ...result, mark: 'maybe' },
        { ...result, repo: '../x', mark: 'accepted' },
        { ...result, file: '/etc/passwd', mark: 'accepted' },
        { ...result, file: 'docs/../x.md', mark: 'accepted' },
        { ...result, last: 'soon', mark: 'accepted' },
        { ...result, mark: 'accepted', note: 'x'.repeat(501) },
        { ...result, mark: 'accepted', extra: true },
      ])
        assert.equal((await call('PUT', bad)).status, 400, JSON.stringify(bad).slice(0, 80));
      assert.equal((await call('GET', undefined, '?x=1')).status, 400);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

describe('F-166-T10 the Summary counts the results to check', () => {
  it('counts each review with a result and no mark for its run', () => {
    const review = (kind: string, last: string | null, result?: string) => ({
      kind,
      last,
      days: 7,
      due: null,
      overdue: false,
      ...(result ? { result } : {}),
    });
    const projects = [
      {
        repo: 'alpha',
        harnessVersion: null,
        lastAudit: null,
        reviews: [
          review('audit', '2026-12-02', 'docs/audits/2026-12-02.md'),
          review('token', '2026-12-01', 'docs/reviews/token.md'),
          review('skills', null),
        ],
      },
      { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [review('audit', '2026-12-03', 'docs/a.md')] },
    ];
    const marks = [
      { repo: 'alpha', file: 'docs/audits/2026-12-02.md', last: '2026-12-02', mark: 'accepted' as const, note: '' },
      // a mark for an older run of the token review: its newer run is to check again
      { repo: 'alpha', file: 'docs/reviews/token.md', last: '2026-11-01', mark: 'declined' as const, note: '' },
    ];
    assert.equal(resultsToCheck(projects, marks), 2);
    assert.equal(resultsToCheck(projects, []), 3);
  });
});
