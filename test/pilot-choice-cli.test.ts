import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPilotChoice } from '../src/pilot-choice-cli.ts';

/**
 * F-155-T02: `nerv models pilot-choice` proposes, per pilot, the cheapest model whose fresh Gauntlet evidence
 * passes its pack — across the ledger files, the owner's price snapshots and the pilot-to-pack mapping. It prints
 * the table and applies nothing: writing a pilot's model stays the owner's yes (F-155-T05). Neutral invented data.
 */
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const price = (model: string, input: number, output: number) => ({
  route: 'cloud',
  model,
  currency: 'USD',
  source: 'https://example.test/pricing',
  asOf: '2026-11-30',
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
});

test('F-155-T02: the proposal joins ledger, prices and mapping; it never writes a pilot model', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pilot-choice-'));
  const ledgerDir = join(home, 'gauntlet');
  const profilesDir = join(ledgerDir, 'profiles');
  mkdirSync(profilesDir, { recursive: true });
  const localProfile = { schemaVersion: 1, id: 'g12', model: 'gemma4:12b' };
  writeFileSync(join(profilesDir, 'g12.json'), JSON.stringify(localProfile));
  const cloudProfile = { schemaVersion: 1, id: 'haiku', model: 'claude-haiku-5-5' };
  writeFileSync(join(profilesDir, 'haiku.json'), JSON.stringify(cloudProfile));
  const entry = (pack: string, c: string, profileHash: string, status: string, finished: string) => ({
    pack,
    case: c,
    profileHash,
    status,
    finished,
    modelDigest: null,
  });
  const ledgerPath = join(ledgerDir, 'ledger.json');
  writeFileSync(
    ledgerPath,
    JSON.stringify({
      schemaVersion: 2,
      entries: [
        entry('reminders', 'r1', sha(localProfile), 'passed', '2026-11-29T00:00:00.000Z'),
        entry('reminders', 'r2', sha(localProfile), 'passed', '2026-11-29T00:01:00.000Z'),
        entry('tool-use', 't1', sha(localProfile), 'failed', '2026-11-29T00:02:00.000Z'),
        entry('tool-use', 't2', sha(cloudProfile), 'passed', '2026-11-29T00:03:00.000Z'),
      ],
    }),
  );
  const pricesPath = join(home, 'model-prices.json');
  writeFileSync(pricesPath, JSON.stringify([price('claude-haiku-5-5', 0.1, 0.5)]));

  const { text, applied } = runPilotChoice({
    ledgerPath,
    profilesDir,
    pricesPath,
    map: 'reminders:reminders,printer:tool-use',
    threshold: '0.9',
    maxAgeDays: '30',
    now: '2026-12-02T12:00:00.000Z',
  });
  assert.equal(applied, false);
  assert.match(text, /^reminders\s+reminders\s+local gemma4:12b\s+100 %\s+2026-11-29/m);
  assert.match(text, /^printer\s+tool-use\s+cloud claude-haiku-5-5\s+100 %\s+2026-11-29/m);
  assert.match(text, /nothing is applied without the owner's yes/);
  rmSync(home, { recursive: true, force: true });
});

test('F-155-T02: a bad mapping or threshold refuses with a plain message', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pilot-choice-bad-'));
  const ledgerDir = join(home, 'gauntlet');
  mkdirSync(join(ledgerDir, 'profiles'), { recursive: true });
  const ledgerPath = join(ledgerDir, 'ledger.json');
  writeFileSync(ledgerPath, JSON.stringify({ schemaVersion: 2, entries: [] }));
  assert.throws(
    () =>
      runPilotChoice({
        ledgerPath,
        profilesDir: join(ledgerDir, 'profiles'),
        pricesPath: join(home, 'model-prices.json'),
        map: 'reminders-reminders',
        threshold: '0.9',
        maxAgeDays: '30',
        now: '2026-12-02T12:00:00.000Z',
      }),
    /pilot:pack/,
  );
  assert.throws(
    () =>
      runPilotChoice({
        ledgerPath,
        profilesDir: join(ledgerDir, 'profiles'),
        pricesPath: join(home, 'model-prices.json'),
        map: 'reminders:reminders',
        threshold: 'high',
        maxAgeDays: '30',
        now: '2026-12-02T12:00:00.000Z',
      }),
    /threshold/,
  );
  rmSync(home, { recursive: true, force: true });
});

test("F-155-T04: a previous choice file makes the proposal report stale choices for the owner's re-confirmation", () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pilot-choice-prev-'));
  const ledgerDir = join(home, 'gauntlet');
  const profilesDir = join(ledgerDir, 'profiles');
  mkdirSync(profilesDir, { recursive: true });
  const localProfile = { schemaVersion: 1, id: 'g12', model: 'gemma4:12b' };
  writeFileSync(join(profilesDir, 'g12.json'), JSON.stringify(localProfile));
  const ledgerPath = join(ledgerDir, 'ledger.json');
  writeFileSync(
    ledgerPath,
    JSON.stringify({
      schemaVersion: 2,
      entries: [
        {
          pack: 'reminders',
          case: 'r1',
          profileHash: sha(localProfile),
          status: 'passed',
          finished: '2026-11-20T00:00:00.000Z',
          modelDigest: null,
        },
        {
          pack: 'reminders',
          case: 'r2',
          profileHash: sha(localProfile),
          status: 'failed',
          finished: '2026-11-29T00:00:00.000Z',
          modelDigest: null,
        },
      ],
    }),
  );
  const previousPath = join(home, 'previous.json');
  writeFileSync(
    previousPath,
    JSON.stringify([
      {
        pilotId: 'reminders',
        pack: 'reminders',
        model: 'gemma4:12b',
        digest: 'gemma4:12b',
        newestRun: '2026-11-20T00:00:00.000Z',
        candidates: ['gemma4:12b'],
      },
    ]),
  );
  const { text } = runPilotChoice({
    ledgerPath,
    profilesDir,
    map: 'reminders:reminders',
    threshold: '0.9',
    maxAgeDays: '30',
    now: '2026-12-02T12:00:00.000Z',
    previous: previousPath,
  });
  assert.match(text, /reminders.*stale/i, 'the older choice is flagged against the newer runs');
  assert.match(text, /re-?confirm/i, 'the owner is asked to re-confirm');
  assert.equal(
    runPilotChoice({
      ledgerPath,
      profilesDir,
      map: 'reminders:reminders',
      threshold: '0.9',
      maxAgeDays: '30',
      now: '2026-12-02T12:00:00.000Z',
    }).text.includes('stale'),
    false,
    'without a previous file nothing is stale',
  );
  rmSync(home, { recursive: true, force: true });
});
