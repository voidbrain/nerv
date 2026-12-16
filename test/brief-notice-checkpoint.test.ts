// B-401 (found by the F-159-T07 design review, 2026-12-14): Runtime.notice writes an owner notice through inbox.brief
// with no day, stored as kind brief; the daily brief's checkpoint must not count it, or the day's brief is taken as sent
// and its since-window starts at the notice. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { briefDue, localClock } from '../src/brief.ts';
import { Store } from '../src/store.ts';

const ZONE = 'Europe/Rome';
const AT = '18:00';

describe('B-401 an owner notice before brief time leaves the daily brief due', () => {
  it('keeps the brief due and its since-window at the last daily brief', () => {
    const store = new Store(':memory:');
    try {
      // Yesterday's daily brief, at 18:00 in Rome.
      const daily = store.addBrief('Invented daily brief', new Date('2030-01-02T17:00:00Z'), '2030-01-02');
      // Today at 10:00 a notice, as Runtime.notice writes it: inbox.brief with no day.
      store.addBrief('Invented update notice', new Date('2030-01-03T09:00:00Z'));
      const last = store.lastBrief();
      assert.equal(last, daily.created, 'the since-window starts at the last daily brief');
      const lastSent = last ? localClock(new Date(last), ZONE).date : undefined;
      assert.equal(briefDue(new Date('2030-01-03T17:00:00Z'), ZONE, AT, lastSent), '2030-01-03', 'the brief is due');
    } finally {
      store.close();
    }
  });

  // B-401-T02: the dashboard's latest brief is the daily brief too, not a later notice. Committed failing first: it
  // skipped watch and session-limit notices only, so a Runtime.notice showed as the brief.
  it("shows the daily brief, not a later notice, as the dashboard's latest brief", () => {
    const store = new Store(':memory:');
    try {
      store.addBrief('Invented daily brief', new Date('2030-01-02T17:00:00Z'), '2030-01-02');
      store.addBrief('Invented update notice', new Date('2030-01-03T09:00:00Z'));
      const { brief } = store.dashboardHistory('2030-01-01T00:00:00Z') as { brief: { message: string } | null };
      assert.equal(brief?.message, 'Invented daily brief');
    } finally {
      store.close();
    }
  });
});
