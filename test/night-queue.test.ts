// F-170-T15: a night queue (one of NERV's numbered queues marked night, owner 2026-12-13): a model from its runner's
// list, From and To hours, and drafts packed into the first night with room. Invented data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nightAfter, nightAt, nightLength, packNights, parseNightQueue } from '../src/night-queue.ts';

// Local times, so the test reads the same in every time zone.
const at = (day: number, hour: number, minute = 0) => new Date(2030, 0, day, hour, minute).getTime();

test('F-170-T15: a night queue takes a model from its runner list and From/To times, 23:00 to 05:00 by default', () => {
  assert.deepEqual(parseNightQueue(3, { runner: 'claude' }), {
    queue: 3,
    runner: 'claude',
    model: 'default',
    from: '23:00',
    to: '05:00',
  });
  assert.deepEqual(parseNightQueue(2, { runner: 'codex', model: 'gpt-6-luna', from: '22:30', to: '06:00' }), {
    queue: 2,
    runner: 'codex',
    model: 'gpt-6-luna',
    from: '22:30',
    to: '06:00',
  });
  for (const [bad, why] of [
    [null, /takes runner, model, from and to/],
    [{ runner: 'claude', hours: 6 }, /takes runner, model, from and to/],
    [{ runner: 'robot' }, /runner is one of/],
    [{ runner: 'claude', model: 'free text model' }, /model is one of claude's/],
    [{ runner: 'codex', model: 'gemini-4-neon-medium' }, /model is one of codex's/],
    [{ runner: 'claude', from: '25:00' }, /HH:MM/],
    [{ runner: 'claude', to: '5:00' }, /HH:MM/],
    [{ runner: 'claude', from: '23:00', to: '23:00' }, /another time/],
  ] as const)
    assert.throws(() => parseNightQueue(1, bad), why);
});

test('F-170-T15: a night ends the next morning; the running night and the next one not started', () => {
  assert.equal(nightLength({ from: '23:00', to: '05:00' }), 6);
  assert.equal(nightLength({ from: '01:00', to: '04:30' }), 3.5);
  const n = { from: '23:00', to: '05:00' };
  // 21:00: tonight is next. 03:00: last night is still running, and the next not started is tonight.
  assert.equal(nightAt(n, at(7, 21)), at(7, 23));
  assert.equal(nightAt(n, at(8, 3)), at(7, 23));
  assert.equal(nightAfter(n, at(8, 3)), at(8, 23));
  assert.equal(nightAt(n, at(8, 6)), at(8, 23));
  assert.equal(nightAfter(n, at(7, 23, 30)), at(8, 23));
});

test('F-170-T15: small steps share a night until it is full; the next goes to the next night with room', () => {
  const n = { from: '23:00', to: '03:00' };
  const placed = packNights(
    [
      { id: 'alpha:A', hours: 1.5 },
      { id: 'alpha:B', hours: 2 },
      { id: 'alpha:C', hours: 1 },
      { id: 'alpha:D', hours: 0.5 },
      { id: 'alpha:E', hours: 9 },
      { id: 'alpha:F', hours: null },
    ],
    n,
    at(7, 23),
  );
  assert.deepEqual(
    placed.map((p) => [p.step, new Date(p.night).getDate(), (p.start - p.night) / 3_600_000]),
    [
      ['alpha:A', 7, 0],
      ['alpha:B', 7, 1.5],
      // C does not fit the half hour left: the next night; D fits that half hour.
      ['alpha:C', 8, 0],
      ['alpha:D', 7, 3.5],
      // Longer than a night: an empty night of its own.
      ['alpha:E', 9, 0],
      // Unknown hours take no room.
      ['alpha:F', 7, 4],
    ],
  );
});

test('F-170-T15: on a daylight-saving night the night still ends at its To on the wall clock', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/Rome';
  try {
    const n = { from: '23:00', to: '05:00' };
    // Clocks go back on 27 October 2030 at 03:00: at 04:30 the night begun on the 26th still runs.
    assert.equal(nightAt(n, new Date(2030, 9, 27, 4, 30).getTime()), new Date(2030, 9, 26, 23).getTime());
    // Clocks go forward on 31 March 2030 at 02:00: at 05:30 that night has ended.
    assert.equal(nightAt(n, new Date(2030, 2, 31, 5, 30).getTime()), new Date(2030, 2, 31, 23).getTime());
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
