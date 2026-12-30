// @ts-check
// F-130-T30: NERV bases on /full join the real service (makeServer over an in-memory store whose bases() answers
// GET /api/bases) and the production build (run `npm run build` first): the header count and Midori, each base with
// its state, MAIN, health note and Telegram lines, revoked bases folded, the Chronicle tab saying planned, axe clean,
// 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

test('F-130-T30 join: the bases panel reads the Kaji line from the service', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-bases-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-bases-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
  let heard = ago(12);
  store.setLanguage = async (/** @type {string} */ language) => ({ language });
  store.bases = async () => [
    {
      baseId: 'NERV-01',
      name: 'Alpha',
      address: '192.0.2.1',
      fingerprint: 'abcdef0123456789',
      version: '1.482',
      status: 'enrolled',
      self: true,
      online: true,
      main: true,
      lastSeen: null,
      health: { state: 'ok', reasons: [] },
      channelFresh: true,
      channel: { mode: 'local', checkedAt: ago(30), api: { state: 'responding', at: ago(20) } },
    },
    {
      baseId: 'NERV-02',
      name: 'Beta',
      address: '192.0.2.2',
      fingerprint: '9876543210fedcba',
      version: '1.401',
      status: 'enrolled',
      self: false,
      online: true,
      main: false,
      lastSeen: heard,
      health: { state: 'degraded', reasons: ['disk nearly full'] },
      channelFresh: false,
      channel: null,
    },
    { baseId: 'NERV-04', name: 'Old', address: '192.0.2.4', fingerprint: 'ffff0000', status: 'revoked', online: false },
  ];
  const token = 'b'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const panel = `document.querySelector('nerv-bases-panel')`;
  const text = (sel) => `${panel}.querySelector('${sel}').innerText.replace(/\\s+/g, ' ').trim()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`!!${panel}?.querySelector('[data-base="NERV-02"]')`, 30000);
      assert.equal(await evaluate(text('[data-testid="ba-sub"]')), '2/2 online · ● Midori live');
      assert.equal(await evaluate(`${panel}.querySelector('h2').textContent.trim()`), 'Machines · mesh');
      assert.match(
        await evaluate(text('[data-base="NERV-01"]')),
        /^NERV-01 · Alpha MAIN online this machine · version 1\.482 · key abcdef012 · local Telegram · local channel ● Midori API · responding · checked /,
      );
      assert.match(
        await evaluate(text('[data-base="NERV-02"]')),
        /^NERV-02 · Beta degraded 192\.0\.2\.2 · version 1\.401 · key 987654321 · seen \d+ s ago ▲ disk nearly full Telegram · state not reported$/,
      );
      assert.match(await evaluate(text('[data-testid="ba-revoked"]')), /Revoked \(1\)/);

      // B-291: the home page's global .panel rule (border, background, padding, radius) must not reach Bricks' tab
      // panel, whose class is also "panel": it drew a frame the base rows touched.
      assert.deepEqual(
        JSON.parse(
          await evaluate(
            `JSON.stringify((({ borderTopWidth, borderRadius, backgroundColor }) => ({ borderTopWidth, borderRadius, backgroundColor }))(getComputedStyle(${panel}.querySelector('[role="tabpanel"]'))))`,
          ),
        ),
        { borderTopWidth: '0px', borderRadius: '0px', backgroundColor: 'rgba(0, 0, 0, 0)' },
        'the tab panel has no frame of its own',
      );

      // F-130-T32: the map says every base and link, a new heartbeat sends a packet, and a still page stops the motion.
      const map = `${panel}.querySelector('bx-topology-map')`;
      const words = await evaluate(`${map}.textContent.replace(/\\s+/g, ' ')`);
      for (const said of ['Alpha', 'online · main · here', 'Beta', 'degraded', 'Midori', 'responding'])
        assert.ok(words.includes(said), `${said} in: ${words}`);
      assert.match(words, /Beta to Alpha: route/);
      assert.match(words, /Alpha to Midori: Telegram route, responding/);
      await evaluate(`{
        window.sent = 0;
        new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => (window.sent += n.classList?.contains('bx-tm-packet') ? 1 : 0)))).observe(${map}, { childList: true, subtree: true });
      }`);
      heard = ago(1);
      await until(`window.sent === 1`, 20000);
      assert.equal(await evaluate(`${map}.getAttribute('data-moving')`), 'true');
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await until(`${map}.getAttribute('data-moving') !== 'true'`, 5000);
      await evaluate(`[...${map}.querySelectorAll('button')].find((b) => b.textContent.includes('Beta')).click()`);
      await until(`${panel}.querySelector('[data-base="NERV-02"]').classList.contains('picked')`, 5000);

      const picture = async (/** @type {string} */ name) => {
        const clip = JSON.parse(
          await evaluate(
            `JSON.stringify((({ x, y, width, height }) => ({ x: x + scrollX, y: y + scrollY, width, height, scale: 1 }))(${panel}.getBoundingClientRect()))`,
          ),
        );
        const { data } = await page('Page.captureScreenshot', { clip, captureBeyondViewport: true });
        writeFileSync(join(process.env.SHOTS ?? tmpdir(), name), Buffer.from(data, 'base64'));
      };
      if (process.env.SHOTS) await picture('bases.png');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(
        await evaluate(axeRun('nerv-bases-panel', { 'bx-topology-map': 'measured by textContrast below' })),
        { violations: [], undecided: [] },
        'axe',
      );
      assert.deepEqual(await evaluate(textContrast('bx-topology-map')), [], 'the map can be read');

      // F-163-T02: the version is on the cards in the Eva voice and in Italian too.
      const pick = (/** @type {number} */ index, /** @type {string} */ value) =>
        evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
        );
      await pick(1, 'eva');
      await until(`${panel}.querySelector('h2').textContent.trim() === 'NERV bases · Kaji line'`, 5000);
      assert.match(await evaluate(text('[data-base="NERV-02"]')), /192\.0\.2\.2 · version 1\.401 · key/i);
      await pick(0, 'it');
      await until(`/versione 1\\.482/i.test(${text('[data-base="NERV-01"]')})`, 10000);
      await evaluate(`${panel}.scrollIntoView()`);
      if (process.env.SHOTS) await picture('bases-eva-it.png');
      assert.deepEqual(
        await evaluate(axeRun('nerv-bases-panel', { 'bx-topology-map': 'measured by textContrast below' })),
        { violations: [], undecided: [] },
        'axe under Eva, in Italian',
      );
      await pick(1, 'simple');
      await pick(0, 'en');
      await until(`${panel}.querySelector('h2').textContent.trim() === 'Machines · mesh'`, 10000);

      await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')][1].click()`);
      await until(`!!${panel}.querySelector('[data-testid="ba-chronicle"]')`, 5000);
      assert.match(await evaluate(text('[data-testid="ba-chronicle"]')), /^Planned: /);

      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((done) => setTimeout(done, 300));
      assert.ok(
        await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
        'no sideways scroll at 390 px',
      );
      // The map also fits a narrow column (300 px): no base's words leave it.
      await evaluate(`${panel}.style.cssText = 'display:block;width:300px'`);
      await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')][0].click()`);
      await until(`!!${map}`, 5000);
      const outside = `[...${map}.querySelectorAll('button')].filter((b) => { const m = ${panel}.getBoundingClientRect(), r = b.getBoundingClientRect(); return r.left < m.left - 1 || r.right > m.right + 1; }).map((b) => b.textContent.trim())`;
      // The map draws itself again for the narrower column, a moment after it.
      await until(`!${outside}.length`, 5000).catch(() => {});
      assert.deepEqual(await evaluate(outside), [], 'the map fits 300 px');
      assert.equal(
        await evaluate(
          `(() => { const words = [...${map}.querySelectorAll('.bx-tm-label, .bx-tm-state')].map((w) => w.getBoundingClientRect()); return words.some((a, i) => words.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)); })()`,
        ),
        false,
        'at 300 px no words cover others',
      );
      if (process.env.SHOTS) await picture('bases-300.png');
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
