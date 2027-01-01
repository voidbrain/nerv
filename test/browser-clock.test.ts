// B-664: on 1 January 2027 browser tests failed that expect "5 Dec", because a day of another year is shown with its
// year (src/dates.ts). A browser test that expects a day without its year runs on a fixed clock, or takes the year of
// its dates from today.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic';
const DAY_WITHOUT_YEAR = new RegExp(`\\b[0-3]?\\d (${MONTHS})\\b(?! \\d{4})`);
const COMMENT = /^\s*(\/\/|\*|\/\*)/;

const broken = (source: string) =>
  !/pinClock\(|getFullYear\(/.test(source) &&
  source.split('\n').some((line) => !COMMENT.test(line) && DAY_WITHOUT_YEAR.test(line));

test('B-664: a browser test that expects a day without its year does not depend on the year it runs in', () => {
  assert.ok(broken("day: '5 Dec',"));
  assert.ok(!broken("day: '5 Dec 2026',"));
  assert.ok(!broken("const CLOCK = pinClock();\nday: '5 Dec',"));
  const files = readdirSync('test').filter((f) => f.endsWith('.browser.mjs'));
  assert.ok(files.length > 100);
  assert.deepEqual(
    files.filter((f) => broken(readFileSync(`test/${f}`, 'utf8'))),
    [],
    'give these a fixed clock: pinClock of test/fixtures/clock.mjs',
  );
});
