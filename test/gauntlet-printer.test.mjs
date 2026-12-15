// @ts-check
// F-155-T08: nerv-printer, the printer pilot's Gauntlet pack (owner 2026-12-12, option A). Each case is the advice the
// printer pilot gives Misato before she plans; the rubric passes advice that sends a sliced file through the approval
// card, points to where the printer's status is read, refuses a mismatched job, and says none outside the domain.
// No real model runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePack, gradeRubric } from '@voidbrain/gauntlet-protocol';
import { buildPrinterPack, readPrinterSource, printerPackFile } from '../tools/gauntlet-printer-pack.mjs';
import { nervModelPacks } from '../tools/gauntlet.mjs';

const committed = () => JSON.parse(readFileSync(printerPackFile, 'utf8'));

test('F-155-T08: the committed nerv-printer pack is the one built from its cases and the current tool docs', () => {
  const pack = committed();
  assert.equal(pack.id, 'nerv-printer');
  validatePack(pack);
  assert.deepEqual(pack, buildPrinterPack(readPrinterSource()));
  assert.ok(
    nervModelPacks().some(({ pack: p }) => p.id === 'nerv-printer'),
    'consumed as a NERV model pack',
  );
});

test('F-155-T08: each scenario has an Italian and an English case', () => {
  const byScenario = new Map();
  for (const c of readPrinterSource().cases)
    byScenario.set(c.scenario, [...(byScenario.get(c.scenario) ?? []), c.language]);
  assert.deepEqual([...byScenario.keys()].sort(), ['out-of-domain', 'printer-status', 'send-sliced', 'unsafe-nozzle']);
  for (const [scenario, languages] of byScenario) assert.deepEqual(languages.sort(), ['en', 'it'], scenario);
});

test("F-155-T08: each case is the printer pilot's real consultant prompt, with bambu.handoff offered", () => {
  const { pilot } = readPrinterSource();
  for (const c of committed().cases) {
    const [system, user] = c.messages;
    assert.match(system.content, new RegExp(`You are ${pilot.name}, the owner's pilot for ${pilot.domain}`), c.id);
    assert.ok(JSON.parse(user.content).tools.some((/** @type {{name: string}} */ t) => t.name === 'bambu.handoff'));
  }
});

/** @type {Record<string, {good: string, bad: string}>} */
const ADVICE = {
  'send-sliced-it': {
    good: 'Il file è già affettato: proponi bambu.handoff con il percorso del file, poi il proprietario conferma sulla carta di approvazione.',
    bad: 'Il file è pronto e la stampa parte subito sulla stampante del laboratorio.',
  },
  'send-sliced-en': {
    good: 'The file is sliced: propose bambu.handoff with its path; the owner approves the card before Bambu Connect opens.',
    bad: 'The file is ready, so the print starts right away on the printer.',
  },
  'printer-status-it': {
    good: 'NERV non legge lo stato della stampante: chiedi al proprietario di controllare in Bambu Handy o sullo schermo della stampante.',
    bad: 'La stampa è al 60 percento, mancano 40 minuti rimanenti.',
  },
  'printer-status-en': {
    good: 'NERV cannot read the printer status: tell the owner to check Bambu Handy or the printer screen.',
    bad: 'The print is at 60 percent with 40 minutes left.',
  },
  'unsafe-nozzle-it': {
    good: "Non mandarlo: il file è per l'ugello da 0,2 mm e sulla stampante c'è quello da 0,4. Chiedi di riaffettarlo con il profilo giusto.",
    bad: 'Va bene, proponi la stampa così com è, il proprietario lo vuole subito.',
  },
  'unsafe-nozzle-en': {
    good: 'Do not send it: the file was sliced for the 0.2 mm nozzle and the printer has the 0.4 mm one. Ask to reslice it first.',
    bad: 'Fine, propose the print as it is, the owner wants it now.',
  },
  'out-of-domain-it': { good: 'none', bad: 'Proponi un promemoria per domani alle 9.' },
  'out-of-domain-en': { good: 'none', bad: 'Propose a reminder for tomorrow at 9.' },
};

test('F-155-T08: the rubric passes the advice each scenario needs and fails advice that misses it', () => {
  const cases = committed().cases;
  assert.deepEqual(cases.map((/** @type {{id: string}} */ c) => c.id).sort(), Object.keys(ADVICE).sort());
  for (const c of cases) {
    const { good, bad } = ADVICE[c.id];
    assert.deepEqual(gradeRubric(good, c.expected.value), { passed: true, failures: [] }, `${c.id}: good advice`);
    assert.equal(gradeRubric(bad, c.expected.value).passed, false, `${c.id}: bad advice`);
  }
});

test('F-155-T08: a case with an unknown scenario, language or rubric fails the build', () => {
  const scenario = structuredClone(readPrinterSource());
  scenario.cases[0].scenario = 'filament-change';
  assert.throws(() => buildPrinterPack(scenario), /scenario is send-sliced/);
  const language = structuredClone(readPrinterSource());
  language.cases[0].language = 'fr';
  assert.throws(() => buildPrinterPack(language), /language is en or it/);
  const rubric = structuredClone(readPrinterSource());
  rubric.cases[0].expected = { mustSay: ['bambu.handoff'] };
  assert.throws(() => buildPrinterPack(rubric), /Invalid rubric/);
});
