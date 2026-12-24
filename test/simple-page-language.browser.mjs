// @ts-check
// F-167-T03: the simple page (/) has the header's language control, end to end in Chrome (run `npm run build` first):
// signed in, a choice saves through PUT /api/settings/language to config.json and the page follows it; signed out it
// switches the page only. Axe clean; 320 px phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readConfig } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-language-control');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = `document.querySelector('nerv-nodo nerv-language-control select')`;
const pick = (value) =>
  `(() => { const s = ${SELECT}; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;

test(
  'F-167-T03 join: the simple page saves the language when signed in, and only switches it signed out',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-simple-lang-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-simple-lang-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'en' }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    const token = 'h'.repeat(32);
    const server = makeServer(runtime, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const mintCode = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        // Signed out: the page switches, nothing is saved.
        await page('Page.navigate', { url: origin + '/' });
        await until(`!!${SELECT}`, 30000);
        await evaluate(pick('it'));
        await until(`document.documentElement.lang === 'it'`, 10000);
        assert.equal(readConfig(home).language, 'en');
        await evaluate(pick('en'));
        await until(`document.documentElement.lang === 'en'`, 10000);

        // Signed in: the choice is saved, and a fresh visit follows it.
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/#code=' + (await mintCode()) });
        await until(`!!${SELECT} && !!document.querySelector('nerv-nodo bx-surface')`, 30000);
        await evaluate(pick('it'));
        await until(
          `document.querySelector('nerv-nodo nerv-language-control [role="status"]')?.textContent.trim() === 'Salvata.'`,
          10000,
        );
        assert.equal(readConfig(home).language, 'it');
        // B-601: with no language kept on the device, or one the page does not know, the visit reads NERV's.
        for (const kept of [`removeItem('nerv.language')`, `setItem('nerv.language', 'xx')`]) {
          await evaluate(`localStorage.${kept}`);
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/#code=' + (await mintCode()) });
          await until(`document.documentElement.lang === 'it' && ${SELECT}?.value === 'it'`, 30000);
          assert.equal(await evaluate(`localStorage.getItem('nerv.language')`), 'it', kept);
        }

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the simple page');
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
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);

// B-605: an invented microphone and voice. What is read aloud goes to window.__spoken; __ear is the open microphone.
const VOICE = `
  window.__spoken = []; window.__stopped = 0; window.__confirms = 0;
  window.webkitSpeechRecognition = window.SpeechRecognition = class { start() { window.__ear = this; } };
  Object.defineProperty(window, 'speechSynthesis', { value: {
    speak: (u) => window.__spoken.push(u.text),
    cancel: () => { window.__stopped++; },
  } });
  { const send = window.fetch; window.fetch = async (...a) => {
    if (String(a[0]).includes('/api/voice/confirm')) window.__confirms++;
    const answer = await send(...a);
    if (String(a[0]).includes('/api/voice/speak') && window.__hold) await new Promise((go) => (window.__letGo = go));
    return answer;
  }; }`;

test(
  'B-605: on the simple page heard words wait for the yes, and Speak stops the reading aloud',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-simple-voice-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = /** @type {any} */ (new Store(':memory:'));
    store.chat = async () => ({ sortieId: '', reply: 'You are ready, next step.', steps: [], waiting: [] });
    const token = 'v'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      const { code } = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: VOICE });
        await page('Page.navigate', { url: origin + '/#code=' + code });
        await until(`!!document.querySelector('.ptt-btn')`, 30000);
        const speak = `document.querySelector('.ptt-btn').click()`;
        const hear = (/** @type {string} */ words) =>
          evaluate(
            `window.__ear.onresult({ results: [[{ transcript: ${JSON.stringify(words)} }]] }); window.__ear.onend()`,
          );
        await evaluate(`document.querySelector('.tts-toggle input').click()`);

        await evaluate(speak);
        await hear('Delete the shopping list when you are ready');
        await until(`!!document.querySelector('.ptt-confirm')`);
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(await evaluate(`window.__confirms`), 0, 'nothing is sent before the yes');
        await evaluate(`document.querySelector('.ptt-confirm-btn').click()`);
        await until(`window.__spoken.length === 1`);

        // NERV reads its answer; Speak silences it before the microphone opens.
        const before = await evaluate(`window.__stopped`);
        await evaluate(speak);
        assert.equal(await evaluate(`window.__stopped`), before + 1, 'Speak stops the voice');
        await hear('Remind me to water the plants');
        await until(`!!document.querySelector('.ptt-confirm')`);

        // An answer that comes while the microphone is open is not read into it.
        await evaluate(`window.__hold = true; document.querySelector('.ptt-confirm-btn').click()`);
        await until(`!!window.__letGo`);
        await evaluate(speak);
        await evaluate(`window.__letGo()`);
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(await evaluate(`window.__spoken.length`), 1, 'silent while it listens');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
