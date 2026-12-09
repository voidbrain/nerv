import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { localParts as reminderParts } from '../src/reminder-time.ts';
import { localDay } from '../src/chronicle.ts';
import { localClock } from '../src/brief.ts';
import { announceText, localParts as updateParts } from '../src/update-scheduler.ts';

// B-177-T04: each new Intl.DateTimeFormat holds about 36 KB of ICU memory outside the V8 heap (B-177). The hot paths
// that format dates build their formatter once per locale, time zone and options, not once per call.
function constructions(run: () => void): number {
  const Original = Intl.DateTimeFormat;
  let built = 0;
  Intl.DateTimeFormat = function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
    built++;
    return new Original(...args);
  } as unknown as typeof Intl.DateTimeFormat;
  try {
    run();
  } finally {
    Intl.DateTimeFormat = Original;
  }
  return built;
}

test('B-177-T04: formatting again with the same locale and time zone builds no new Intl.DateTimeFormat', () => {
  const at = new Date('2026-03-14T10:30:00Z');
  const calls = () => {
    reminderParts(at, 'Pacific/Chatham');
    localDay(at.toISOString(), 'Pacific/Chatham');
    localClock(at, 'Pacific/Chatham');
    updateParts(at, 'Pacific/Chatham');
    announceText({ revision: 'abcdef0123', channel: 'main', applyAt: at.toISOString() }, 'Pacific/Chatham', 'it');
  };
  calls();
  assert.equal(
    constructions(() => {
      for (let i = 0; i < 50; i++) calls();
    }),
    0,
  );
});

test('B-177-T04: the hot-path modules build no formatter of their own per call', () => {
  for (const file of ['reminder-time', 'chronicle', 'brief', 'update-scheduler', 'misato', 'why'])
    assert.doesNotMatch(
      readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8'),
      /new Intl\.DateTimeFormat\(/,
      `src/${file}.ts builds an Intl.DateTimeFormat per call`,
    );
});
