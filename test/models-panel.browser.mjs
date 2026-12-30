// @ts-check
// F-161-T02: Settings panel for role and pilot models end to end in Chrome (run `npm run build` first).
// Joins ModelsPanel -> GET /api/models/catalogue -> PUT /api/models -> PATCH /api/pilots/:id/model -> Runtime -> config.json
// against a fake Ollama server and an invented gauntlet ledger. Covers grouping by category, type-to-filter,
// sorting (A-Z / strongest first), validation refusal when Ollama lacks a model, Italian & English labels,
// axe in simple/eva x dark/light (closed and open), and 320 px phone width. Neutral invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Runtime } from '../src/runtime.ts';
import { readConfig } from '../src/config.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
// B-186: open popups overlay later rows; bx-topology-map's SVG text is measured by textContrast below.
const MAP_CONTRAST = { 'bx-topology-map': 'measured by textContrast below' };
const OCCLUDED = {
  ...MAP_CONTRAST,
  '.mr-cols': "the map's column heads, behind the open popup at phone width; measured closed",
  '[data-role="casper"]': 'behind the open Misato popup; the closed-panel axe measures its contrast',
  '[data-role="consultant"]': 'behind the open Misato popup; the closed-panel axe measures its contrast',
  '[aria-label="Modello locale e via cloud"]':
    'behind the open pilot popup at phone width; the closed-panel axe there measures its contrast',
};
const AXE = axeRun('nerv-models-panel', OCCLUDED);
const AXE_CLOSED = axeRun('nerv-models-panel', MAP_CONTRAST);
const MAP = textContrast('nerv-models-panel bx-topology-map');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  // B-267: a language change applies only once it is saved; wait until the control is no longer busy, then a frame.
  for (let i = 0; i < 100; i++) {
    await new Promise((done) => setTimeout(done, 50));
    const busy = await evaluate(`!!document.querySelector('nerv-language-control select')?.disabled`);
    if (!busy) break;
  }
  await new Promise((done) => setTimeout(done, 100));
}

/** B-525: Off is the first option of the open Consultant picker in every sort (as listed, A-Z, strongest). */
async function offFirst(evaluate, off) {
  const picker = 'nerv-models-panel [data-role="consultant"]';
  for (const sort of [0, 1, 2]) {
    await evaluate(`document.querySelectorAll('${picker} .bx-combobox-sort-btn')[${sort}].click()`);
    await new Promise((done) => setTimeout(done, 150));
    const first = `document.querySelector('${picker} [role="option"] .bx-listbox-label')?.textContent.trim()`;
    assert.equal(await evaluate(first), off, `${off} first with sort button ${sort}`);
  }
}

test(
  'F-161-T02 join: Models panel groups, filters, sorts strongest first, saves roles and pilots, refuses missing models, passes axe and mobile width',
  { timeout: 180000 },
  async () => {
    const digestAlpha = '1'.repeat(64);
    const digestCoderBig = '2'.repeat(64);
    const digestCoderSmall = '3'.repeat(64);
    const digestVision = '4'.repeat(64);
    let dropSmallCoder = false;

    const ollama = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') {
        const models = [
          {
            name: 'aurora:12b',
            digest: 'sha256:' + digestAlpha,
            size: 7_000_000_000,
            details: { parameter_size: '12B', family: 'aurora' },
          },
          {
            name: 'z-coder:27b',
            digest: 'sha256:' + digestCoderBig,
            size: 16_000_000_000,
            details: { parameter_size: '27B', family: 'coder' },
          },
          ...(!dropSmallCoder
            ? [
                {
                  name: 'a-coder:7b',
                  digest: 'sha256:' + digestCoderSmall,
                  size: 4_500_000_000,
                  details: { parameter_size: '7B', family: 'coder' },
                },
              ]
            : []),
          {
            name: 'prism-vl:8b',
            digest: 'sha256:' + digestVision,
            size: 5_000_000_000,
            details: { parameter_size: '8B', family: 'prism' },
          },
        ];
        res.end(JSON.stringify({ models }));
        return;
      }
      if (req.url === '/api/show' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const { model } = JSON.parse(raw);
          if (model === 'prism-vl:8b') {
            res.end(JSON.stringify({ capabilities: ['completion', 'vision'] }));
          } else {
            res.end(JSON.stringify({ capabilities: ['completion', 'tools'] }));
          }
        });
        return;
      }
      res.writeHead(404).end('{}');
    });
    await new Promise((done) => ollama.listen(0, '127.0.0.1', () => done(undefined)));
    const ollamaUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (ollama.address()).port}`;

    const root = mkdtempSync(join(tmpdir(), 'nerv-f161-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-f161-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });

    const ledgerPath = join(home, 'ledger.json');
    writeFileSync(
      ledgerPath,
      JSON.stringify({
        schemaVersion: 2,
        entries: [
          // z-coder:27b has 100% (2/2), a-coder:7b has 50% (1/2)
          {
            pack: 'coding',
            case: 'c1',
            profileHash: 'p1',
            status: 'passed',
            finished: '2026-12-01T00:00:00Z',
            modelDigest: digestCoderBig,
          },
          {
            pack: 'coding',
            case: 'c2',
            profileHash: 'p1',
            status: 'passed',
            finished: '2026-12-01T00:01:00Z',
            modelDigest: digestCoderBig,
          },
          {
            pack: 'coding',
            case: 'c1',
            profileHash: 'p2',
            status: 'passed',
            finished: '2026-12-01T00:00:00Z',
            modelDigest: digestCoderSmall,
          },
          {
            pack: 'coding',
            case: 'c2',
            profileHash: 'p2',
            status: 'failed',
            finished: '2026-12-01T00:01:00Z',
            modelDigest: digestCoderSmall,
          },
        ],
      }),
    );

    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: ollamaUrl + '/v1', model: 'aurora:12b' },
          cloud: { provider: 'anthropic', enabled: true, model: 'cloud-orbit-1' },
          roles: {
            // F-154-T05: the parameters each role carries show beside its route in the picker.
            misato: { route: 'local', model: 'aurora:12b', think: false, numPredict: 4096, numCtx: 8192 },
            casper: { model: 'aurora:12b' },
            consultant: { model: 'a-coder:7b', temperature: 0.2 },
          },
        },
        pilots: [
          {
            id: 'printer',
            name: 'Print Master',
            domain: '3D printing',
            keywords: ['filament'],
            model: 'aurora:12b',
            stage: 'prototype',
          },
        ],
      }),
    );

    // F-154-T03: price snapshots for the three cloud models (neutral example rates, per million tokens).
    writeFileSync(
      join(home, 'model-prices.json'),
      JSON.stringify(
        ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map((model, i) => ({
          model,
          route: 'cloud',
          currency: 'USD',
          input: [0.1, 2, 4][i],
          output: [0.5, 10, 20][i],
          cacheRead: [0.01, 0.2, 0.4][i],
          cacheWrite: [0.125, 2.5, 5][i],
          asOf: '2026-11-27',
          source: 'https://example.com/prices',
        })),
      ),
    );

    const prevLedger = process.env.NERV_GAUNTLET_LEDGER;
    process.env.NERV_GAUNTLET_LEDGER = ledgerPath;
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    runtime.setPilots(() => readConfig(home).pilots ?? []);
    await runtime.ready();

    const token = 'm'.repeat(32);
    // B-267: in CI the language save took longer than choose()'s fixed 100 ms; a slower save here does the same every time.
    const setLanguage = runtime.setLanguage.bind(runtime);
    Object.assign(runtime, {
      setLanguage: async (/** @type {Parameters<typeof setLanguage>} */ ...args) => {
        await new Promise((done) => setTimeout(done, 400));
        return setLanguage(...args);
      },
    });
    const server = makeServer(runtime, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;

    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(
          `!!document.querySelector('nerv-models-panel [data-pilot="printer"] input[role="combobox"]')`,
          30000,
        );
        await choose(evaluate, SELECT.theme, 'simple');

        assert.equal(await evaluate(`document.querySelector('nerv-models-panel h2').textContent.trim()`), 'Models');
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] input').value`),
          'aurora:12b',
        );
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-pilot="printer"] input').value`),
          'aurora:12b',
        );

        // F-154-T05: the role parameters read beside their route, in English and Italian.
        assert.equal(
          await evaluate(
            `document.querySelector('nerv-models-panel [data-role="misato"] .role-params')?.textContent.trim()`,
          ),
          'thinking off · reply cap: 4096 · context: 8192',
        );
        assert.equal(
          await evaluate(
            `document.querySelector('nerv-models-panel [data-role="consultant"] .role-params')?.textContent.trim()`,
          ),
          'temperature: 0.2',
        );
        await choose(evaluate, SELECT.lang, 'it');
        assert.equal(
          await evaluate(
            `document.querySelector('nerv-models-panel [data-role="misato"] .role-params')?.textContent.trim()`,
          ),
          'ragionamento spento · limite risposta: 4096 · contesto: 8192',
        );
        await choose(evaluate, SELECT.lang, 'en');

        // Open pilot combobox -> groups by category -> filter for "coder" -> sort A-Z vs Strongest.
        await evaluate(`document.querySelector('nerv-models-panel [data-pilot="printer"] input').focus()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-pilot="printer"] [role="option"]').length === 4`,
          5000,
        );
        const headings = await evaluate(
          `[...document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-listbox-group-heading')].map(n => n.textContent.trim())`,
        );
        assert.deepEqual(headings, ['Coding', 'General', 'Vision']);

        // Filter for "coder"
        await evaluate(`(() => {
          const el = document.querySelector('nerv-models-panel [data-pilot="printer"] input');
          el.value = 'coder';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-pilot="printer"] [role="option"]').length === 2`,
          5000,
        );
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-listbox-label')].map(n => n.textContent.trim())`,
          ),
          ['a-coder:7b', 'z-coder:27b'],
          'default A-Z puts a-coder before z-coder',
        );

        // Sort strongest first: z-coder:27b (100%) comes before a-coder:7b (50%)
        await evaluate(
          `document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-combobox-sort-btn')[2].click()`,
        );
        await until(
          `document.querySelector('nerv-models-panel [data-pilot="printer"] .bx-listbox-label')?.textContent.trim() === 'z-coder:27b'`,
          5000,
        );
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-listbox-label')].map(n => n.textContent.trim())`,
          ),
          ['z-coder:27b', 'a-coder:7b'],
        );

        // Pick z-coder:27b for pilot printer -> persists in config.json via PATCH /api/pilots/printer/model
        await evaluate(`document.querySelector('nerv-models-panel [data-pilot="printer"] [role="option"]').click()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.'`,
          10000,
        );
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-pilot="printer"] input').value`),
          'z-coder:27b',
        );
        assert.equal(readConfig(home).pilots?.find((p) => p.id === 'printer')?.model, 'z-coder:27b');

        // Change Misato to z-coder:27b -> persists via PUT /api/models
        // F-154-T03: the picker lists the current Claude models beside the configured one (4 local + 5 cloud; F-259-T01:
        // claude-opus-5-6 joined on purpose).
        await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] input').focus()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-role="misato"] [role="option"]').length === 9`,
          5000,
        );
        await evaluate(`(() => {
          const opt = [...document.querySelectorAll('nerv-models-panel [data-role="misato"] [role="option"]')].find(n => n.textContent.includes('z-coder:27b'));
          opt.click();
        })()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && !document.querySelector('nerv-models-panel [data-role="misato"] input').disabled`,
          10000,
        );
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] input').value`),
          'z-coder:27b',
        );
        assert.equal(readConfig(home).models.roles?.misato?.model, 'z-coder:27b');
        // F-154-T05: a new model starts from its own evidence defaults; the old model's parameters do not follow it.
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] .role-params')`),
          null,
        );

        // F-154-T03: the consultant picks a cloud model with its price per million tokens shown in the hint.
        await evaluate(`document.querySelector('nerv-models-panel [data-role="consultant"] input').focus()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]').length === 10`,
          5000,
        );
        await offFirst(evaluate, 'Off');
        const haikuHint = await evaluate(
          `[...document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]')].find(n => n.textContent.includes('claude-haiku-5-5'))?.querySelector('.bx-listbox-description')?.textContent`,
        );
        assert.match(haikuHint, /in \$0\.10 · out \$0\.50/, `Haiku price hint: ${haikuHint}`);
        await evaluate(`(() => {
          const opt = [...document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]')].find(n => n.textContent.includes('claude-sonnet-5-5'));
          opt.click();
        })()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && !document.querySelector('nerv-models-panel [data-role="consultant"] input').disabled`,
          10000,
        );
        assert.deepEqual(readConfig(home).models.roles?.consultant, {
          route: 'cloud',
          model: 'claude-sonnet-5-5',
        });

        // Turn Consultant off -> removes roles.consultant. Right after a save the panel refetches and can rebuild
        // the input under the focus, so the wait re-opens the popup until the Off option is painted.
        await until(
          `(() => { const el = document.querySelector('nerv-models-panel [data-role="consultant"] input'); if (!document.querySelector('nerv-models-panel [data-role="consultant"] .bx-combobox-popup')) { el.blur(); el.focus(); } return [...document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]')].some((n) => n.textContent.trim() === 'Off'); })()`,
          8000,
        );
        await evaluate(`(() => {
          const opt = [...document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]')].find(n => n.textContent.trim() === 'Off');
          opt.click();
        })()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && !document.querySelector('nerv-models-panel [data-role="consultant"] input').disabled`,
          10000,
        );
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="consultant"] input').value`),
          'Off',
        );
        assert.equal(readConfig(home).models.roles?.consultant, undefined);

        // Refusal join: Ollama drops a-coder:7b before Casper picks it -> server refuses with plain message, panel shows it and snaps back
        await evaluate(`document.querySelector('nerv-models-panel [data-role="casper"] input').focus()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-role="casper"] [role="option"]').length === 4`,
          5000,
        );
        dropSmallCoder = true;
        await evaluate(`(() => {
          const opt = [...document.querySelectorAll('nerv-models-panel [data-role="casper"] [role="option"]')].find(n => n.textContent.includes('a-coder:7b'));
          opt.click();
        })()`);
        await until(`!!document.querySelector('nerv-models-panel [role="alert"]')`, 10000);
        await until(`!document.querySelector('nerv-models-panel [data-role="casper"] input').disabled`, 10000);
        const alertText = await evaluate(
          `document.querySelector('nerv-models-panel [role="alert"]').textContent.trim()`,
        );
        assert.match(alertText, /Ollama has no model "a-coder:7b"/);
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="casper"] input').value`),
          'aurora:12b',
          'refused choice snaps combobox back to the real configured model',
        );
        assert.equal(readConfig(home).models.roles?.casper?.model, 'aurora:12b', 'failed choice never writes config');

        // F-130-T40: the old page's model settings. Keep loaded (15 min to 24 h, or Always), the first reply cold and
        // warm, the cloud route (state, key, Turn on or off), how many local models and Ollama's address.
        const setting = (name, rest = '') => `nerv-models-panel [data-setting="${name}"] ${rest}`.trim();
        const textOf = (name) =>
          evaluate(`document.querySelector('${setting(name)}')?.textContent.replace(/\\s+/g, ' ').trim()`);
        assert.match(await textOf('local'), /Local models: 3/);
        assert.ok((await textOf('local')).includes(ollamaUrl), 'Ollama address');
        assert.equal(await evaluate(`document.querySelector('${setting('keep-loaded', 'select')}').value`), '30m');
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('${setting('keep-loaded', 'option')}')].map((o) => o.value)`),
          ['15m', '30m', '1h', '2h', '4h', '8h', '12h', '24h', 'always'],
        );
        assert.match(await textOf('keep-loaded'), /holds its memory/);
        assert.match(await textOf('first-reply'), /No reply measured yet/);
        const doctor = runtime.doctor.bind(runtime);
        Object.assign(runtime, {
          doctor: async () => ({
            ...(await doctor()),
            firstToken: {
              'aurora:12b': { cold: { medianMs: 4200, samples: 1 }, warm: { medianMs: 320, samples: 2 } },
            },
          }),
        });
        assert.match(await textOf('cloud'), /Cloud route: on · key missing/);
        for (const [value, saved] of [
          ['2h', { keepAlive: '2h', alwaysLoaded: undefined }],
          ['always', { keepAlive: '2h', alwaysLoaded: true }],
        ]) {
          await evaluate(
            `(() => { const s = document.querySelector('${setting('keep-loaded', 'select')}'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
          await until(
            `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && !document.querySelector('${setting('keep-loaded', 'select')}').disabled`,
            10000,
          );
          const { keepAlive, alwaysLoaded } = readConfig(home).models.local ?? {};
          assert.deepEqual({ keepAlive, alwaysLoaded }, saved, `Keep loaded ${value} is in config.json`);
        }
        // F-154-T08: Claude by the owner's subscription is off until it is turned on; then Misato alone can use it.
        const misatoOption = (part) =>
          `[...document.querySelectorAll('nerv-models-panel [data-role="misato"] [role="option"]')].find((n) => n.textContent.includes('${part}'))`;
        const openMisato = `(() => { const el = document.querySelector('nerv-models-panel [data-role="misato"] input'); if (!document.querySelector('nerv-models-panel [data-role="misato"] .bx-combobox-popup')) { el.blur(); el.focus(); } })()`;
        const idle = `!document.querySelector('nerv-models-panel [data-role="misato"] input').disabled`;
        const chooseMisato = async (part) => {
          await until(`(() => { ${openMisato}; return !!${misatoOption(part)}; })()`, 8000);
          await evaluate(`${misatoOption(part)}.click()`);
        };
        assert.match(await textOf('subscription'), /Claude with your subscription: off/);
        await evaluate(`document.querySelector('${setting('subscription', 'button')}').click()`);
        await until(
          `/subscription: on/.test(document.querySelector('${setting('subscription')}')?.textContent)`,
          10000,
        );
        assert.deepEqual(readConfig(home).models.subscription, { enabled: true });
        await chooseMisato('claude-haiku-5-5 (subscription)');
        await until(`document.querySelector('${setting('subscription', 'button')}').disabled && ${idle}`, 10000);
        const { route, model } = readConfig(home).models.roles?.misato ?? {};
        assert.deepEqual([route, model], ['subscription', 'claude-haiku-5-5']);
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] input').value`),
          'claude-haiku-5-5 (subscription)',
        );
        await choose(evaluate, SELECT.lang, 'it');
        assert.match(await textOf('subscription'), /abbonamento: accesa.*scegli prima un altro modello per Misato/);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE_CLOSED), NO_FINDINGS);
        await choose(evaluate, SELECT.lang, 'en');
        await chooseMisato('z-coder:27b');
        await until(`!document.querySelector('${setting('subscription', 'button')}').disabled && ${idle}`, 10000);
        await evaluate(`document.querySelector('${setting('subscription', 'button')}').click()`);
        await until(
          `/subscription: off/.test(document.querySelector('${setting('subscription')}')?.textContent)`,
          10000,
        );
        assert.equal(readConfig(home).models.roles?.misato?.model, 'z-coder:27b');
        await evaluate(`document.querySelector('${setting('cloud', 'button')}').click()`);
        await until(`/Cloud route: off/.test(document.querySelector('${setting('cloud')}')?.textContent)`, 10000);
        assert.equal(readConfig(home).models.cloud?.enabled, false);
        assert.equal(await textOf('cloud').then((t) => /Turn on/.test(t)), true);
        // Turning it on needs a monthly limit: the service refuses and the panel says why.
        await evaluate(`document.querySelector('${setting('cloud', 'button')}').click()`);
        await until(`!!document.querySelector('nerv-models-panel [role="alert"]')`, 10000);
        assert.match(
          await evaluate(`document.querySelector('nerv-models-panel [role="alert"]').textContent`),
          /monthly limit/,
        );
        assert.equal(readConfig(home).models.cloud?.enabled, false);

        // F-216-T18: only the `code` cloud privacy switch is on the settings page; it starts denied, describes
        // changes + goal + hidden secrets, keeps cloud.enabled off when toggled, and saves cleanly to config.json.
        assert.equal(
          await evaluate(`document.querySelectorAll('${setting('cloud-categories', '[data-cloud-category]')}').length`),
          1,
        );
        const codeRow = setting('cloud-categories', '[data-cloud-category="code"]');
        const codeBtn = `${codeRow} [role="switch"]`;
        assert.equal(await evaluate(`document.querySelector('${codeBtn}')?.getAttribute('aria-checked')`), 'false');
        assert.match(
          await evaluate(`document.querySelector('${codeRow}')?.textContent.replace(/\\s+/g, ' ').trim()`),
          /A job's changes and its step's goal go to the cloud provider, secrets hidden\./,
        );
        await evaluate(`document.querySelector('${codeBtn}').click()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && document.querySelector('${codeBtn}')?.getAttribute('aria-checked') === 'true'`,
          10000,
        );
        assert.equal(readConfig(home).models.cloud?.categories?.code, 'allow');
        assert.equal(readConfig(home).models.cloud?.enabled, false, 'toggling code does not turn cloud on');
        await evaluate(`document.querySelector('${codeBtn}').click()`);
        await until(
          `document.querySelector('nerv-models-panel [role="status"]')?.textContent.trim() === 'Saved.' && document.querySelector('${codeBtn}')?.getAttribute('aria-checked') === 'false'`,
          10000,
        );
        assert.equal(readConfig(home).models.cloud?.categories?.code, 'deny');
        assert.equal(readConfig(home).models.cloud?.enabled, false);
        // A change that could not be saved leaves the switch as it is saved: never "allowed" when it is not.
        await evaluate(`(() => {
          const real = window.fetch;
          window.__saves = [];
          window.fetch = (url, init) => {
            if (init?.method !== 'PUT' || String(url) !== '/api/models') return real(url, init);
            window.__saves.push(JSON.parse(init.body).cloud.categories.code);
            return Promise.resolve(new Response('{"error":"invented failure"}', { status: 500 }));
          };
          document.querySelector('${codeBtn}').click();
        })()`);
        await until(`document.querySelector('nerv-models-panel')?.textContent.includes('invented failure')`, 10000);
        await until(`!document.querySelector('${codeBtn}')?.disabled`, 10000);
        assert.equal(await evaluate(`document.querySelector('${codeBtn}')?.getAttribute('aria-checked')`), 'false');
        assert.equal(readConfig(home).models.cloud?.categories?.code, 'deny');
        assert.deepEqual(await evaluate('window.__saves'), ['allow'], 'one press asks for one change');
        // Axe in all 4 Theme x Mode combinations (with combobox open too) + Italian + 320px phone width
        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva']) {
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            await evaluate(`document.querySelector('nerv-models-panel [data-role="misato"] input').focus()`);
            await new Promise((done) => setTimeout(done, 100));
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} · ${mode} (open)`);
            await evaluate(
              `document.querySelector('nerv-models-panel [data-role="misato"] input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
            );
            await new Promise((done) => setTimeout(done, 100));
            assert.deepEqual(await evaluate(AXE_CLOSED), NO_FINDINGS, `axe ${theme} · ${mode} (closed)`);
            assert.deepEqual(await evaluate(MAP), [], `map contrast ${theme} · ${mode}`);
          }
        }
        await choose(evaluate, SELECT.lang, 'it');
        await choose(evaluate, SELECT.theme, 'simple');
        assert.equal(await evaluate(`document.querySelector('nerv-models-panel h2').textContent.trim()`), 'Modelli');
        assert.match(await textOf('local'), /Modelli locali: 3/);
        // The language change read doctor again, so the measured replies are there.
        await until(`/aurora/.test(document.querySelector('${setting('first-reply')}')?.textContent)`, 10000);
        assert.match(
          await textOf('first-reply'),
          /aurora:12b: a freddo: 4,2 s \(1 risposta\) · a caldo: 0,3 s \(2 risposte\)/,
        );
        assert.match(await textOf('keep-loaded'), /Tieni in memoria/);
        assert.match(await textOf('cloud'), /Via cloud: spenta · chiave mancante/);
        assert.match(
          await evaluate(`document.querySelector('${codeRow}')?.textContent.replace(/\\s+/g, ' ').trim()`),
          /Le modifiche di un lavoro e lo scopo del passo vanno al fornitore cloud, con i segreti nascosti\./,
        );
        await evaluate(`document.querySelector('nerv-models-panel [data-role="consultant"] input').focus()`);
        await until(
          `[...document.querySelectorAll('nerv-models-panel [data-role="consultant"] [role="option"]')].some((n) => n.textContent.trim() === 'Spento')`,
          5000,
        );
        await offFirst(evaluate, 'Spento');
        await evaluate(`document.querySelector('nerv-models-panel [data-pilot="printer"] input').focus()`);
        await until(
          `document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-listbox-group-heading').length >= 1`,
          5000,
        );
        const itHeadings = await evaluate(
          `[...document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-listbox-group-heading')].map(n => n.textContent.trim())`,
        );
        assert.ok(itHeadings.includes('Programmazione'), `Italian Coding heading: ${itHeadings.join(', ')}`);
        assert.equal(
          await evaluate(
            `document.querySelectorAll('nerv-models-panel [data-pilot="printer"] .bx-combobox-sort-btn')[2].textContent.trim()`,
          ),
          'Più forte',
        );

        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 320'),
          true,
          'no horizontal scroll at 320 px',
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
        await evaluate(
          `document.querySelector('nerv-models-panel [data-pilot="printer"] input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await new Promise((done) => setTimeout(done, 100));
        assert.deepEqual(await evaluate(AXE_CLOSED), NO_FINDINGS, 'axe at phone width (closed)');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 390'),
          true,
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(await evaluate(AXE_CLOSED), NO_FINDINGS, 'axe at 390 px');

        const openAgain = async () => {
          const again = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/?again' });
          await page('Page.navigate', { url: origin + '/full#code=' + again.code });
        };
        // F-154-T08: a base on Windows says that the subscription is not available there, with nothing to press.
        const read = runtime.modelCatalogue.bind(runtime);
        Object.assign(runtime, {
          modelCatalogue: async () => ({ ...(await read()), subscription: { enabled: false, notHere: 'windows' } }),
        });
        await openAgain();
        await until(`!!document.querySelector('${setting('subscription')}')`, 30000);
        assert.match(await textOf('subscription'), /abbonamento: spenta.*Non disponibile su Windows\./);
        assert.equal(await evaluate(`document.querySelector('${setting('subscription', 'button')}')`), null);
        assert.equal(await evaluate(`!!document.querySelector('${setting('cloud', 'button')}')`), true);

        // F-130-T40: models that cannot be read are said in the panel; it does not hide.
        Object.assign(runtime, { modelCatalogue: undefined });
        await openAgain();
        await until(`!!document.querySelector('nerv-models-panel [role="alert"]')`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('nerv-models-panel [role="alert"]').textContent.trim()`),
          'Impossibile leggere i modelli: Model catalogue unavailable.',
        );

        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      if (prevLedger === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
      else process.env.NERV_GAUNTLET_LEDGER = prevLedger;
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      await new Promise((done) => {
        ollama.close(done);
        ollama.closeAllConnections();
      });
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
