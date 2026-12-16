// F-202-T01: the Gauntlet page's data: packs with their case counts, the evaluated models and a pack-by-model results
// matrix from evals/gauntlet/ledger.json and the pack files. A model with no run is not evaluated, never zero.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gauntletResults, readGauntletResults, LEDGER_URL } from '../src/gauntlet-results.ts';
import { gauntletView } from '../src/gauntlet-view.ts';

const P1 = 'a'.repeat(64);
const P2 = 'b'.repeat(64);
const P3 = 'c'.repeat(64);
const entry = (
  pack: string,
  c: string,
  profileHash: string | null,
  status: string,
  finished: string,
  report = 'r',
) => ({
  pack,
  packVersion: '1.0.0',
  case: c,
  profileHash,
  status,
  finished,
  reportHash: report.padEnd(64, '0'),
});

const ledger = {
  schemaVersion: 2,
  entries: [
    entry('kite-pack', 'one', P1, 'failed', '2026-12-01T08:00:00.000Z', 'old'),
    entry('kite-pack', 'one', P1, 'passed', '2026-12-02T08:00:00.000Z', 'new'),
    entry('kite-pack', 'two', P1, 'failed', '2026-12-01T09:00:00.000Z'),
    entry('kite-pack', 'one', P3, 'passed', '2026-12-03T08:00:00.000Z', 'unk'),
    entry('paper-pack', 'x', P2, 'passed', '2026-12-04T08:00:00.000Z'),
    entry('paper-pack', 'y', P2, 'error', '2026-12-04T09:00:00.000Z'),
    entry('flows', 'f1', null, 'passed', '2026-12-05T08:00:00.000Z'),
    { pack: 7, case: 'bad' },
  ],
};
const packFiles = [
  { id: 'kite-pack', version: '1.2.0', cases: [{ id: 'one' }, { id: 'two' }, { id: 'three' }] },
  { id: 'unrun-pack', version: '1.0.0', cases: [{ id: 'z' }] },
  { id: 'broken' },
];
const profiles = new Map([
  [P1, 'model-a:7b'],
  [P2, 'model-b:3b'],
]);

test('packs: every pack in the ledger or a pack file, with its case count and where it comes from', () => {
  const r = gauntletResults(ledger, packFiles, profiles);
  assert.deepEqual(
    r.packs.map((p) => [p.id, p.cases, p.inNerv]),
    [
      ['flows', 1, false],
      ['kite-pack', 3, true],
      ['paper-pack', 2, false],
      ['unrun-pack', 1, true],
    ],
  );
  assert.equal(r.packs.find((p) => p.id === 'kite-pack')?.version, '1.2.0');
});

test('models: profile models by name, an unknown profile by its hash, system cases without a model', () => {
  const r = gauntletResults(ledger, packFiles, profiles);
  assert.deepEqual(
    r.models.map((m) => [m.id, m.kind]),
    [
      ['model-a:7b', 'model'],
      ['model-b:3b', 'model'],
      [`profile:${P3.slice(0, 8)}`, 'profile'],
      ['system', 'system'],
    ],
  );
});

test('results: the newest graded run of each case; score, date and evidence per pack and model', () => {
  const r = gauntletResults(ledger, packFiles, profiles);
  const a = r.cell('kite-pack', 'model-a:7b');
  assert.deepEqual(a, {
    passed: 1,
    total: 2,
    score: 0.5,
    date: '2026-12-02T08:00:00.000Z',
    evidence: 'new'.padEnd(64, '0'),
  });
  // An error is not graded: it covers nothing, as in the ledger rules.
  assert.equal(r.cell('paper-pack', 'model-b:3b')?.total, 1);
  assert.equal(r.cell('flows', 'system')?.score, 1);
});

test('a model with no run on a pack is not evaluated (null), never a zero score', () => {
  const r = gauntletResults(ledger, packFiles, profiles);
  assert.equal(r.cell('paper-pack', 'model-a:7b'), null);
  assert.equal(r.cell('unrun-pack', 'model-b:3b'), null);
  assert.deepEqual(r.toJSON().rows.find((row) => row.pack === 'unrun-pack')?.results, {});
});

test('a missing or malformed ledger gives the packs and no results', () => {
  assert.deepEqual(gauntletResults(null, packFiles, profiles).models, []);
  assert.equal(gauntletResults({ entries: 'x' }, [], profiles).packs.length, 0);
});

test("the repository's own ledger and pack files read: NERV's packs with their cases, the ledger link", () => {
  const r = readGauntletResults();
  const planner = r.packs.find((p) => p.id === 'nerv-planner');
  assert.ok(planner && planner.inNerv && planner.cases > 0);
  assert.ok(r.models.length > 0);
  assert.match(LEDGER_URL, /^https:\/\/github\.com\/voidbrain\/nerv\/blob\/main\/evals\/gauntlet\/ledger\.json$/);
});

test('the page tables: packs with cases, models by name, a score link per run and "not evaluated" otherwise', () => {
  const data = gauntletResults(ledger, packFiles, profiles).toJSON();
  const en = gauntletView(data, 'en', new Date('2026-12-15T12:00:00Z'));
  assert.deepEqual(
    en.models.map((m) => m.label),
    ['model-a:7b', 'model-b:3b', `unknown profile ${P3.slice(0, 8)}`, 'NERV system (no model)'],
  );
  const kite = en.resultRows.find((r) => r.id === 'kite-pack')!;
  assert.deepEqual(kite.cells['model-a:7b'], {
    kind: 'link',
    label: '50% (1/2) · 2 Dec',
    href: LEDGER_URL,
    external: true,
  });
  assert.equal(kite.cells['model-b:3b'], 'not evaluated');
  assert.equal(en.packRows.find((r) => r.id === 'unrun-pack')?.cells.cases, '1');
  const it = gauntletView(data, 'it', new Date('2026-12-15T12:00:00Z'));
  assert.equal(it.resultRows.find((r) => r.id === 'unrun-pack')?.cells['model-a:7b'], 'non valutato');
  assert.equal(it.packColumns[0].label, 'Pacchetto');
});
