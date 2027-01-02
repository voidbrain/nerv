// F-166-T10: the owner marks a review result (F-166-T36: Evaluated; before, Accepted or Declined) with an optional note;
// the mark is kept in NERV's SQLite per result document and run date, so a newer run reads To check again. The join
// from the HTTP API into the store, and the Summary's count of results to check. Neutral invented data.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { DatabaseSync } from 'node:sqlite';
import { adoptionEffect, markOf, ReviewMarkStore, resultsToCheck } from '../src/review-marks.ts';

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
      return { status: res.status, data: (await res.json()) as { marks?: Record<string, unknown>[]; error?: string } };
    };
    const result = { repo: 'alpha', file: 'docs/audits/2026-12-02.md', last: '2026-12-02' };
    try {
      assert.deepEqual((await call('GET')).data, { marks: [], tokens: [], large: [], measures: [] });
      // F-166-T36: one mark, Evaluated, with an optional note; marking again replaces the note.
      assert.equal((await call('PUT', { ...result, mark: 'evaluated', note: '  too broad  ' })).status, 200);
      assert.equal((await call('PUT', { ...result, mark: 'evaluated' })).status, 200);
      assert.equal((await call('PUT', { ...result, last: '2026-11-25', mark: 'evaluated', note: 'ok' })).status, 200);
      const marks = (await call('GET')).data.marks!;
      assert.deepEqual(
        marks.map((m) => [m.repo, m.file, m.last, m.mark, m.note]),
        [
          ['alpha', 'docs/audits/2026-12-02.md', '2026-11-25', 'evaluated', 'ok'],
          ['alpha', 'docs/audits/2026-12-02.md', '2026-12-02', 'evaluated', ''],
        ],
      );
      for (const bad of [
        { ...result, mark: 'maybe' },
        { ...result, mark: 'accepted' },
        { ...result, mark: 'declined' },
        { ...result, mark: 'evaluated', measure: 'findings' },
        { ...result, mark: 'evaluated', skill: 'tidy-records' },
        { ...result, repo: '../x', mark: 'evaluated' },
        { ...result, file: '/etc/passwd', mark: 'evaluated' },
        { ...result, file: 'docs/../x.md', mark: 'evaluated' },
        { ...result, last: 'soon', mark: 'evaluated' },
        { ...result, mark: 'evaluated', note: 'x'.repeat(501) },
        { ...result, mark: 'evaluated', extra: true },
      ])
        assert.equal((await call('PUT', bad)).status, 400, JSON.stringify(bad).slice(0, 80));
      for (const [bad, said] of [
        [{ ...result, mark: 'accepted' }, /per finding/],
        [{ ...result, mark: 'evaluated', measure: 'findings' }, /accepted finding/],
      ] as const)
        assert.match(String((await call('PUT', bad)).data.error), said);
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
    // F-166-T36: a mark from before (accepted or declined) counts as evaluated, as a new one does.
    const marks = [
      { repo: 'alpha', file: 'docs/audits/2026-12-02.md', last: '2026-12-02', mark: 'accepted' as const, note: '' },
      // a mark for an older run of the token review: its newer run is to check again
      { repo: 'alpha', file: 'docs/reviews/token.md', last: '2026-11-01', mark: 'declined' as const, note: '' },
    ];
    assert.equal(resultsToCheck(projects, marks), 2);
    assert.equal(
      resultsToCheck(projects, [
        { repo: 'alpha', file: 'docs/reviews/token.md', last: '2026-12-01', mark: 'evaluated' as const, note: '' },
      ]),
      2,
    );
    assert.equal(resultsToCheck(projects, []), 3);
  });
});

describe('F-166-T36 marks from before the change', () => {
  // As F-166-T10 and F-166-T12 wrote them: no measure columns, then an accepted row with a measure, a declined row.
  const before = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE workshop_review_marks(repo TEXT NOT NULL, file TEXT NOT NULL, last TEXT NOT NULL, ' +
        'mark TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(repo, file, last))',
    );
    new ReviewMarkStore(db);
    db.prepare('INSERT INTO workshop_review_marks VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(
      'alpha',
      'docs/audits/2026-11-25.md',
      '2026-11-25',
      'accepted',
      'adopt it',
      '2026-11-26T00:00:00Z',
      'findings',
      '',
    );
    db.prepare('INSERT INTO workshop_review_marks VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(
      'alpha',
      'docs/audits/2026-11-18.md',
      '2026-11-18',
      'declined',
      '',
      '2026-11-19T00:00:00Z',
      '',
      '',
    );
    return db;
  };

  it('reads an old accepted or declined mark as evaluated, and keeps every row as it was', () => {
    const db = before();
    const marks = new ReviewMarkStore(db).list();
    assert.deepEqual(
      marks.map((m) => [m.last, m.mark, m.note, m.measure]),
      [
        ['2026-11-18', 'declined', '', ''],
        ['2026-11-25', 'accepted', 'adopt it', 'findings'],
      ],
    );
    for (const r of marks) assert.ok(markOf(marks, 'alpha', { last: r.last, result: r.file }), r.last);
  });

  it('marking an old measured result as evaluated keeps its measure, so its effect still shows', () => {
    const db = before();
    const store = new ReviewMarkStore(db);
    store.save({ repo: 'alpha', file: 'docs/audits/2026-11-25.md', last: '2026-11-25', mark: 'evaluated', note: 'ok' });
    const m = store.list().find((x) => x.last === '2026-11-25')!;
    assert.deepEqual([m.mark, m.note, m.measure, m.skill], ['evaluated', 'ok', 'findings', '']);
    const run = (date: string, openFindings: number) => ({
      date,
      result: `docs/audits/${date}.md`,
      skills: null,
      openFindings,
    });
    assert.deepEqual(adoptionEffect([run('2026-11-25', 4), run('2026-12-02', 1)], m), {
      state: 'worked',
      before: 4,
      after: 1,
    });
  });

  it('adds the measure columns once: a second store on the same database changes nothing', () => {
    const db = before();
    new ReviewMarkStore(db);
    const columns = (db.prepare('PRAGMA table_info(workshop_review_marks)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    assert.deepEqual(
      columns.filter((c) => c === 'measure' || c === 'skill'),
      ['measure', 'skill'],
    );
  });
});
