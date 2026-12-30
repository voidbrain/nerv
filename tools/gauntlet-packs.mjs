// F-074, B-444-T17: Gauntlet pack loading and command settings, kept apart from tools/gauntlet.mjs so quick checks read
// the pack catalogue without importing model-evaluation tools.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { readJSON, validatePack } from '@voidbrain/gauntlet-protocol';

const root = fileURLToPath(new URL('..', import.meta.url));
export const here = (path) => resolve(root, path);
export const examples = here('node_modules/@voidbrain/gauntlet-protocol/examples');
const systemFile = 'evals/gauntlet/system-v1.json';
const consumptionFile = 'evals/gauntlet/consumption.json';
// Tests point these at temporary copies; production uses the committed files.
// B-165: a command reads these settings once, when it starts, and keeps them for its whole run: a test that changes
// the process environment while another test's command is in flight (a test the runner timed out keeps running)
// can no longer send that command's ledger write to the tracked ledger.
export const SETTINGS = [
  'NERV_GAUNTLET_LEDGER',
  'NERV_GAUNTLET_CONSUMPTION',
  'NERV_GAUNTLET_TASKS',
  'NERV_GAUNTLET_SYSTEM',
  'NERV_GAUNTLET_BROWSER_BUILD',
];
export const commandSettings = new AsyncLocalStorage();
export const setting = (name) => (commandSettings.getStore() ?? process.env)[name];
// Runs `body` with these settings instead of the process environment's, for every command it starts (tests).
export const withGauntletSettings = (settings, body) => commandSettings.run({ ...settings }, body);
export const consumptionPath = () => resolve(setting('NERV_GAUNTLET_CONSUMPTION') ?? here(consumptionFile));
const systemPath = () => resolve(setting('NERV_GAUNTLET_SYSTEM') ?? here(systemFile));

export function readSystemPackWithInputs() {
  const raw = readJSON(systemPath());
  const caseInputs = new Map();
  const cases = Array.isArray(raw?.cases)
    ? raw.cases.map((c) => {
        if (c && typeof c === 'object' && 'inputs' in c && c.inputs !== undefined) {
          if (!Array.isArray(c.inputs) || !c.inputs.length || c.inputs.some((p) => typeof p !== 'string' || !p.trim())) {
            throw Error(`Invalid inputs for system case ${c.id}`);
          }
          caseInputs.set(c.id, [...c.inputs]);
          const { inputs: _inputs, ...rest } = c;
          return rest;
        }
        return c;
      })
    : raw?.cases;
  return { pack: validatePack({ ...raw, cases }), caseInputs };
}

// Every pack the pinned release ships, unless evals/gauntlet/consumption.json excludes it with a reason. A new pack in a
// new pin is consumed without a code change; an exclusion that names no shipped pack is an error, so it cannot go stale.
export function commonPacks() {
  const config = readJSON(consumptionPath());
  const exclude = config?.exclude ?? {};
  if (config?.schemaVersion !== 1 || typeof exclude !== 'object' || Array.isArray(exclude))
    throw Error('Invalid ' + consumptionFile);
  for (const [id, reason] of Object.entries(exclude))
    if (typeof reason !== 'string' || !reason.trim()) throw Error('Exclusion of ' + id + ' needs a reason');
  const shipped = readdirSync(examples)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((file) => {
      const raw = readJSON(join(examples, file));
      return raw && typeof raw === 'object' && Array.isArray(raw.cases)
        ? [{ file, pack: validatePack(raw) }]
        : [];
    });
  for (const id of Object.keys(exclude))
    if (!shipped.some((p) => p.pack.id === id)) throw Error('Excluded pack ' + id + ' is not in the pinned release');
  return shipped.filter((p) => !Object.hasOwn(exclude, p.pack.id));
}
// F-120-T09: NERV's own model-layer packs, named by evals/gauntlet/consumption.json `nervModelPacks` (paths from the
// repository root). Like a common pack they follow the model; their prompts come from NERV's source, so a source
// change that changes a prompt changes the case hash and the case is pending again.
export function nervModelPacks() {
  const files = readJSON(consumptionPath())?.nervModelPacks ?? [];
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string' || !f.startsWith('evals/gauntlet/')))
    throw Error('Invalid nervModelPacks in ' + consumptionFile);
  return files.map((file) => ({ file, pack: validatePack(readJSON(here(file))), nerv: true }));
}
// F-120-T11 (owner decision 2026-11-26, "ok to all"): another project's pack, copied byte for byte from its tagged
// release (tag `<pack>-<version>`, e.g. grover-v1-1.3.0) into evals/gauntlet/projects/ and named by consumption.json
// `projectPacks` (file relative to that file). A pack without a matching tag, or a copy that differs from the release,
// is refused; a pack without Italian cases ("nerv and all modules will need to work with Italian") is reported, not run.
export function readProjectPacks() {
  const entries = readJSON(consumptionPath())?.projectPacks ?? [];
  if (!Array.isArray(entries)) throw Error('Invalid projectPacks in ' + consumptionFile);
  const consumed = [],
    notRun = {};
  for (const entry of entries) {
    const text = readFileSync(resolve(dirname(consumptionPath()), entry.file), 'utf8');
    const pack = validatePack(JSON.parse(text));
    if (typeof entry.tag !== 'string' || !entry.tag) throw Error('Project pack ' + entry.file + ' has no release tag');
    if (!entry.tag.startsWith(pack.id + '-') || !entry.tag.endsWith('-' + pack.version))
      throw Error(`Project pack tag ${entry.tag} does not name ${pack.id} ${pack.version}`);
    if (createHash('sha256').update(text).digest('hex') !== entry.sha256) throw Error('Project pack ' + entry.file + ' differs from its tagged release');
    if (!pack.cases.some((c) => c.capabilities?.includes('italian'))) notRun[entry.tag] = 'no Italian cases';
    else consumed.push({ file: entry.file, pack, tag: entry.tag, link: `${entry.repository}/blob/${entry.tag}/${entry.source}` });
  }
  return { consumed, notRun };
}
export const projectPacks = () => readProjectPacks().consumed;
export function systemPacks() {
  return [{ file: systemFile, pack: readSystemPackWithInputs().pack, nerv: true }];
}
