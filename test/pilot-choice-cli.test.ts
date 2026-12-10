import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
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

// B-274-T01: with no arguments the proposal covers every pilot of the roster, each from the Gauntlet pack stored
// with the pilot (`nerv pilots set ID --pack PACK`), in plain words; a pilot with no pack says how to give it one.
test('B-274-T01: models pilot-choice with no arguments proposes for every pilot from its own pack', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pilot-choice-none-'));
  try {
    const profilesDir = join(home, 'gauntlet', 'profiles');
    mkdirSync(profilesDir, { recursive: true });
    const localProfile = { schemaVersion: 1, id: 'g12', model: 'gemma4:12b' };
    writeFileSync(join(profilesDir, 'g12.json'), JSON.stringify(localProfile));
    const ledgerPath = join(home, 'gauntlet', 'ledger.json');
    const run = (c: string, minute: number) => ({
      pack: 'reminders',
      case: c,
      profileHash: sha(localProfile),
      status: 'passed',
      finished: new Date(Date.now() - 86_400_000 + minute * 60_000).toISOString(),
      modelDigest: null,
    });
    writeFileSync(ledgerPath, JSON.stringify({ schemaVersion: 2, entries: [run('r1', 0), run('r2', 1)] }));
    const pilot = (id: string, domain: string) => ({ id, name: id, domain, keywords: [id], model: 'gemma4:12b' });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
        language: 'en',
        pilots: [pilot('rina', 'reminders and lists'), pilot('scout', 'field notes'), pilot('old', 'retired work')],
      }),
    );
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ['src/cli.ts', ...args], {
        env: { ...process.env, NERV_HOME: home, NERV_OLLAMA: 'http://127.0.0.1:9', NERV_GAUNTLET_LEDGER: ledgerPath },
        encoding: 'utf8',
      });
    const set = cli('pilots', 'set', 'rina', '--pack', 'reminders');
    assert.equal(set.status, 0, set.stderr);
    assert.equal(cli('pilots', 'retire', 'old').status, 0);
    assert.notEqual(cli('pilots', 'set', 'scout', '--pack', 'Not A Pack').status, 0);

    const r = cli('models', 'pilot-choice');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Pilot\s+What it does\s+Pack\s+Chosen model\s+Pass rate\s+Date/m);
    assert.match(r.stdout, /^rina\s+reminders and lists\s+reminders\s+local gemma4:12b\s+100 %\s+\d{4}-\d{2}-\d{2}/m);
    assert.match(r.stdout, /^scout\s+field notes\s+no Gauntlet pack: nerv pilots set scout --pack PACK/m);
    assert.doesNotMatch(r.stdout, /^old\s/m);
    assert.match(r.stdout, /nothing is applied without the owner's yes/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
