// @ts-check
// B-186: the combobox popup overlays like a popover (run `npm run build` first). Opening a filterable select in the
// Models panel must not move anything else: the rows below, the next panel and the page keep their bounding boxes,
// the popup paints above following content at control width, the keyboard path keeps focus in the input, axe clean.
// Neutral invented data only.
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// The open popup overlays the following controls, so axe cannot decide their background while they are covered.
// Those undecided nodes are accepted by name; the closed-panel axe below measures their contrast.
const OCCLUDED = {
  '.sections':
    'the open Misato popup overlays the rows below it (further down at phone width); the closed-panel axe measures their contrast',
};
// The map of the routes below them: test/models-panel.browser.mjs measures its contrast, open and closed.
const MAP = { 'bx-topology-map': 'measured there by textContrast', '.mr-cols': 'scrolls in its box; same' };
const AXE = axeRun('nerv-models-panel', { ...OCCLUDED, ...MAP });
const AXE_CLOSED = axeRun('nerv-models-panel', MAP);
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const MISATO = 'nerv-models-panel [data-role="misato"]';

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

/** Where an element sits in its page, whatever scrolls there (the window or a part of it), rounded to whole pixels. */
const rect = (sel) => `(() => {
  const el = document.querySelector('${sel}'), r = el?.getBoundingClientRect();
  if (!r) return null;
  let x = r.x, y = r.y;
  for (let up = el.parentElement; up; up = up.parentElement) (x += up.scrollLeft), (y += up.scrollTop);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(r.width), height: Math.round(r.height) };
})()`;
const BELOW = [
  'nerv-models-panel [data-role="casper"]',
  'nerv-models-panel [data-role="consultant"]',
  'nerv-models-panel [data-pilot="printer"]',
  'nerv-modules-panel',
];
/**
 * Does something and waits for its result inside the page, with BELOW measured right before and right after, so a panel
 * above that renders late has milliseconds to come between, not the time of ten calls from here (B-253).
 */
const around = (action, done) => `(async () => {
  const read = () => [${BELOW.map((sel) => rect(sel)).join(', ')}];
  const before = read(), end = Date.now() + 5000;
  ${action};
  while (!(${done})) {
    if (Date.now() > end) throw Error('The popup did not follow in 5 s.');
    await new Promise((next) => requestAnimationFrame(next));
  }
  return { before, after: read() };
})()`;
const key = (sel, k) =>
  `document.querySelector('${sel}').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
/** Re-open deterministically: blur fires focusout (close), focus fires openPopup even when already focused. */
const reopen = (sel) => `(() => { const el = document.querySelector('${sel}'); el.blur(); el.focus(); })()`;

test(
  'B-186: the combobox popup overlays without moving the page, paints above following content, keeps the keyboard path and axe clean',
  { timeout: 180000 },
  async () => {
    const ollama = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') {
        const models = ['aurora:12b', 'b-coder:7b', 'c-coder:27b', 'd-vision:8b', 'e-embed:1b', 'f-general:3b'].map(
          (name, i) => ({
            name,
            digest: 'sha256:' + String(i + 1).repeat(64),
            size: 5_000_000_000,
            details: { parameter_size: '7B', family: name.split(':')[0] },
          }),
        );
        res.end(JSON.stringify({ models }));
        return;
      }
      if (req.url === '/api/show' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => res.end(JSON.stringify({ capabilities: ['completion', 'tools'] })));
        return;
      }
      res.writeHead(404).end('{}');
    });
    await new Promise((done) => ollama.listen(0, '127.0.0.1', () => done(undefined)));
    const ollamaUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (ollama.address()).port}`;

    const root = mkdtempSync(join(tmpdir(), 'nerv-b186-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-b186-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: ollamaUrl + '/v1', model: 'aurora:12b' },
          roles: { misato: { route: 'local', model: 'aurora:12b' }, casper: { model: 'aurora:12b' } },
        },
        pilots: [
          { id: 'printer', name: 'Print Master', domain: '3D printing', keywords: ['filament'], model: 'aurora:12b' },
        ],
      }),
    );
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    runtime.setPilots(() => readConfig(home).pilots ?? []);
    await runtime.ready();
    const token = 'b'.repeat(32);
    const server = makeServer(runtime, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;

    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`!!document.querySelector('${MISATO} input[role="combobox"]')`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');

        // Everything below the Misato select, before the popup opens, once the page has settled: B-253, a panel above
        // the Models panel that renders late moved every row between the reads on a loaded CI runner.
        const read = async () => {
          const out = [];
          for (const sel of BELOW) out.push(await evaluate(rect(sel)));
          return out;
        };
        let before = await read();
        for (let tries = 0; tries < 20; tries++) {
          await new Promise((done) => setTimeout(done, 300));
          const again = await read();
          if (JSON.stringify(again) === JSON.stringify(before)) break;
          before = again;
        }
        assert.ok(
          before.every((r) => r !== null),
          'the elements below exist',
        );

        // F-154-T03: the picker now also lists the cloud models (disabled while cloud is off), 6 local + 4 (F-259-T01:
        // claude-opus-5-6 joined on purpose).
        const listed = `document.querySelectorAll('${MISATO} [role="option"]').length === 10`;
        const opened = await evaluate(around(`document.querySelector('${MISATO} input').focus()`, listed));

        // The popup overlays: nothing below moved.
        assert.deepEqual(opened.after, opened.before, 'opening the popup moves nothing below it');

        // Under the control, at control width.
        const geometry = await evaluate(`(() => {
          const input = document.querySelector('${MISATO} input').getBoundingClientRect();
          const popup = document.querySelector('${MISATO} .bx-combobox-popup').getBoundingClientRect();
          return { input: { bottom: input.bottom, left: input.left, width: input.width }, popup: { top: popup.top, left: popup.left, width: popup.width, bottom: popup.bottom } };
        })()`);
        assert.ok(
          geometry.popup.top >= geometry.input.bottom && geometry.popup.top <= geometry.input.bottom + 4,
          `popup sits under the control: ${JSON.stringify(geometry)}`,
        );
        assert.ok(
          Math.abs(geometry.popup.width - geometry.input.width) <= 1 &&
            Math.abs(geometry.popup.left - geometry.input.left) <= 1,
          `popup is control-width: ${JSON.stringify(geometry)}`,
        );

        // It paints above the following content it overlaps.
        // elementFromPoint sees only the viewport: bring the open popup on screen first (the sections above the
        // models panel grow as the old dashboard moves to /full, F-130).
        const paints = await evaluate(`(() => {
          const popup = document.querySelector('${MISATO} .bx-combobox-popup');
          popup.scrollIntoView({ block: 'center' });
          const p = popup.getBoundingClientRect();
          const b = document.querySelector('nerv-models-panel [data-role="casper"] input').getBoundingClientRect();
          const y = b.top + b.height / 2;
          if (y < p.top || y > p.bottom) return 'no-overlap';
          const el = document.elementFromPoint(p.left + p.width / 2, y);
          return el && el.closest('.bx-combobox-popup') === popup ? 'above' : String(el && (el.className || el.tagName));
        })()`);
        assert.equal(paints, 'above', 'the popup paints above the row it overlaps');

        // Keyboard path: focus stays in the input, ArrowDown moves aria-activedescendant, Enter picks, Escape closes.
        const firstActive = await evaluate(
          `document.querySelector('${MISATO} input').getAttribute('aria-activedescendant')`,
        );
        assert.ok(firstActive, 'an option is active on open');
        await evaluate(key(`${MISATO} input`, 'ArrowDown'));
        const nextActive = await evaluate(
          `document.querySelector('${MISATO} input').getAttribute('aria-activedescendant')`,
        );
        assert.notEqual(nextActive, firstActive, 'ArrowDown moves the active option');
        assert.equal(
          await evaluate(`document.activeElement === document.querySelector('${MISATO} input')`),
          true,
          'focus stays in the input',
        );
        // Enter picks whichever option is active (groups order the flat list, so read it, don't assume it).
        const activeLabel = await evaluate(
          `document.getElementById(document.querySelector('${MISATO} input').getAttribute('aria-activedescendant'))?.querySelector('.bx-listbox-label')?.textContent.trim()`,
        );
        assert.ok(activeLabel && activeLabel !== 'aurora:12b', 'ArrowDown left the preselected option');
        await evaluate(key(`${MISATO} input`, 'Enter'));
        await until(`!document.querySelector('${MISATO} .bx-combobox-popup')`, 10000);
        await until(`document.querySelector('${MISATO} input').value === ${JSON.stringify(activeLabel)}`, 10000);
        // The panel saves the choice asynchronously after Enter: wait for the saved value, do not read it at once.
        const saved = Date.now() + 10000;
        while (readConfig(home).models.roles?.misato?.model !== activeLabel && Date.now() < saved)
          await new Promise((r) => setTimeout(r, 100));
        assert.equal(readConfig(home).models.roles?.misato?.model, activeLabel, 'Enter picked the active option');
        assert.equal(
          await evaluate(`document.querySelector('${MISATO} input').getAttribute('aria-expanded')`),
          'false',
          'Enter closed the popup',
        );
        // The panel disables the input while it saves (which drops focus); that is the panel's busy state, not the
        // combobox contract. The combobox keeps focus through its own keyboard path, asserted during navigation above.
        await until(`!document.querySelector('${MISATO} input').disabled`, 10000);
        // Baseline after the save settled (its "Saved." status legitimately grew the header): open/close must not move it.
        const reopened = await evaluate(around(reopen(`${MISATO} input`), listed));
        assert.deepEqual(reopened.after, reopened.before, 're-opening the popup moves nothing below it');
        const gone = `!document.querySelector('${MISATO} .bx-combobox-popup')`;
        const closed = await evaluate(around(key(`${MISATO} input`, 'Escape'), gone));
        assert.deepEqual(closed.after, closed.before, 'closing the popup moves nothing below it');

        // Axe with the popup open, then at phone width.
        await evaluate(reopen(`${MISATO} input`));
        await until(`document.querySelectorAll('${MISATO} [role="option"]').length === 10`, 5000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the popup open');
        await evaluate(key(`${MISATO} input`, 'Escape'));
        await until(`!document.querySelector('${MISATO} .bx-combobox-popup')`, 5000);
        assert.deepEqual(await evaluate(AXE_CLOSED), NO_FINDINGS, 'axe closed measures the controls the popup covered');
        await evaluate(reopen(`${MISATO} input`));
        await until(`document.querySelectorAll('${MISATO} [role="option"]').length === 10`, 5000);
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
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width with the popup open');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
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
