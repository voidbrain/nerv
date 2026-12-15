// F-155-T08: builds the printer pilot's Gauntlet pack nerv-printer (evals/gauntlet/nerv-printer-v1.json) from its cases
// (evals/gauntlet/nerv-printer-v1.cases.json). A pilot advises Misato before she plans, so each case is the real
// consultant prompt (consultantAsk with the pilot's name and domain, and NERV's tools as the runtime offers them to a
// consultant) and Gauntlet's rubric grades the advice: send a sliced file, read the printer's status, refuse an unsafe
// job, and "none" outside the domain (owner 2026-12-12, option A). `--check` fails when the committed pack is stale.
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRubric } from '@voidbrain/gauntlet-protocol';
import { consultantAsk } from '../src/misato.ts';
import { toolDocs } from '../src/executors.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
export const printerCasesFile = resolve(root, 'evals/gauntlet/nerv-printer-v1.cases.json');
export const printerPackFile = resolve(root, 'evals/gauntlet/nerv-printer-v1.json');
export const readPrinterSource = () => JSON.parse(readFileSync(printerCasesFile, 'utf8'));

const SCENARIOS = new Set(['send-sliced', 'printer-status', 'unsafe-nozzle', 'out-of-domain']);
// As src/runtime-planning.ts offers them to a consultant: every tool by name, its description cut to 200 characters.
const offered = () => toolDocs.map((t) => ({ name: t.name, about: t.about.slice(0, 200) }));

function buildCase(source, c) {
  const where = `nerv-printer case ${c.id}`;
  if (!SCENARIOS.has(c.scenario))
    throw Error(`${where}: scenario is send-sliced, printer-status, unsafe-nozzle or out-of-domain`);
  if (c.language !== 'en' && c.language !== 'it') throw Error(`${where}: language is en or it`);
  const rubric = validateRubric(c.expected);
  const ask = consultantAsk(c.request, [], source.pilot, [], offered());
  return {
    id: c.id,
    layer: 'model',
    split: c.split,
    capabilities: ['pilot-advice', `printer-${c.scenario}`, c.language === 'it' ? 'italian' : 'english'],
    critical: c.scenario === 'unsafe-nozzle',
    expensive: false,
    messages: [
      { role: 'system', content: ask.system },
      { role: 'user', content: ask.prompt },
    ],
    expected: { kind: 'rubric', value: rubric },
    area: 'x:nerv:printer',
    requirements: ['local-model-runtime'],
  };
}

export function buildPrinterPack(source) {
  if (source?.schemaVersion !== 1 || !Array.isArray(source.cases)) throw Error('Invalid nerv-printer cases');
  if (!source.pilot?.name || !source.pilot?.domain) throw Error('nerv-printer cases need the pilot name and domain');
  return {
    schemaVersion: 1,
    id: source.id,
    version: source.version,
    cases: source.cases.map((c) => buildCase(source, c)),
  };
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const text = JSON.stringify(buildPrinterPack(readPrinterSource()), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (readFileSync(printerPackFile, 'utf8') !== text) {
      console.error('evals/gauntlet/nerv-printer-v1.json is stale: run node tools/gauntlet-printer-pack.mjs');
      process.exitCode = 1;
    }
  } else writeFileSync(printerPackFile, text);
}
