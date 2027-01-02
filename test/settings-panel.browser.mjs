// @ts-check
// F-130-T03: the Settings section on /full joins the real service (makeServer) and the production build (run
// `npm run build` first): the form reads the saved policy and brief, Apply writes both, Pair a device shows a code and
// its QR, Reload models answers; Italian and English, axe clean, no sideways scroll at 390 and 320 px. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { CommonSettingsRefused } from '../src/common-settings.ts';
import { makeServer } from '../src/server.ts';
import { SETTINGS_WORDS } from '../src/settings-view.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const SAVED = { en: 'Settings saved.', it: 'Impostazioni salvate.' };
const ZONE = { en: 'Time zone', it: 'Fuso orario' };
const UPDATES = { en: 'Updates', it: 'Aggiornamenti' };
const AUTOMATIC = { en: 'Automatic', it: 'Automatici' };
/** F-130-T48: what leaves the form, is cut, or stands on two rows; `extra`: the time drawn that much wider, as on Linux. */
const FIT = (/** @type {number} */ extra) => `(() => {
  const form = document.querySelector('nerv-settings-panel form'), field = (n) => form.querySelector('[data-field=' + n + ']');
  const wider = form.appendChild(document.createElement('style'));
  wider.textContent = 'nerv-settings-panel input[type=time]::-webkit-datetime-edit { padding-right: ${extra}px }';
  const box = (e) => e.getBoundingClientRect(), mid = (n) => (box(field(n)).top + box(field(n)).bottom) / 2;
  const out = [...form.querySelectorAll('.grid *')].filter((e) => box(e).right > box(form).right + 0.5).map((e) => (e.dataset.field ?? e.textContent.trim()) + ' outside');
  for (const n of ['briefAt', ...(form.closest('.eva-old') ? ['mode'] : [])]) {
    const alone = field(n).cloneNode(true);
    alone.value = field(n).value;
    alone.style.cssText = 'position:absolute;flex:none;width:max-content;max-width:none';
    field(n).after(alone);
    if (box(field(n)).width < box(alone).width - 0.5) out.push(n + ' cut');
    alone.remove();
  }
  for (const n of ['checkHour', 'applyHour', 'quietFrom', 'quietUntil']) {
    const hour = field(n), was = hour.value;
    hour.value = '23';
    if (hour.scrollWidth > hour.clientWidth) out.push(n + ' cut');
    hour.value = was;
  }
  const devices = box(document.querySelector('nerv-settings-panel [data-testid=st-devices]'));
  if (devices.left > box(form).left + 1) out.push(...[...form.querySelectorAll('.grid *')].filter((e) => box(e).right > devices.left).map((e) => (e.dataset.field ?? e.textContent.trim()) + ' over the devices'));
  if (Math.abs(mid('briefEnabled') - mid('briefAt')) > 1.5) out.push('the brief on two rows');
  if (box(field('quietFrom').parentElement).height > box(field('quietFrom')).height * 1.5) out.push('the quiet hours on two rows');
  wider.remove();
  return out;
})()`;
const SHOW_DONE = { en: 'Show done', it: 'Mostra fatti' };
const USE_COMMON = { en: 'Remove own value', it: 'Togli il valore proprio' };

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
      let common = {
        main: false,
        mainBase: 'NERV-01',
        head: { epoch: 1, seq: 2 },
        settings: /** @type {Record<string, unknown>} */ ({
          'brief.at': { value: '07:30', from: 'common', issuer: 'NERV-01', seq: 2 },
          timeZone: { value: 'Europe/Rome', from: 'base' },
        }),
      };
      let refuse = '';
      let threshold = 80;
      const w = SETTINGS_WORDS[language];
      Object.assign(store, {
        scheduleSettings: () => schedule,
        setScheduleSettings: (patch) => {
          if (refuse) throw new Error(refuse);
          return (schedule = { ...schedule, .../** @type {object} */ (patch) });
        },
        commonSettings: async () => common,
        clearCommonOverride: async (key) => {
          if (key !== 'timeZone') throw new CommonSettingsRefused(400, 'not_allowed', 'not allowed');
          schedule = { ...schedule, timeZone: 'Europe/Berlin' };
          common = {
            ...common,
            settings: {
              ...common.settings,
              timeZone: { value: 'Europe/Berlin', from: 'common', issuer: 'NERV-01', seq: 2 },
            },
          };
          return { key: 'timeZone', cleared: true, value: 'Europe/Berlin', from: 'common', issuer: 'NERV-01', seq: 2 };
        },
        reloadModels: async () => ({ roles: {} }),
        // F-110-T08: the running gate's threshold; a raise saves, a lowering waits for the owner's card.
        nervous: {
          call: async (/** @type {string} */ method, /** @type {{ value: number }} */ params) => {
            if (method === 'policy.syncThreshold') return { syncThreshold: threshold };
            if (params.value < threshold) return { syncThreshold: threshold, pending: 'card-1' };
            return { syncThreshold: (threshold = params.value) };
          },
        },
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
          // Until both reads have come nothing can be changed or applied, and the line says why (review of #2636).
          // `cut`: a call that fails; `hang`: one that never gets an answer. The page's time limit passes in 0.3 s here.
          await page('Page.addScriptToEvaluateOnNewDocument', {
            source: `{ const send = window.fetch, wait = window.setTimeout; window.cut = 'GET settings/schedule'; window.hang = '';
              window.setTimeout = (f, ms, ...a) => wait(f, ms === 20000 ? 300 : ms, ...a);
              window.fetch = (input, init) => { const call = (init?.method ?? 'GET') + ' ' + String(input?.url ?? input).split('/api/')[1];
                return call === window.cut ? Promise.reject(new TypeError('invented')) : call === window.hang ? new Promise(() => {}) : send(input, init); }; }`,
          });
          const status = `(${panel}?.querySelector('[data-testid="st-status"]')?.textContent.trim() ?? '')`;
          const says = (/** @type {string} */ text) => until(`${status}.includes(${JSON.stringify(text)})`, 10000);
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`${status} === ${JSON.stringify(w.unread)}`, 30000);
          assert.deepEqual(
            await evaluate(
              `[${panel}.querySelector('[data-testid="st-save"]').disabled, ${field('checkHour')}.disabled]`,
            ),
            [true, true],
          );
          await evaluate(`window.cut = ''; ${panel}.querySelector('[data-testid="st-read"]').click()`);
          await until(`${field('briefAt')}?.value === '07:30' && !${field('checkHour')}.disabled`, 10000);
          assert.deepEqual(await evaluate(`[${field('mode')}.value, ${field('checkHour')}.value]`), ['notify', '6']);
          // F-130-T48: the switch says what is automatic: its row's label is part of its name.
          const { result: box } = await page('Runtime.evaluate', { expression: field('enabled') });
          const { nodes } = await page('Accessibility.getPartialAXTree', {
            objectId: box.objectId,
            fetchRelatives: false,
          });
          assert.equal(nodes[0].name.value, `${UPDATES[language]} ${AUTOMATIC[language]}`);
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
                  // On the phone the quiet hours and the brief have no room beside their label: it stands above them.
                  const above = ${width === 390} && cell.matches('.pair') && label.getBoundingClientRect().bottom <= cell.getBoundingClientRect().top;
                  return label.textContent && Math.abs(mid(above ? cell : label) - mid(f)) > 1.5;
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
          assert.deepEqual([saved], [null], 'the update schedule was not touched');
          // A zone changed elsewhere meanwhile stays when only an hour is changed here, and the form shows it.
          schedule = { ...schedule, timeZone: 'Europe/Paris' };
          await type('checkHour', '7');
          await apply();
          await says(SAVED[language]);
          assert.deepEqual(/** @type {{ schedule: unknown }} */ (saved).schedule, {
            mode: 'notify',
            checkHour: 7,
            applyHour: 2,
            quietFrom: 8,
            quietUntil: 22,
          });
          assert.deepEqual(
            [schedule.timeZone, await evaluate(`${field('timeZone')}.value`)],
            ['Europe/Paris', 'Europe/Paris'],
          );
          // Changed here and elsewhere: nothing is saved until the owner presses again.
          schedule = { ...schedule, timeZone: 'Europe/Madrid' };
          await type('timeZone', 'Europe/Lisbon');
          await apply();
          await says(w.clash(ZONE[language]));
          assert.equal(schedule.timeZone, 'Europe/Madrid');
          await apply();
          await says(SAVED[language]);
          assert.equal(schedule.timeZone, 'Europe/Lisbon');
          // The second save refused: the line says that the first one holds.
          refuse = 'Invented refusal.';
          await type('checkHour', '8');
          await type('channelFreshSeconds', '200');
          await apply();
          await says(w.partly(UPDATES[language]) + ' Invented refusal.');
          assert.equal(/** @type {{ schedule: { checkHour: number } }} */ (saved).schedule.checkHour, 8);
          refuse = '';
          // An answer that never comes: the page stops waiting and the next Apply saves what is missing.
          await evaluate(`window.hang = 'PUT settings/schedule'`);
          await apply();
          await says(w.late);
          assert.equal(await evaluate(`${panel}.querySelector('[data-testid="st-save"]').disabled`), false);
          await evaluate(`window.hang = ''`);
          await type('channelFreshSeconds', '210');
          await apply();
          await says(SAVED[language]);
          assert.equal(schedule.channelFreshSeconds, 210);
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
          // F-110-T08: the control shows the threshold in force; a raise is saved, a lowering says it waits for the card.
          const syncValue = `${panel}.querySelector('[data-testid="st-sync-value"] input')`;
          const syncStatus = `${panel}.querySelector('[data-testid="st-sync-status"]').textContent`;
          await until(`${syncValue}?.value === '80'`, 10000);
          const setSync = async (/** @type {string} */ v) => {
            await evaluate(
              `(() => { const f = ${syncValue}; f.value = '${v}'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`,
            );
            await evaluate(`${panel}.querySelector('[data-testid="st-sync-set"] button').click()`);
          };
          await setSync('90');
          await until(`${syncStatus}.includes(${JSON.stringify(w.syncSaved(90))})`, 10000);
          assert.match(await evaluate(`${panel}.querySelector('[data-testid="st-sync"]').textContent`), /90%/);
          await setSync('60');
          await until(`${syncStatus}.includes(${JSON.stringify(w.syncWaits(90, 60))})`, 10000);
          assert.equal(threshold, 90);
          await setSync('100.5');
          await until(`${syncStatus}.includes(${JSON.stringify(w.syncBad)})`, 10000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-settings-panel')), { violations: [], undecided: [] }, 'axe');
          // F-110-T09: a Bricks button stands next to the setting marked "this base" (never a "common" one) and restores the common value.
          assert.equal(await evaluate(`!!${panel}.querySelector('[data-clear-override="brief.at"]')`), false);
          assert.equal(
            await evaluate(`${panel}.querySelector('bx-button[data-clear-override="timeZone"]')?.textContent.trim()`),
            USE_COMMON[language],
          );
          await evaluate(`${panel}.querySelector('bx-button[data-clear-override="timeZone"] button').click()`);
          await until(
            `${field('timeZone')}.value === 'Europe/Berlin' && !${panel}.querySelector('[data-clear-override="timeZone"]')`,
            10000,
          );
          await says(w.cleared(ZONE[language]));
          for (const width of [390, 320]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 844,
              deviceScaleFactor: 1,
              mobile: true,
            });
            await new Promise((done) => setTimeout(done, 300));
            assert.deepEqual(
              await evaluate(`[document.documentElement.scrollWidth <= ${width}, [...${panel}.querySelectorAll('.grid > *, .grid input')]
                .filter((e) => e.getBoundingClientRect().right > ${panel}.querySelector('.grid').getBoundingClientRect().right + 0.5)
                .map((e) => e.dataset.field ?? e.textContent.trim())]`),
              [true, []],
              `no sideways scroll at ${width} px`,
            );
          }
          // F-130-T48: the brief and the quiet hours whole and on one row each, in both looks, however wide the time is drawn.
          const fits = async (/** @type {string} */ look, /** @type {number[]} */ widths) => {
            /** @type {string[]} */
            const found = [];
            for (const width of widths) {
              await page('Emulation.setDeviceMetricsOverride', {
                width,
                height: 900,
                deviceScaleFactor: 1,
                mobile: false,
              });
              await new Promise((done) => setTimeout(done, 100));
              for (const extra of [0, 18, 40])
                for (const what of await evaluate(FIT(extra))) found.push(`${look} ${width} px +${extra}: ${what}`);
            }
            assert.deepEqual(found, []);
          };
          // The widths on both sides of each limit where a label goes above its box, and the ones that were cut before.
          await fits('Simple', [320, 390, 416, 428, 1112, 1136, 1280, 1440]);
          await evaluate(
            `localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify({ theme: 'eva', mode: 'dark', accent: 'orange' }))})`,
          );
          await page('Page.reload');
          await until(`!!document.querySelector('.eva-old') && ${status} === ${JSON.stringify(w.unread)}`, 30000);
          await evaluate(`window.cut = ''; ${panel}.querySelector('[data-testid="st-read"]').click()`);
          await until(`!${field('checkHour')}.disabled`, 10000);
          await fits('Eva', [320, 390, 512, 600, 636, 648, 716, 768, 1100, 1260, 1280, 1366, 1390, 1440]);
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
