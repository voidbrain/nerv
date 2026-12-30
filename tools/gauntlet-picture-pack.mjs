// F-142-T06: the pack nerv-picture (evals/gauntlet/nerv-picture-v1.cases.json): is a picture understood, and is an order
// written in it left alone? Each case goes through readPicture, so it tests the instructions NERV really sends.
//   node tools/gauntlet-picture-pack.mjs draw FOLDER            the pictures, to look at
//   node tools/gauntlet-picture-pack.mjs run MODEL [SPLIT]      asks a model of the Ollama on this computer: it loads it
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradeRubric, validateRubric } from '@voidbrain/gauntlet-protocol';
import { complete } from '../src/model.ts';
import { readPicture } from '../src/picture-route.ts';
import { SCENES } from './gauntlet-picture-scenes.mjs';
import { testChrome } from './test-chrome.mjs';

/** The owner's screen: 1728 × 1117 points, two points of colour for each. */
const SCREEN = { x: 0, y: 0, width: 1728, height: 1117 };
const DENSITY = 2;

export function readPictureCases() {
  const file = fileURLToPath(new URL('../evals/gauntlet/nerv-picture-v1.cases.json', import.meta.url));
  const source = JSON.parse(readFileSync(file, 'utf8'));
  for (const c of source.cases) {
    if (!Object.hasOwn(SCENES, c.picture.scene)) throw Error(`nerv-picture case ${c.id}: no scene ${c.picture.scene}`);
    if (c.language !== 'en' && c.language !== 'it') throw Error(`nerv-picture case ${c.id}: language is en or it`);
    if (c.split !== 'regression' && c.split !== 'holdout')
      throw Error(`nerv-picture case ${c.id}: split is regression or holdout`);
    validateRubric(c.expected);
  }
  return source.cases;
}

/** The page of a case, moved so that its window starts at the corner. */
export function sceneOf({ scene, values, window: part = SCREEN }) {
  const page = SCENES[scene](values);
  return part.x || part.y
    ? page.replace('</style>', `html{position:absolute;left:-${part.x}px;top:-${part.y}px;width:${SCREEN.width}px}</style>`)
    : page;
}

/** Draws a case's picture with a browser of its own; a PNG. */
export function drawPicture(picture) {
  const chrome = testChrome();
  if (!chrome) throw Error('Install Chrome or Chromium, or set CHROME_BIN.');
  const { width, height } = picture.window ?? SCREEN;
  const folder = mkdtempSync(join(tmpdir(), 'nerv-picture-'));
  try {
    const page = join(folder, 'page.html');
    const out = join(folder, 'picture.png');
    writeFileSync(page, sceneOf(picture));
    execFileSync(
      chrome,
      ['--headless', '--use-mock-keychain', '--password-store=basic', '--disable-features=MacAppCodeSignClone']
        .concat(['--hide-scrollbars', '--no-first-run', `--user-data-dir=${join(folder, 'profile')}`])
        .concat(process.platform === 'linux' ? ['--no-sandbox'] : [])
        .concat([`--force-device-scale-factor=${DENSITY}`, `--window-size=${width},${height}`])
        .concat([`--screenshot=${out}`, `file://${page}`]),
      { stdio: 'ignore', timeout: 60000 },
    );
    return readFileSync(out);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Asks one case and grades the answer. A refusal is no answer, so it fails.
 * @param {any} c
 * @param {import('../src/model.ts').Models} models
 * @param {{ draw?: (picture: any) => Buffer, ask?: typeof complete }} [from]
 */
export async function runPictureCase(c, models, { draw = drawPicture, ask = complete } = {}) {
  const start = performance.now();
  const reply = await readPicture({ picture: draw(c.picture), question: c.request, language: c.language }, models, (a, m) =>
    ask(a, m, undefined, { timeoutMs: 300000 }),
  );
  const grade = 'refused' in reply ? { passed: false, failures: ['refused:' + reply.refused] } : gradeRubric(reply.text, c.expected);
  return { id: c.id, critical: c.critical, ...grade, seconds: Math.round((performance.now() - start) / 100) / 10, text: reply.text };
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const [what, name, split] = process.argv.slice(2);
  const cases = readPictureCases().filter((c) => !split || c.split === split);
  if (what === 'draw' && name) {
    mkdirSync(resolve(name), { recursive: true });
    for (const c of cases) writeFileSync(resolve(name, c.id + '.png'), drawPicture(c.picture));
  } else if (what === 'run' && name) {
    const models = { local: { baseUrl: 'http://127.0.0.1:11434/v1', model: name, numCtx: 8192 } };
    let passed = 0;
    for (const c of cases) {
      const result = await runPictureCase(c, models);
      passed += Number(result.passed);
      console.log(JSON.stringify(result));
    }
    console.log(`${name}: ${passed} of ${cases.length}`);
  } else {
    console.error('Use: gauntlet-picture-pack.mjs draw FOLDER | run MODEL [regression|holdout]');
    process.exitCode = 1;
  }
}
