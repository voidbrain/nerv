// F-191-T04: the Landing zone's trains as the Timeline calendar's landings, at their expected merge time. Neutral
// invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calendarLandings } from '../src/calendar-landings.ts';
import { isoDay } from '../src/forecast.ts';
import type { LandingTrainView } from '../src/landing-zone.ts';

const train = (over: Partial<LandingTrainView>): LandingTrainView => ({
  repo: 'alpha',
  number: 101,
  members: [11, 12],
  checks: 'running',
  failed: [],
  landed: false,
  mergedAt: null,
  startedAt: null,
  prs: [],
  ...over,
});
const hhmm = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const START = Date.parse('2026-12-12T21:10:00Z');

describe('calendarLandings', () => {
  it('puts an open train at its start plus the measured landing time', () => {
    const [l] = calendarLandings([train({ startedAt: new Date(START).toISOString() })], () => 1.5);
    const at = START + 1.5 * 3600_000;
    assert.deepEqual(l, { id: 'alpha#101', date: isoDay(at), kind: 'train', prs: 2, at: hhmm(at), state: 'running' });
  });

  it('puts a landed train at its merge time, merged', () => {
    const [l] = calendarLandings(
      [train({ landed: true, checks: 'passed', mergedAt: new Date(START).toISOString() })],
      () => null,
    );
    assert.equal(l?.state, 'merged');
    assert.equal(l?.at, hhmm(START));
  });

  it('says a single PR, failed and waiting checks in the calendar words', () => {
    const started = new Date(START).toISOString();
    const out = calendarLandings(
      [
        train({ number: 7, members: [7], checks: 'failed', startedAt: started }),
        train({ number: null, members: [8, 9], checks: 'waiting', startedAt: started }),
      ],
      () => 1,
    );
    assert.deepEqual(
      out.map((l) => [l.id, l.kind, l.state]),
      [
        ['alpha#7', 'pr', 'failed'],
        ['alpha#lander', 'train', 'queued'],
      ],
    );
  });

  it('leaves out an open train with no start or no landing time measured', () => {
    assert.deepEqual(
      calendarLandings([train({})], () => 1),
      [],
    );
    assert.deepEqual(
      calendarLandings([train({ startedAt: new Date(START).toISOString() })], () => null),
      [],
    );
  });
});
