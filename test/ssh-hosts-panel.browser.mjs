// @ts-check
// F-174-T24: the SSH hosts panel on /full joins the real service (makeServer) and the production build (run
// `npm run build` first): Add a host reads an invented config, its hosts are offered with their address, one is saved
// with a label and removed again; Italian and English, axe clean, no sideways scroll at 390 px. NERV_SSH_SHOTS=<folder>
// also saves the pictures. Invented names and documentation addresses only; the owner's ~/.ssh is never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    add: 'Add a host',
    saved: 'Host saved.',
    removed: 'Host removed.',
    count: '3 / 8 saved',
    via: 'through',
    off: 'From a phone you see the SSH hosts only while terminals are on for this base.',
  },
  it: {
    add: 'Aggiungi un host',
    saved: 'Host salvato.',
    removed: 'Host rimosso.',
    count: '3 / 8 salvati',
    via: 'attraverso',
    off: 'Da un telefono gli host SSH si vedono solo se i terminali sono attivi su questa base.',
  },
};
const CONFIG = `Host workbench
  HostName 192.0.2.10
  User maker
Host printer-room
  HostName 192.0.2.24
  User maker
  Port 2222
Host greenhouse
  HostName greenhouse.example.net
  User gardener
  ProxyJump workbench
Host archive
  HostName 198.51.100.7
Host *
  ServerAliveInterval 30
Match exec "false"
  User nobody
`;
const NO_FINDINGS = { violations: [], undecided: [] };
const SHOTS = process.env.NERV_SSH_SHOTS;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-174-T24 join: a host of the SSH config is saved and removed (${language})`, { timeout: 180000 }, async () => {
    const words = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-ssh-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-ssh-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    mkdirSync(join(home, '.ssh'));
    const sshConfig = join(home, '.ssh', 'config');
    writeFileSync(sshConfig, CONFIG);
    const store = new Store(':memory:', undefined, { home });
    store.sshHosts().save({ alias: 'workbench', label: 'Workbench' }, ['workbench']);
    store.sshHosts().save({ alias: 'archive', label: 'Old archive' }, ['archive']);
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', sshConfig });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const panel = `document.querySelector('nerv-ssh-hosts-panel')`;
    const at = (id) => `${panel}.querySelector('[data-testid="${id}"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const size = async (width, height) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: width < 500,
          });
          await new Promise((done) => setTimeout(done, 300));
        };
        const shot = async (width) => {
          if (!SHOTS || language !== 'en') return;
          await evaluate(`${panel}.scrollIntoView({ block: 'center' })`);
          await new Promise((done) => setTimeout(done, 300));
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(SHOTS, `ssh-hosts-${width}.png`), Buffer.from(data, 'base64'));
        };
        const type = async (selector, text) => {
          await evaluate(`${selector}.focus()`);
          await evaluate(`${selector}.select()`);
          await page('Input.insertText', { text });
        };
        await size(1440, 900);
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`${panel}?.querySelectorAll('li[data-host]').length === 2`, 30000);
        await until(`${at('sh-add')}.textContent.trim() === ${JSON.stringify(words.add)}`, 10000);
        assert.doesNotMatch(await evaluate(`${panel}.textContent`), /192\.0\.2|maker/, 'no address before Add a host');

        await evaluate(`${at('sh-add')}.querySelector('button').click()`);
        const host = `${panel}.querySelector('#sh-host')`;
        await until(`!!${host}`, 10000);
        assert.equal(await evaluate(`${at('sh-notes')}.querySelectorAll('li').length`), 1, 'the Match rule is said');
        await evaluate(`${host}.focus()`);
        const options = `[...${panel}.querySelectorAll('[role="option"]')].map((o) => o.textContent.replace(/\\s+/g, ' ').trim())`;
        await until(`${options}.length === 2`, 5000);
        const offered = await evaluate(options);
        assert.match(offered[0], /printer-room.*maker@192\.0\.2\.24:2222/);
        assert.match(
          offered[1],
          new RegExp(`greenhouse.*gardener@greenhouse\\.example\\.net · ${words.via} workbench`),
        );
        // The host's label and the other field's stand on one line.
        const tops = await evaluate(
          `[...${panel}.querySelectorAll('form label')].map((l) => l.getBoundingClientRect().top)`,
        );
        assert.ok(tops.length === 2 && Math.abs(tops[0] - tops[1]) <= 1, `labels at ${tops}`);
        await evaluate(AXE_SOURCE);
        // The open list lies over the text under it, so axe cannot decide the contrast there: it is measured here.
        const over = {
          '[role="listbox"]': 'measured here',
          '[data-testid="sh-notes"]': 'measured here',
          'bx-form-field': 'measured here; its field is empty',
        };
        const contrast = textContrast(
          'nerv-ssh-hosts-panel :is([role="listbox"], [data-testid="sh-notes"], bx-form-field)',
        );
        assert.deepEqual(await evaluate(axeRun('nerv-ssh-hosts-panel', over)), NO_FINDINGS, 'axe with the list open');
        assert.deepEqual(await evaluate(contrast), [], 'contrast with the list open');
        await shot(1440);
        await size(390, 844);
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(await evaluate(axeRun('nerv-ssh-hosts-panel', over)), NO_FINDINGS, 'axe at 390 px');
        assert.deepEqual(await evaluate(contrast), [], 'contrast at 390 px');
        await shot(390);

        // The keyboard picks the first one; its name is the label until another is written.
        const press = (key) =>
          evaluate(
            `${host}.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`,
          );
        await press('Enter');
        const label = `${at('sh-label')}.querySelector('input')`;
        await until(`${label}.value === 'printer-room'`, 5000);
        const save = `${at('sh-save')}.querySelector('button')`;
        await type(label, 'workbench');
        await until(`${save}.disabled && !!${panel}.querySelector('[role="alert"]')`, 5000);
        await type(label, 'Printer room');
        await until(`!${save}.disabled`, 5000);
        await evaluate(`${save}.click()`);
        await until(`${at('sh-status')}.textContent === ${JSON.stringify(words.saved)}`, 10000);
        assert.equal(await evaluate(`${at('sh-count')}.textContent.trim()`), words.count);
        assert.deepEqual(store.sshHosts().list()[2], { alias: 'printer-room', label: 'Printer room' });
        await until(`document.activeElement === ${at('sh-add')}.querySelector('button')`, 5000);
        assert.doesNotMatch(await evaluate(`${panel}.textContent`), /192\.0\.2|maker/, 'no address on a saved row');
        assert.deepEqual(await evaluate(axeRun('nerv-ssh-hosts-panel')), NO_FINDINGS, 'axe with a status');

        await evaluate(`${panel}.querySelector('li[data-host="printer-room"] button').click()`);
        await until(`${at('sh-status')}.textContent === ${JSON.stringify(words.removed)}`, 10000);
        assert.equal(store.sshHosts().list().length, 2);

        // What the server answers a phone while terminals are off (test/ssh-hosts.test.ts).
        await evaluate(`(() => {
          const real = window.fetch;
          window.fetch = (input, init) =>
            String(input?.url ?? input).includes('/api/ssh-')
              ? Promise.resolve(new Response('{"error":"refused"}', { status: 403, headers: { 'content-type': 'application/json' } }))
              : real(input, init);
        })()`);
        await evaluate(`${at('sh-add')}.querySelector('button').click()`);
        await until(`${panel}.textContent.includes(${JSON.stringify(words.off)})`, 10000);
        assert.equal(await evaluate(`${panel}.querySelectorAll('li[data-host]').length`), 0, 'and no host stays');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
