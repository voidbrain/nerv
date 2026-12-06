// F-166-T12: did adoption work? An accepted review result names what it should change and how it is measured (findings
// still open, a skill used, tokens per session); the next run of that review is compared with it: worked, no change or
// worse, with the numbers. The runs come from the coordinator's project_health (coordinator:F-033-T32: date, result,
// skills, openFindings; never tokens). The mark's measure goes through the HTTP API into SQLite. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adoptionEffect } from '../src/review-marks.ts';
import { readHealthAnswer } from '../src/workshop-health.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

const run = (date: string, openFindings: number | null, skills: string[] | null = null) => ({
  date,
  result: `docs/audits/${date}.md`,
  skills,
  openFindings,
});
const mark = (measure: string, skill = '') => ({
  repo: 'alpha',
  file: 'docs/audits/2026-11-25.md',
  last: '2026-11-25',
  mark: 'accepted' as const,
  note: '',
  measure: measure as 'findings',
  skill,
});

describe('F-166-T12 did adoption work', () => {
  it('reads each review run from project_health, and none when the index sends none', () => {
    const answer = (runs: unknown) => ({
      version: 1,
      projects: [
        {
          repo: 'alpha',
          harnessVersion: null,
          lastAudit: null,
          reviews: [{ kind: 'audit', last: '2026-12-02', days: 7, due: null, overdue: false, runs }],
        },
      ],
    });
    const [p] = readHealthAnswer(answer([run('2026-11-25', 4, ['tidy-records']), run('2026-12-02', null)])).projects;
    assert.deepEqual(p!.reviews[0]!.runs, [run('2026-11-25', 4, ['tidy-records']), run('2026-12-02', null)]);
    assert.equal(readHealthAnswer(answer(undefined)).projects[0]!.reviews[0]!.runs, undefined);
    assert.throws(() => readHealthAnswer(answer([{ ...run('2026-11-25', 4), openFindings: -1 }])), /malformed run/);
    assert.throws(() => readHealthAnswer(answer([{ ...run('2026-11-25', 4), date: 'soon' }])), /malformed run/);
  });

  it('findings still open: fewer worked, as many no change, more worse, with the numbers', () => {
    const runs = (after: number | null) => [run('2026-11-18', 9), run('2026-11-25', 4), run('2026-12-02', after)];
    assert.deepEqual(adoptionEffect(runs(1), mark('findings')), { state: 'worked', before: 4, after: 1 });
    assert.deepEqual(adoptionEffect(runs(4), mark('findings')), { state: 'no change', before: 4, after: 4 });
    assert.deepEqual(adoptionEffect(runs(6), mark('findings')), { state: 'worse', before: 4, after: 6 });
    assert.deepEqual(adoptionEffect(runs(null), mark('findings')), { state: 'not measured', why: 'findings' });
  });

  it('a skill used: worked when the next run used it, no change when it did not', () => {
    const runs = (skills: string[] | null) => [run('2026-11-25', 4, []), run('2026-12-02', 4, skills)];
    assert.deepEqual(adoptionEffect(runs(['tidy-records']), mark('skill', 'tidy-records')), {
      state: 'worked',
      before: 0,
      after: 1,
    });
    assert.deepEqual(adoptionEffect(runs(['other']), mark('skill', 'tidy-records')), {
      state: 'no change',
      before: 0,
      after: 0,
    });
    assert.deepEqual(adoptionEffect(runs(null), mark('skill', 'tidy-records')), {
      state: 'not measured',
      why: 'skills',
    });
  });

  it('waits for the next run; tokens are not measured yet; no measure, nothing to show', () => {
    assert.deepEqual(adoptionEffect([run('2026-11-25', 4)], mark('findings')), { state: 'waiting' });
    assert.deepEqual(adoptionEffect([run('2026-11-25', 4), run('2026-12-02', 1)], mark('tokens')), {
      state: 'not measured',
      why: 'tokens',
    });
    assert.equal(adoptionEffect([run('2026-11-25', 4), run('2026-12-02', 1)], mark('')), null);
    assert.equal(adoptionEffect([run('2026-11-25', 4)], { ...mark('findings'), mark: 'declined' }), null);
    assert.equal(adoptionEffect(undefined, mark('findings')), null);
  });

  it('an accepted mark keeps its measure through the HTTP API; a measure is refused on a decline or unknown', async () => {
    const store = new Store(':memory:');
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown) => {
      const res = await fetch(origin + '/api/live-index/review-marks', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as { marks?: Record<string, unknown>[] } };
    };
    const result = { repo: 'alpha', file: 'docs/audits/2026-11-25.md', last: '2026-11-25' };
    try {
      assert.equal(
        (await call('PUT', { ...result, mark: 'accepted', measure: 'skill', skill: 'tidy-records' })).status,
        200,
      );
      assert.deepEqual(
        (await call('GET')).data.marks!.map((m) => [m.mark, m.measure, m.skill]),
        [['accepted', 'skill', 'tidy-records']],
      );
      assert.equal((await call('PUT', { ...result, mark: 'accepted' })).status, 200);
      assert.deepEqual(
        (await call('GET')).data.marks!.map((m) => [m.measure, m.skill]),
        [['', '']],
      );
      for (const bad of [
        { ...result, mark: 'declined', measure: 'findings' },
        { ...result, mark: 'accepted', measure: 'mood' },
        { ...result, mark: 'accepted', measure: 'skill' },
        { ...result, mark: 'accepted', measure: 'findings', skill: 'tidy-records' },
      ])
        assert.equal((await call('PUT', bad)).status, 400, JSON.stringify(bad));
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
