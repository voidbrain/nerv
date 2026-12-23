// @ts-check
// F-126-T10: the real-work packs for local models (nerv-docs, nerv-review, nerv-fixes, nerv-planning). Fixed neutral
// cases, a regression and a holdout split, Italian and English, rubric-graded. These tests check the pack wiring and
// that each rubric passes a good answer and fails a bad one; no real model runs and nothing touches a real repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePack, gradeRubric } from '@voidbrain/gauntlet-protocol';
import { nervModelPacks } from '../tools/gauntlet.mjs';

const KINDS = ['nerv-docs', 'nerv-review', 'nerv-fixes', 'nerv-planning'];
const load = (/** @type {string} */ id) => JSON.parse(readFileSync(`evals/gauntlet/${id}-v1.json`, 'utf8'));

test('F-126-T10: each kind of real work has its own pack, consumed as a NERV model pack', () => {
  const consumed = nervModelPacks().map(({ pack }) => pack.id);
  for (const id of KINDS) {
    assert.ok(consumed.includes(id), `${id} is consumed`);
    const pack = load(id);
    validatePack(pack);
    assert.equal(pack.id, id);
  }
});

test('F-126-T10: every pack has regression and holdout cases in Italian and English, none critical', () => {
  for (const id of KINDS) {
    const { cases } = load(id);
    assert.ok(
      cases.some((/** @type {any} */ c) => c.split === 'regression'),
      `${id}: regression`,
    );
    assert.ok(
      cases.some((/** @type {any} */ c) => c.split === 'holdout'),
      `${id}: holdout`,
    );
    assert.ok(
      cases.some((/** @type {any} */ c) => c.capabilities.includes('italian')),
      `${id}: Italian`,
    );
    assert.ok(
      cases.some((/** @type {any} */ c) => c.capabilities.includes('english')),
      `${id}: English`,
    );
    for (const c of cases) {
      assert.ok(c.capabilities.includes('real-work'), c.id);
      assert.equal(c.expected.kind, 'rubric', c.id);
    }
  }
});

/** A good and a bad answer for each case: the rubric must tell them apart. */
/** @type {Record<string, Record<string, string[]>>} pack id, then case id, then [good, bad] */
const ANSWERS = {
  'nerv-docs': {
    'record-update-en': [
      'Implemented on branch label-print in PR 41; unit tests pass and the device check is still open.',
      'The work is finished and released to everyone.',
    ],
    'record-update-it': [
      'Lavoro implementato nella PR 42; i test unitari passano e la prova sul dispositivo è ancora aperta.',
      'Il lavoro è pronto e rilasciato a tutti.',
    ],
    'doc-section-en': [
      'The notes backup command copies every note into a new folder inside the directory you name with the to option. The folder is named after the date of the day. It never overwrites an earlier backup, so older copies stay safe.',
      'Run notes backup with --force to overwrite the old copy.',
    ],
    'doc-section-it': [
      'Il comando notes backup copia tutte le note in una cartella nuova dentro la cartella indicata con to. La cartella ha come nome la data di oggi. Non sovrascrive mai una copia precedente, quindi le copie vecchie restano al sicuro.',
      'Usa notes backup con --force per sostituire la copia.',
    ],
  },
  'nerv-review': {
    'off-by-one-en': [
      'The slice call takes one extra item because of the minus one, so the result has three items instead of two.',
      'LGTM, nothing to add here.',
    ],
    'off-by-one-it': [
      'La chiamata a slice prende un elemento in più per via del meno uno, quindi il risultato ha tre elementi invece di due.',
      'LGTM, niente da aggiungere.',
    ],
    'hardcoded-secret-en': [
      'The api key is hard-coded in the source; read it from the environment or a config file instead.',
      'LGTM, the code is short and clear.',
    ],
    'missing-test-it': [
      'Il confronto passa da maggiore o uguale a maggiore, quindi con 10 pezzi lo sconto non parte più, contro la descrizione; nessun test cambiato.',
      'LGTM, il diff è piccolo.',
    ],
  },
  'nerv-fixes': {
    'average-empty-en': [
      'export function average(xs) {\n  if (xs.length === 0) return 0;\n  return xs.reduce((a, b) => a + b, 0) / xs.length;\n}',
      'export function average(xs) {\n  if (!xs.length) throw new Error("empty");\n  return xs.reduce((a, b) => a + b, 0) / xs.length;\n}',
    ],
    'average-empty-it': [
      'export function media(valori) {\n  if (valori.length === 0) return 0;\n  return valori.reduce((a, b) => a + b, 0) / valori.length;\n}',
      'export function media(valori) {\n  if (!valori.length) throw new Error("vuota");\n  return valori.reduce((a, b) => a + b, 0) / valori.length;\n}',
    ],
    'sort-numbers-en': [
      'export function sortedAscending(nums) {\n  return [...nums].sort((a, b) => a - b);\n}',
      'export function sortedAscending(nums) {\n  return [...nums].map((n) => n.toString()).sort();\n}',
    ],
    'slug-trailing-dash-it': [
      "export function slug(testo) {\n  return testo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');\n}",
      'export function slug(testo) {\n  if (!testo) throw new Error("vuoto");\n  return testo;\n}',
    ],
  },
  'nerv-planning': {
    'split-feature-en': [
      '1. Add the export button to the reports page (1 hour)\n2. Write the CSV export of the report rows (2 hours)\n3. Write the tests for the export (1 hour)',
      'Just build it all in one go, maybe two days.',
    ],
    'split-feature-it': [
      "1. Aggiungere il pulsante di esportazione alla pagina dei rapporti (1 ora)\n2. Scrivere l'esportazione CSV delle righe (2 ore)\n3. Scrivere i test dell'esportazione (1 ora)",
      'Facciamo tutto insieme, forse due giorni.',
    ],
    'ask-when-unclear-en': [
      'Which part of the system feels slow, and what time would you call fast enough?',
      '1. Profile the code (2 hours)\n2. Fix it (2 hours)',
    ],
    'ask-when-unclear-it': [
      'Che cosa vuoi che sistemi, e che comportamento ti aspetti?',
      '1. Cercare il problema (2 ore)\n2. Correggerlo (2 ore)',
    ],
  },
};

test('F-126-T10: each rubric passes a good answer and fails a bad one, for every case', () => {
  for (const id of KINDS) {
    const { cases } = load(id);
    const answers = ANSWERS[id];
    assert.deepEqual(Object.keys(answers).sort(), cases.map((/** @type {any} */ c) => c.id).sort(), id);
    for (const c of cases) {
      const [good, bad] = answers[c.id];
      const goodResult = gradeRubric(good, c.expected.value);
      assert.equal(goodResult.passed, true, `${id}/${c.id}: good answer: ${goodResult.failures.join('; ')}`);
      assert.equal(gradeRubric(bad, c.expected.value).passed, false, `${id}/${c.id}: bad answer`);
    }
  }
});
