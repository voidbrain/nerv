// @ts-check
// F-130-T03: the Settings section on /full joins the real service (makeServer) and the production build (run
// `npm run build` first): the form reads the saved policy and brief, Apply writes both, Pair a device shows a code and
// its QR, Reload models answers; Italian and English, axe clean, no sideways scroll at 390 px. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const SAVED = { en: 'Settings saved.', it: 'Impostazioni salvate.' };
const SHOW_DONE = { en: 'Show done', it: 'Mostra fatti' };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T03 join: the Settings section reads and writes the service's settings (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-settings-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-settings-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:', undefined, { home });
      let schedule = { brief: '07:30', timeZone: 'Europe/Rome', channelFreshSeconds: 90 };
      Object.assign(store, {
        scheduleSettings: () => schedule,
        setScheduleSettings: (patch) => (schedule = { ...schedule, .../** @type {object} */ (patch) }),
        reloadModels: async () => ({ roles: {} }),
      });
      /** @type {unknown} */
      let saved = null;
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, {
        webRoot: root,
        language,
        timeZone: 'Europe/Rome',
        sessionFile: join(home, 'sessions.json'),
        deviceFile: join(home, 'devices.json'),
        updatePolicy: {
          enabled: false,
          channels: [],
          targets: [],
          schedule: { mode: 'notify', checkHour: 6, applyHour: 2, quietFrom: 8, quietUntil: 22 },
        },
        saveUpdatePolicy: async (p) => (saved = p),
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-settings-panel')`;
      const field = (name) => `${panel}.querySelector('[data-field="${name}"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`${field('briefAt')}?.value === '07:30'`, 30000);
          assert.deepEqual(await evaluate(`[${field('mode')}.value, ${field('checkHour')}.value]`), ['notify', '6']);
          // F-130-T38: the zone and the Telegram freshness can be changed; a wrong zone is said and saves nothing.
          assert.deepEqual(await evaluate(`[${field('timeZone')}.value, ${field('channelFreshSeconds')}.value]`), [
            'Europe/Rome',
            '90',
          ]);
          assert.match(
            await evaluate(`${panel}.querySelector('[data-testid="st-sync"]').textContent`),
            /Sync Ratio.*80%/,
          );
          const type = (/** @type {string} */ name, /** @type {string} */ value) =>
            evaluate(
              `(() => { const f = ${field(name)}; f.value = '${value}'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`,
            );
          const apply = () => evaluate(`${panel}.querySelector('[data-testid="st-save"]').click()`);
          // F-130-T48: each label stands level with its box, and the brief's switch beside its time, on a wide page and a phone.
          for (const width of [1440, 390]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            assert.deepEqual(
              await evaluate(`(() => {
                const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
                const fields = [...${panel}.querySelectorAll('.grid [data-field]')];
                const off = fields.filter((f) => {
                  const cell = f.closest('.grid > *');
                  const label = cell.previousElementSibling;
                  return label.textContent && Math.abs(mid(label) - mid(f)) > 1.5;
                });
                return off.map((f) => f.dataset.field);
              })()`),
              [],
              `level at ${width} px`,
            );
            // Automatic and the choice under it stand as close as the other rows.
            assert.ok(
              await evaluate(
                `(() => { const at = (f) => ${panel}.querySelector('[data-field=' + f + ']').getBoundingClientRect(); return at('mode').top - at('enabled').bottom < 16; })()`,
              ),
              `Automatic's row at ${width} px`,
            );
          }
          await page('Emulation.clearDeviceMetricsOverride');
          await type('channelFreshSeconds', '3600');
          assert.ok(
            await evaluate(
              `(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)(${field('channelFreshSeconds')})`,
            ),
            'the longest freshness is whole',
          );
          await type('timeZone', 'Europe/Nowhere');
          await type('channelFreshSeconds', '120');
          await apply();
          await until(
            `${panel}.querySelector('[data-testid="st-status"]').textContent.includes('Europe/Nowhere')`,
            5000,
          );
          assert.deepEqual([saved, schedule.channelFreshSeconds], [null, 90], 'nothing is saved');
          await type('timeZone', 'Europe/Lisbon');
          // Turn the brief off and Apply: the policy keeps its schedule and the brief is saved as "off".
          await evaluate(`(() => { const c = ${field('briefEnabled')}; c.click(); })()`);
          await apply();
          await until(
            `${panel}.querySelector('[data-testid="st-status"]').textContent.trim() === ${JSON.stringify(SAVED[language])}`,
            10000,
          );
          assert.deepEqual(schedule, { brief: 'off', timeZone: 'Europe/Lisbon', channelFreshSeconds: 120 });
          assert.deepEqual(/** @type {{ schedule: unknown }} */ (saved).schedule, {
            mode: 'notify',
            checkHour: 6,
            applyHour: 2,
            quietFrom: 8,
            quietUntil: 22,
          });
          // Pair a device: a code and its QR.
          await evaluate(`${panel}.querySelector('[data-testid="st-pair"]').click()`);
          await until(`!!${panel}.querySelector('[data-testid="st-code"]')?.textContent.trim()`, 10000);
          assert.equal(await evaluate(`!!${panel}.querySelector('svg.qr path')`), true);
          // F-166-T37: the Workshop's one saved Show done (live-index/views) switched from Settings too.
          const showDone = `${panel}.querySelector('[data-testid="st-show-done"] [role="switch"]')`;
          await until(`${showDone}?.getAttribute('aria-checked') === 'false'`, 10000);
          assert.equal(
            await evaluate(`${panel}.querySelector('[data-testid="st-show-done"]').textContent.trim()`),
            SHOW_DONE[language],
          );
          await evaluate(`${showDone}.click()`);
          await until(`${showDone}.getAttribute('aria-checked') === 'true'`, 5000);
          for (let i = 0; i < 50 && !store.workshopViews().get().showDone; i++)
            await new Promise((done) => setTimeout(done, 100));
          assert.equal(store.workshopViews().get().showDone, true);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-settings-panel')), { violations: [], undecided: [] }, 'axe');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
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
    },
  );
}
