// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { axeRun, textContrast } from './fixtures/axe.mjs';
const require = createRequire(import.meta.url);
/** axe found nothing: no violation and no colour contrast it could not decide (B-154). */
const NO_FINDINGS = { violations: [], undecided: [] };
/** B-154: text over a MAGI seat is drawn over an SVG polygon, which axe cannot measure; textContrast does. */
const MAGI_SEATS = { '.mseat': 'measured by textContrast against the seat polygon fill' };
/**
 * B-154, accepted: with the opt-in EVA CRT in a dark mode, the scanline rows (2 px of every 4 px, 22 % black over text
 * and box alike) take MAGI's accent text from AA on the plain rows to 3.3–4.4:1 on the dark rows. The plain rows pass
 * AA, the CRT is off by default and the owner chose its look (docs/design/dashboard-and-native-ui.md); below this
 * floor a dark-mode CRT row still fails.
 */
const CRT_DARK_ROWS = { floor: 3 };
const chrome =
  process.env.CHROME_BIN ||
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(
    existsSync,
  );

test(
  'F-002/F-010: reliable bilingual reminder flows, local dates and responsive accessible controls',
  { timeout: 145000 },
  async (t) => {
    assert.equal(
      JSON.parse(readFileSync('angular.json', 'utf8')).projects.nerv.architect.serve.options.port,
      4318,
      'dedicated development port',
    );
    assert.ok(chrome, 'Install Chrome/Chromium or set CHROME_BIN. Run npm run build first.');
    const profile = mkdtempSync(join(tmpdir(), 'nerv-browser-'));
    const artifacts = process.env.NERV_BROWSER_ARTIFACTS;
    if (artifacts) mkdirSync(artifacts, { recursive: true });
    const store =
      /** @type {Store & Pick<import('../src/runtime-api.ts').StoreApi, 'modelUsage' | 'lilith' | 'setLanguage'>} */ (
        new Store(':memory:')
      );
    store.modelUsage = async (before, limit) => store.usage.page(before, limit);
    // Only the two reads the poll makes; the dashboard never edits memory here.
    store.lilith = /** @type {import('../src/runtime-api.ts').StoreApi['lilith']} */ ({
      list: async () => store.memory.list(),
      episodes: async () => store.memory.episodes(),
    });
    // F-167-T03: signed in, the simple page's language control saves the choice before the page follows it.
    store.setLanguage = async (language) => ({ language: language === 'en' ? 'en' : 'it' });
    const bat1 = store.batteries.register({
      packNumber: 7,
      series: 'blu',
      seriesColor: 'blu',
      brand: 'Tattu',
      batteryType: 'LiPo 6S',
      cellCount: 6,
      capacityMah: 1480,
      purchaseDate: '2026-01-10',
      initialResistanceMohm: [2.0, 2.0, 2.0, 2.0, 2.0, 2.0],
    });
    store.batteries.recordResistance(bat1.id, [2.0, 2.0, 2.0, 2.0, 2.0, 2.0], '2031-04-01T10:00:00Z');
    const bat2 = store.batteries.register({
      packNumber: 2,
      series: 'rossa',
      seriesColor: 'rossa',
      brand: 'GNB',
      batteryType: 'LiHV 3S',
      cellCount: 3,
      capacityMah: 450,
      purchaseDate: '2026-02-10',
      initialResistanceMohm: [3.1, 3.2, 3.1],
    });
    store.batteries.recordResistance(bat2.id, [3.1, 3.2, 3.1], '2031-04-01T10:00:00Z');
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: resolve('dist/web/browser'),
      language: 'en',
      timeZone: 'Europe/Rome',
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const child = spawn(
      chrome,
      [
        '--headless',
        '--use-mock-keychain',
        '--password-store=basic',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=MacAppCodeSignClone', // B-559
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let ws;
    const pending = new Map();
    let serial = 0;
    const errors = [];
    try {
      const endpoint = await new Promise((done, fail) => {
        let output = '';
        const timer = setTimeout(() => fail(new Error('Chrome startup timed out: ' + output)), 45000);
        child.once('error', (e) => {
          clearTimeout(timer);
          fail(e);
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          fail(new Error('Chrome exited: ' + code));
        });
        child.stderr.on('data', (chunk) => {
          output = (output + chunk).slice(-4000);
          const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
          if (match) {
            clearTimeout(timer);
            done(match[1]);
          }
        });
      });
      ws = new WebSocket(endpoint);
      await new Promise((done, fail) => {
        ws.once('open', done);
        ws.once('error', fail);
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.id) {
          const p = pending.get(m.id);
          if (p) {
            pending.delete(m.id);
            clearTimeout(p.timer);
            if (m.error) p.fail(new Error(JSON.stringify(m.error)));
            else p.done(m.result);
          }
        }
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails);
        if (m.method === 'Log.entryAdded' && m.params.entry.source === 'security') errors.push(m.params.entry.text);
      });
      const call = (method, params = {}, sessionId) =>
        new Promise((done, fail) => {
          const id = ++serial;
          const timer = setTimeout(() => {
            pending.delete(id);
            fail(new Error('CDP timed out: ' + method));
          }, 20000);
          pending.set(id, { done, fail, timer });
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
      const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      const page = (method, params = {}) => call(method, params, sessionId);
      const evaluate = async (expression) => {
        const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        assert.equal(r.exceptionDetails, undefined, JSON.stringify(r.exceptionDetails));
        return r.result.value;
      };
      const until = async (expression) => {
        const end = Date.now() + 15000;
        while (!(await evaluate(expression))) {
          assert.ok(Date.now() < end, 'Browser condition timed out: ' + expression);
          await new Promise((d) => setTimeout(d, 50));
        }
      };
      const viewport = async (width, height) => {
        await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      };
      const language = async (lang) => {
        await evaluate(
          `{const s=document.querySelector('select');s.value=${JSON.stringify(lang)};s.dispatchEvent(new Event('change',{bubbles:true}));}`,
        );
        await until(`document.documentElement.lang===${JSON.stringify(lang)}`);
      };
      const screenshot = async (name) => {
        if (!artifacts) return;
        const { data } = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        writeFileSync(join(artifacts, name + '.png'), Buffer.from(data, 'base64'));
      };
      await page('Page.enable');
      await page('Page.bringToFront');
      await page('Runtime.enable');
      await page('Log.enable');
      await page('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Rome' });
      await viewport(1440, 1000);
      await page('Page.navigate', { url: origin });
      await until(`document.querySelector('h1')?.textContent.includes('Your world.')`);
      await evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
      const audit = async (name) => {
        const result = await evaluate(
          `axe.run().then(r=>({violations:r.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)})),incomplete:r.incomplete.map(v=>v.id),details:r.incomplete.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,any:n.any?.map(a=>a.message)}))}))}))`,
        );
        await screenshot(name);
        assert.deepEqual(result.violations, [], name);
        assert.ok(
          result.incomplete.every((id) => id === 'label-content-name-mismatch'),
          name +
            ': unexpected manual review required: ' +
            JSON.stringify(result.incomplete) +
            ' ' +
            JSON.stringify(result.details),
        );
        t.diagnostic(name + ': axe passed; manual-review categories ' + result.incomplete.join(', '));
      };
      assert.equal(await evaluate('document.documentElement.lang'), 'en');
      assert.equal(
        await evaluate(`getComputedStyle(document.querySelector('.shell')).display`),
        'grid',
        'full stylesheet must load under the service CSP',
      );
      assert.equal(
        await evaluate(`getComputedStyle(document.querySelector('.shell')).gridTemplateColumns.split(' ').length`),
        2,
      );
      await audit('english-disconnected-desktop');
      // Verify keyboard focus separately from the platform-specific native select popup.
      await evaluate(`document.querySelectorAll('nav button')[2].focus()`);
      await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      assert.equal(
        await evaluate('document.activeElement.tagName'),
        'SELECT',
        'language selector is reachable by keyboard',
      );
      await language('it');
      await audit('italian-disconnected-desktop');
      assert.ok(await evaluate(`document.querySelector('h1').textContent.includes('Il tuo mondo.')`));
      await language('en');
      // A refused sign-in must not reveal protected reminders or enable writes.
      await evaluate(
        `document.querySelector('input[type=password]').value='wrong-token';[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Connect').click()`,
      );
      await until(
        `document.querySelector('[role=alert]')?.textContent==='Connection failed. Check the service and token.'`,
      );
      assert.equal(await evaluate(`document.querySelector('input[type="datetime-local"]')===null`), true);
      assert.equal(
        await evaluate(`document.querySelector('input[type=password]').value`),
        '',
        'credentials cleared from the control',
      );
      assert.deepEqual(
        await evaluate(
          `Promise.all(['/api/reminders','/api/inbox','/api/doctor'].map(path=>fetch(path).then(r=>r.status)))`,
        ),
        [401, 401, 401],
      );
      assert.equal(
        await evaluate(
          `fetch('/api/reminders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Unauthorized',due:'2031-04-12T09:30:00Z'})}).then(r=>r.status)`,
        ),
        401,
      );
      assert.equal(store.list().length, 0, 'unauthenticated requests cannot create reminders');
      await audit('english-refused-sign-in');
      await evaluate(
        `document.querySelector('input[type=password]').value='${token}';[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Connect').click()`,
      );
      await until(`document.querySelector('input[type="datetime-local"]')!==null`);
      await evaluate(
        `document.querySelector('input[maxlength]').value='Practice sketching / Disegno';document.querySelector('input[type="datetime-local"]').value='2031-04-12T09:30';[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Save reminder').click()`,
      );
      await until(`document.querySelector('article.reminder strong')?.textContent==='Practice sketching / Disegno'`);
      const reminder = store.list()[0];
      assert.equal(reminder.title, 'Practice sketching / Disegno');
      assert.equal(reminder.due, '2031-04-12T07:30:00.000Z', 'browser-local input converted to UTC');
      for (const lang of ['en', 'it']) {
        await language(lang);
        assert.equal(await evaluate(`document.querySelector('article.reminder strong').textContent`), reminder.title);
        assert.equal(
          await evaluate(`document.querySelector('article.reminder button').getAttribute('aria-label')`),
          (lang === 'it' ? 'Annulla' : 'Cancel') + ' ' + reminder.title,
          'graphical cancel control has its localized action and reminder name',
        );
        assert.equal(
          await evaluate(`document.querySelector('article.reminder .edit-btn').getAttribute('aria-label')`),
          (lang === 'it' ? 'Modifica' : 'Edit') + ' ' + reminder.title,
          'graphical edit control has its localized action and reminder name',
        );
        assert.equal(
          await evaluate(`document.querySelector('article.reminder .edit-btn').textContent.trim()`),
          lang === 'it' ? 'Modifica' : 'Edit',
          'visible edit button text',
        );
        assert.equal(
          await evaluate(`document.querySelector('article.reminder p').textContent`),
          // F-166-T15 (deliberate, owner 2026-12-05): a reminder's day as NERV writes every date, with its time
          lang === 'it' ? '12 apr 2031, 09:30' : '12 Apr 2031, 09:30',
        );
        assert.equal(
          await evaluate(`document.querySelector('label:has(input[type="datetime-local"]) small').textContent`),
          lang === 'it' ? 'Ora locale del browser' : 'Browser local time',
        );
        // F-008-T11: battery cards render and filter by series and type.
        await until('document.querySelectorAll("article.battery-card").length===2');
        await evaluate(
          `(()=>{const s=document.querySelector('#bat-filter-series');s.value='blu';s.dispatchEvent(new Event('change'));})()`,
        );
        await until('document.querySelectorAll("article.battery-card").length===1');
        await evaluate(
          `(()=>{const s=document.querySelector('#bat-filter-series');s.value='';s.dispatchEvent(new Event('change'));const t=document.querySelector('#bat-filter-type');t.value='LiHV 3S';t.dispatchEvent(new Event('change'));})()`,
        );
        await until('document.querySelectorAll("article.battery-card").length===1');
        await evaluate(
          `(()=>{const t=document.querySelector('#bat-filter-type');t.value='';t.dispatchEvent(new Event('change'));})()`,
        );
        await until('document.querySelectorAll("article.battery-card").length===2');
        for (const [width, height] of [
          [1440, 1000],
          [390, 844],
          [320, 740],
        ]) {
          await viewport(width, height);
          await screenshot(lang + '-layout-' + width);
          assert.equal(
            await evaluate('document.documentElement.scrollWidth<=innerWidth'),
            true,
            lang +
              ' layout at ' +
              width +
              ': ' +
              JSON.stringify(
                await evaluate(
                  `[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(0,12).map(e=>({tag:e.tagName,cls:e.className,width:e.getBoundingClientRect().width,right:e.getBoundingClientRect().right}))`,
                ),
              ),
          );
          await audit(lang + '-reminders-' + width);
        }
        await evaluate(`document.querySelectorAll('nav button')[2].click()`);
        await until(`document.querySelector('nerv-doctor-view')!==null`);
        await until(`document.querySelector('main pre')!==null`);
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'), true, lang + ' doctor layout');
        assert.equal(
          await evaluate(`document.querySelector('.doctor-overall-badge').textContent.trim()`),
          lang === 'it' ? 'Tutti i controlli superati' : 'All checks passing',
        );
        assert.ok(
          (await evaluate(`document.querySelectorAll('.doctor-check').length`)) >= 4,
          'structured doctor checks rendered',
        );
        assert.equal(
          await evaluate(`document.querySelector('.doctor-check strong').textContent.trim()`),
          lang === 'it' ? 'Central Dogma (database SQLite)' : 'Central Dogma (SQLite database)',
        );
        await evaluate(`document.querySelector('pre').focus()`);
        assert.equal(await evaluate('document.activeElement.tagName'), 'PRE');
        await audit(lang + '-doctor-mobile');

        // F-004-T03: doctor results with severity, issues and fix hints
        await evaluate(`{
          const original = window.fetch;
          window.fetch = (input, init) => String(input).includes('/api/doctor')
            ? Promise.resolve(new Response(JSON.stringify({
                database: { quick_check: 'failed' },
                processes: { nervous: 0, brain: 1234, brainAlive: false },
                routes: { local: { state: 'down', error: 'ECONNREFUSED' } },
                degraded: ['test degraded notice'],
                credentials: { admin: { ageSeconds: 864000 }, cloud: null },
                credentialFailures: { telegram: { failing: true, last: '2026-12-14T10:00:00.000Z' } }
              }), { status: 200, headers: { 'Content-Type': 'application/json', 'ngsw-bypass': '1' } }))
            : original(input, init);
          window.restoreDoctorFetch = () => { window.fetch = original; delete window.restoreDoctorFetch; };
        }`);
        await evaluate(`document.querySelector('header button').click()`);
        await until(`document.querySelector('.doctor-check.check-error')!==null`);
        assert.equal(
          await evaluate(`document.querySelector('.doctor-overall-badge').textContent.trim()`),
          lang === 'it' ? 'Rilevati problemi' : 'Issues detected',
        );
        assert.ok(
          await evaluate(
            `document.querySelector('.doctor-fix')?.textContent.includes(${JSON.stringify(lang === 'it' ? 'Esegui il controllo' : 'Run database')})`,
          ),
          'database fix hint rendered',
        );
        assert.ok(
          (await evaluate(`document.querySelectorAll('.doctor-fix').length`)) >= 3,
          'multiple fix hints rendered for issues and degraded items',
        );
        // F-138-T03: the credentials row names the refused credential and each one's age, never a value
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('.doctor-check.check-warn')].map(c=>c.textContent).find(x=>x.includes(${JSON.stringify(lang === 'it' ? 'Credenziali' : 'Credentials')}))?.match(/telegram [^·]+2026-12-14 · admin 10 d · cloud [a-z ]+/)?.[0].trim()`,
          ),
          lang === 'it'
            ? 'telegram rifiutata il 2026-12-14 · admin 10 d · cloud non impostata'
            : 'telegram refused on 2026-12-14 · admin 10 d · cloud not set',
        );
        await audit(lang + '-doctor-issues');
        await evaluate('window.restoreDoctorFetch()');
        await evaluate(`document.querySelector('header button').click()`);
        await until(`document.querySelector('.doctor-check.check-error')===null`);

        await evaluate(`document.querySelectorAll('nav button')[0].click()`);
        await until(`document.querySelector('article.reminder')!==null`);
      }
      assert.equal(store.list()[0].due, reminder.due, 'language changes do not reinterpret stored time');
      // Exercise UI -> authenticated HTTP -> SQLite, not a mocked success response.
      const save = (title, due) =>
        evaluate(
          `{document.querySelector('input[maxlength]').value=${JSON.stringify(title)};document.querySelector('input[type="datetime-local"]').value=${JSON.stringify(due)};document.querySelector('.grid .panel button').click();}`,
        );
      for (const lang of ['en', 'it']) {
        await language(lang);
        await viewport(390, 844);
        const saveError =
          lang === 'it'
            ? 'Impossibile salvare: verifica titolo e data futura.'
            : 'Could not save: check the title and future date.';
        for (const [title, due] of [
          ['', '2031-04-12T09:30'],
          ['Missing date', ''],
          ['Past date', '2020-01-01T09:30'],
        ]) {
          await evaluate(`document.querySelector('header button').click()`);
          await until(`document.querySelector('[role=alert]')===null`);
          const before = store.list().length;
          await save(title, due);
          await until(`document.querySelector('[role=alert]')?.textContent===${JSON.stringify(saveError)}`);
          assert.equal(store.list().length, before, 'invalid input never writes: ' + lang + ' ' + title);
          await audit(lang + '-invalid-' + (title || 'blank-title').replaceAll(' ', '-'));
        }
        const title = lang === 'it' ? 'Annullare questa prova' : 'Cancel this test';
        await save(title, '2031-04-13T10:00');
        await until(
          `[...document.querySelectorAll('article.reminder strong')].some(e=>e.textContent===${JSON.stringify(title)})`,
        );
        const added = store.list().find((r) => r.title === title);
        assert.ok(added);
        // A failed cancellation stays visible and retryable; it is not shown as completed.
        await evaluate(
          `{const original=window.fetch;window.fetch=(input,init)=>init?.method==='DELETE'?Promise.resolve(new Response(JSON.stringify({error:'Temporary test failure'}),{status:503,headers:{'Content-Type':'application/json'}})):original(input,init);window.restoreCoreFetch=()=>{window.fetch=original;delete window.restoreCoreFetch;};}`,
        );
        const cancel = () =>
          evaluate(
            `[...document.querySelectorAll('article.reminder')].find(e=>e.querySelector('strong').textContent===${JSON.stringify(title)}).querySelector('button').click()`,
          );
        await cancel();
        await until(
          `document.querySelector('[role=alert]')?.textContent===${JSON.stringify(lang === 'it' ? 'Impossibile annullare il promemoria.' : 'Could not cancel the reminder.')}`,
        );
        assert.equal(store.list().find((r) => r.id === added.id)?.cancelled, null);
        await audit(lang + '-cancel-failed');
        await evaluate('window.restoreCoreFetch()');
        await cancel();
        await until(
          `[...document.querySelectorAll('article.reminder')].some(e=>e.querySelector('strong').textContent===${JSON.stringify(title)}&&e.querySelector('small').textContent===${JSON.stringify(lang === 'it' ? 'Annullato' : 'Cancelled')}&&e.querySelector('button')===null)`,
        );
        assert.ok(store.list().find((r) => r.id === added.id)?.cancelled, 'browser cancellation reaches storage');
        await audit(lang + '-cancelled');

        // F-004-T02: edit reminder flow (inline form, validation, keep-as-is, error handling, successful patch, axe).
        const editTargetTitle = lang === 'it' ? 'Modificare questa voce' : 'Edit this item';
        await save(editTargetTitle, '2031-05-01T12:00');
        await until(
          `[...document.querySelectorAll('article.reminder strong')].some(e=>e.textContent===${JSON.stringify(editTargetTitle)})`,
        );
        const target = store.list().find((r) => r.title === editTargetTitle);
        assert.ok(target);

        const editBtn = () =>
          evaluate(
            `[...document.querySelectorAll('article.reminder')].find(e=>e.querySelector('strong')?.textContent===${JSON.stringify(editTargetTitle)}).querySelector('.edit-btn').click()`,
          );
        await editBtn();
        await until(`document.querySelector('article.reminder.editing')!==null`);
        assert.equal(
          await evaluate(`document.querySelector('.rem-edit input[type=text]').value`),
          editTargetTitle,
          'prefilled title in edit form',
        );
        assert.equal(
          await evaluate(`document.querySelector('.rem-edit input[type=datetime-local]').value`),
          '2031-05-01T12:00',
          'prefilled local time in edit form',
        );
        await audit(lang + '-reminder-editing');

        // Cancel edit ("Keep as is") restores normal view and focus
        await evaluate(`document.querySelector('.rem-edit .keep-btn').click()`);
        await until(`document.querySelector('article.reminder.editing')===null`);
        const editLabel = (lang === 'it' ? 'Modifica ' : 'Edit ') + editTargetTitle;
        await until(`document.activeElement?.getAttribute('aria-label')===${JSON.stringify(editLabel)}`);
        assert.equal(
          await evaluate(`document.activeElement?.getAttribute('aria-label')`),
          editLabel,
          'focus restored to edit button after keep as is',
        );

        // Edit with invalid input shows error and does not update store
        await editBtn();
        await until(`document.querySelector('article.reminder.editing')!==null`);
        await evaluate(
          `{const input=document.querySelector('.rem-edit input[type=text]');input.value='';input.dispatchEvent(new Event('input'));document.querySelector('.rem-edit .save-btn').click();}`,
        );
        await until(`document.querySelector('[role=alert]')?.textContent===${JSON.stringify(saveError)}`);
        assert.equal(store.list().find((r) => r.id === target.id)?.title, editTargetTitle, 'blank edit title rejected');

        // Failed PATCH (e.g. 500) shows editError
        await evaluate(
          `{const original=window.fetch;window.fetch=(input,init)=>init?.method==='PATCH'?Promise.resolve(new Response(JSON.stringify({error:'Server error'}),{status:500,headers:{'Content-Type':'application/json'}})):original(input,init);window.restorePatchFetch=()=>{window.fetch=original;delete window.restorePatchFetch;};}`,
        );
        const updatedTitle = editTargetTitle + ' (updated)';
        await evaluate(
          `{const input=document.querySelector('.rem-edit input[type=text]');input.value=${JSON.stringify(updatedTitle)};input.dispatchEvent(new Event('input'));document.querySelector('.rem-edit .save-btn').click();}`,
        );
        const editError = lang === 'it' ? 'Impossibile aggiornare il promemoria.' : 'Could not update the reminder.';
        await until(`document.querySelector('[role=alert]')?.textContent===${JSON.stringify(editError)}`);
        assert.equal(
          store.list().find((r) => r.id === target.id)?.title,
          editTargetTitle,
          'failed PATCH does not update storage',
        );
        await evaluate('window.restorePatchFetch()');

        // Successful edit
        await evaluate(`document.querySelector('.rem-edit .save-btn').click()`);
        await until(`document.querySelector('article.reminder.editing')===null`);
        await until(
          `[...document.querySelectorAll('article.reminder strong')].some(e=>e.textContent===${JSON.stringify(updatedTitle)})`,
        );
        assert.equal(
          store.list().find((r) => r.id === target.id)?.title,
          updatedTitle,
          'storage reflects updated title',
        );
        await audit(lang + '-reminder-edited');

        // Clean up the edited reminder with cancel
        const cancelEdited = () =>
          evaluate(
            `[...document.querySelectorAll('article.reminder')].find(e=>e.querySelector('strong')?.textContent===${JSON.stringify(updatedTitle)}).querySelector('button').click()`,
          );
        await cancelEdited();
        await until(
          `[...document.querySelectorAll('article.reminder')].some(e=>e.querySelector('strong')?.textContent===${JSON.stringify(updatedTitle)}&&e.querySelector('small')?.textContent===${JSON.stringify(lang === 'it' ? 'Annullato' : 'Cancelled')}&&e.querySelector('button')===null)`,
        );
      }
      // Cancel the original example too, then advance only the test store clock.
      await evaluate(`document.querySelector('article.reminder button').click()`);
      await until(`document.querySelectorAll('article.reminder button').length===0`);
      assert.equal(store.tick(new Date('2031-04-14T00:00:00Z')), 0, 'cancelled reminders never enter the inbox');
      assert.equal(store.inbox().length, 0);
      const deliveredTitle = '<img src=x onerror="throw new Error(1)"> Inbox test';
      const delivered = store.add(deliveredTitle, '2031-04-15T08:00:00Z', new Date('2031-04-14T00:00:00Z'));
      assert.equal(store.tick(new Date('2031-04-16T00:00:00Z')), 1);
      assert.equal(store.tick(new Date('2031-04-16T00:00:00Z')), 0);
      // F-043-T03: workspace displays all-day, from-to, from and until reminder kinds in EN and IT.
      const kindNow = new Date('2031-04-16T00:00:00Z');
      const kindAllDay = store.add('Kind all-day', '2031-06-10T08:00:00Z', kindNow, { kind: 'all-day' });
      const kindFromTo = store.add('Kind from-to', '2031-06-11T10:00:00Z', kindNow, {
        kind: 'from-to',
        end: '2031-06-11T12:00:00Z',
      });
      const kindFrom = store.add('Kind from', '2031-06-12T15:00:00Z', kindNow, { kind: 'from' });
      const kindUntil = store.add('Kind until', '2031-06-13T17:00:00Z', kindNow, {
        kind: 'until',
        end: '2031-06-13T18:00:00Z',
      });
      for (const lang of ['en', 'it']) {
        await language(lang);
        if (lang === 'en') {
          // The inbox answers before the reminders: its row stands on screen until their list pushes it down.
          await evaluate(
            `{const send=window.fetch;window.restoreFetch=()=>{window.fetch=send};window.fetch=async(...a)=>{const r=await send(...a);if(String(a[0]).includes('reminders'))await new Promise(d=>setTimeout(d,500));return r};scrollBy(0,document.querySelector('.inbox p').getBoundingClientRect().top-innerHeight+150)}`,
          );
          await evaluate(`document.querySelector('header button').click()`);
          const row = `[...document.querySelectorAll('.inbox p')].find(e=>e.textContent.includes(${JSON.stringify(deliveredTitle)}))`;
          await until(`${row}!==undefined`);
          assert.equal(await evaluate(`${row}.getBoundingClientRect().bottom<innerHeight`), true, 'on screen at first');
          await until(`${row}.getBoundingClientRect().top>innerHeight`);
          await new Promise((done) => setTimeout(done, 1200));
          assert.equal(
            store.inbox().find((d) => d.reminder_id === delivered.id)?.read_at ?? null,
            null,
            'an inbox row on screen for a moment is not read',
          );
          // A row on screen in a hidden tab is not read either.
          const visibility = (state) =>
            evaluate(
              `Object.defineProperty(document,'visibilityState',{configurable:true,value:'${state}'});document.dispatchEvent(new Event('visibilitychange'))`,
            );
          await visibility('hidden');
          await evaluate(`${row}.scrollIntoView()`);
          await new Promise((done) => setTimeout(done, 1200));
          assert.equal(
            store.inbox().find((d) => d.reminder_id === delivered.id)?.read_at ?? null,
            null,
            'an inbox row in a hidden tab is not read',
          );
          await evaluate('scrollTo(0,0)');
          await new Promise((done) => setTimeout(done, 200));
          await visibility('visible');
          await evaluate('delete document.visibilityState');
          await evaluate('window.restoreFetch()');
        }
        await evaluate(`document.querySelector('header button').click()`);
        await until(`document.querySelector('.inbox').textContent.includes(${JSON.stringify(deliveredTitle)})`);
        assert.equal(await evaluate(`document.querySelectorAll('.inbox p').length`), 1, 'one local delivery shown');
        if (lang === 'en') {
          // B-149: an inbox row counts as read only once it is on screen in a visible page (the Telegram fallback
          // then skips it). At 390×844 the inbox sits below the reminders.
          const readAt = () => store.inbox().find((d) => d.reminder_id === delivered.id)?.read_at ?? null;
          await evaluate('scrollTo(0,0)');
          assert.equal(
            await evaluate(`document.querySelector('.inbox p').getBoundingClientRect().top>innerHeight`),
            true,
            'the inbox starts below the fold',
          );
          await new Promise((done) => setTimeout(done, 500));
          assert.equal(readAt(), null, 'B-149: an inbox row off screen is not read');
          await evaluate(`document.querySelector('.inbox p').scrollIntoView()`);
          for (let n = 0; n < 100 && !readAt(); n++) await new Promise((done) => setTimeout(done, 50));
          assert.ok(readAt(), 'B-149: an inbox row scrolled on screen is marked read');
          await evaluate('scrollTo(0,0)');
        }
        assert.equal(await evaluate(`document.querySelector('.inbox img')===null`), true, 'owner content remains text');
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('article.reminder')].find(e=>e.querySelector('strong').textContent===${JSON.stringify(deliveredTitle)}).querySelector('small').textContent`,
          ),
          lang === 'it' ? 'Nella casella' : 'In your inbox',
        );
        const textOf = (title) =>
          evaluate(
            `[...document.querySelectorAll('article.reminder')].find(e=>e.querySelector('strong').textContent===${JSON.stringify(title)})?.querySelector('p')?.textContent`,
          );
        assert.match(await textOf('Kind all-day'), lang === 'it' ? /tutto il giorno/ : /all day/);
        assert.match(await textOf('Kind from-to'), /–/);
        assert.match(await textOf('Kind from'), lang === 'it' ? /dalle / : /from /);
        assert.match(await textOf('Kind until'), lang === 'it' ? /entro le / : /until /);
        await audit(lang + '-local-inbox');
      }
      for (const r of [kindAllDay, kindFromTo, kindFrom, kindUntil]) store.cancel(r.id);
      assert.ok(store.list().find((r) => r.id === delivered.id)?.delivered);

      // Real paged UI -> HTTP -> SQLite traversal, including controls and focus in both languages.
      for (let n = 0; n < 25; n++) {
        store.add('Page reminder ' + n, '2035-01-01T00:00:00Z');
        store.addBrief('Page brief ' + n);
      }
      for (const lang of ['en', 'it']) {
        await language(lang);
        await evaluate(`document.querySelector('header button').click()`);
        await until(
          `document.querySelectorAll('article.reminder').length===20&&document.querySelectorAll('.inbox p').length===20`,
        );
        const groups =
          lang === 'en' ? ['Reminder pages', 'Inbox pages'] : ['Pagine dei promemoria', 'Pagine della posta'];
        for (const [index, group] of groups.entries()) {
          const selector = `[role=group][aria-label="${group}"]`;
          const first = await evaluate(
            index === 0
              ? `document.querySelector('article.reminder strong').textContent`
              : `document.querySelector('.inbox p').textContent`,
          );
          // Existing rows can still be visible while the shared paging guard is busy after Refresh/language change.
          await until(
            `document.querySelector('${selector} button:last-child').getAttribute('aria-disabled')==='false'`,
          );
          await evaluate(
            `document.querySelector('${selector} button:last-child').focus();document.activeElement.click()`,
          );
          await until(
            `!document.querySelector('${selector} button:first-child').disabled&&document.querySelector('${selector} button:first-child').getAttribute('aria-disabled')==='false'`,
          );
          assert.equal(
            await evaluate(`document.activeElement.closest('[role=group]')?.getAttribute('aria-label')`),
            group,
            'keyboard focus stays in the active pager',
          );
          assert.notEqual(
            await evaluate(
              index === 0
                ? `document.querySelector('article.reminder strong').textContent`
                : `document.querySelector('.inbox p').textContent`,
            ),
            first,
          );
          await evaluate(`document.querySelector('${selector} button:first-child').click()`);
          await until(
            `document.querySelector('${selector} button:first-child').disabled&&document.querySelector('${selector} button:last-child').getAttribute('aria-disabled')==='false'`,
          );
          assert.equal(
            await evaluate(
              index === 0
                ? `document.querySelector('article.reminder strong').textContent`
                : `document.querySelector('.inbox p').textContent`,
            ),
            first,
          );
        }
        await audit(lang + '-history-pages');
      }

      // F-004-T04: GenUI schema-validated registered component renderer
      // 1. Initial valid status surface rendered through bricks' bx-surface, its state said with the label
      await until(`document.querySelector('bx-surface bx-status-card')!==null`);
      assert.match(
        await evaluate(`document.querySelector('bx-surface bx-status-card').textContent`),
        /(Status|Stato): /,
        'status card rendered with validated props and the status label',
      );

      // 2. Extensible catalog: switch to registered notice card
      await evaluate(
        `window.__nervSetSurface({ version: 1, component: 'nerv-notice-card', props: { topic: 'Subsystem', message: 'Operational snapshot verified.', tone: 'info' } })`,
      );
      await until(`document.querySelector('bx-surface bx-notice-card')!==null`);
      assert.match(
        await evaluate(`document.querySelector('bx-surface bx-notice-card').textContent`),
        /Subsystem[\s\S]*Operational snapshot verified\./,
      );

      // 3. Reject arbitrary unregistered component name
      await evaluate(`window.__nervSetSurface({ version: 1, component: 'script', props: { src: 'evil.js' } })`);
      await until(`document.querySelector('bx-surface bx-status-card')===null`);
      assert.equal(await evaluate(`document.querySelector('bx-surface script')`), null);
      assert.ok(
        await evaluate(`window.__nervSurfaceRejections.some(r => r.reason.includes('Unregistered component'))`),
        'unregistered component rejection logged',
      );

      // 4. Reject arbitrary code payload
      await evaluate(
        `window.__nervSetSurface({ version: 1, component: 'nerv-status-card', props: { title: 't', detail: 'd', status: 'ok' }, code: 'alert(1)' })`,
      );
      await until(`window.__nervSurfaceRejections.some(r => r.raw.code === 'alert(1)')`);
      assert.ok(
        await evaluate(`document.querySelector('bx-surface').textContent.includes(${JSON.stringify('REJECTED')})`),
        'code payload rejected on screen',
      );

      // 5. Reject arbitrary action payload
      await evaluate(
        `window.__nervSetSurface({ version: 1, component: 'nerv-status-card', props: { title: 't', detail: 'd', status: 'ok' }, action: 'reboot' })`,
      );
      await until(`window.__nervSurfaceRejections.some(r => r.raw.action === 'reboot')`);

      // 6. Accessible rejection alert passes AXE
      await audit('genui-rejected-surface');

      // 6b. F-082-T02: Checklist card renders, toggles item, updates UI, and passes AXE
      await evaluate(
        `window.__nervSetSurface({ version: 1, component: 'nerv-checklist-card', props: { listId: 'lst_demo', name: 'Shopping', items: [{ id: 'li_1', text: 'Milk', done: false }, { id: 'li_2', text: 'Pasta', done: true }] } })`,
      );
      await until(`document.querySelector('bx-surface bx-checklist-card')!==null`);
      assert.equal(
        await evaluate(`document.querySelector('bx-checklist-card .bx-checklist-card-name').textContent`),
        'Shopping',
      );
      await evaluate(`document.querySelector('bx-checklist-card input[type="checkbox"]').click()`);
      await until(`document.querySelector('bx-checklist-card [role="status"]').textContent === '2/2'`);
      await audit('genui-checklist-card');

      // 6c. F-083-T03: Recipe card renders the saved text verbatim and passes AXE
      await evaluate(
        `window.__nervSetSurface({ version: 1, component: 'nerv-recipe-card', props: { title: 'Oat cake', category: 'recipes', body: '200 g oats\\n100 ml water', working: '100 g oats -> 50 ml water' } })`,
      );
      await until(`document.querySelector('bx-surface bx-recipe-card')!==null`);
      assert.match(await evaluate(`document.querySelector('bx-recipe-card pre').textContent`), /200 g oats/);
      await audit('genui-recipe-card');

      // 7. Reset back to valid surface
      await evaluate(`window.__nervSetSurface(null)`);
      await until(`document.querySelector('bx-surface bx-status-card')!==null`);

      // F-004-T05: Web push subscription and delivery in the workspace
      // Mock PushManager in headless Chrome where external FCM servers are unreachable
      await evaluate(`(() => {
        let currentSub = null;
        const mockPushManager = {
          getSubscription: async () => currentSub,
          subscribe: async (opts) => {
            currentSub = {
              endpoint: window.location.origin + '/mock-push-endpoint/' + Math.random().toString(36).slice(2),
              unsubscribe: async () => { currentSub = null; return true; },
              toJSON: () => ({
                endpoint: currentSub.endpoint,
                keys: {
                  p256dh: 'BIiSg_bF84f_w5pY51_mock_p256dh_key_base64url',
                  auth: 'mock_auth_secret_16'
                }
              })
            };
            return currentSub;
          }
        };
        const mockRegistration = {
          pushManager: mockPushManager,
          showNotification: async (title, opts) => {}
        };
        Object.defineProperty(navigator.serviceWorker, 'ready', {
          configurable: true,
          get: () => Promise.resolve(mockRegistration)
        });
        window.Notification = {
          permission: 'granted',
          requestPermission: async () => 'granted'
        };
        window.PushManager = function() {};
        window.__nervApp.pushSupported.set(true);
      })()`);

      // Refresh push subscription check
      await evaluate(`window.__nervApp.checkPushSubscription()`);
      await until(`document.querySelector('button.push-toggle') !== null`);

      // 1. Initial state: inactive
      assert.equal(
        await evaluate(`document.querySelector('button.push-toggle').getAttribute('aria-pressed')`),
        'false',
        'push toggle initially aria-pressed=false',
      );
      assert.equal(await evaluate(`window.__nervApp.pushSubscribed()`), false, 'pushSubscribed is false initially');
      await audit('push-toggle-inactive');

      // 2. Click to subscribe
      await evaluate(`document.querySelector('button.push-toggle').click()`);
      await until(`window.__nervApp.pushSubscribed() === true`);
      assert.equal(
        await evaluate(`document.querySelector('button.push-toggle').getAttribute('aria-pressed')`),
        'true',
        'push toggle aria-pressed=true after subscription',
      );
      assert.equal(store.listPushSubscriptions().length, 1, 'subscription stored in sqlite');
      await audit('push-toggle-active');

      // 3. Click to unsubscribe
      await evaluate(`document.querySelector('button.push-toggle').click()`);
      await until(`window.__nervApp.pushSubscribed() === false`);
      assert.equal(
        await evaluate(`document.querySelector('button.push-toggle').getAttribute('aria-pressed')`),
        'false',
        'push toggle aria-pressed=false after unsubscribe',
      );
      assert.equal(store.listPushSubscriptions().length, 0, 'subscription removed from sqlite');

      // F-019: shipped /dashboard accounting, keyboard pager, mobile layout and actual change notifications.
      /** @type {import('../src/model-usage.ts').Price} */
      const price = {
        route: 'cloud',
        model: 'actual-model',
        currency: 'USD',
        source: 'https://provider.example/pricing',
        asOf: '2026-11-07',
        input: 2,
        output: 10,
        cacheRead: 1,
        cacheWrite: 3,
      };
      for (let n = 0; n < 7; n++) {
        const id = store.usage.begin('misato.step');
        if (n !== 6)
          store.usage.finish(
            id,
            {
              route: 'cloud',
              requestedModel: 'requested-model',
              returnedModel: 'actual-model',
              inputTokens: 100,
              outputTokens: 20,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              durationMs: 30,
              outcome: 'success',
            },
            [price],
          );
      }
      store.memory.add('accounting-lilith fact', 'owner');
      const listAdded = store.lists.addItems('shopping', ['milk', 'pasta']);
      const listView = store.lists.show('shopping');
      assert.ok(listView, 'the shopping list exists');
      const { toChecklistSurface } = await import('../src/lists.ts');
      const listTime = new Date(Date.now() - 5000);
      const listSortie = store.ledger.openSortie('misato', 'Show shopping list', 'trusted', listTime);
      store.ledger.note(
        listSortie,
        'misato.request',
        { text: 'show shopping list', conversation: 'dashboard' },
        listTime,
      );
      store.ledger.note(
        listSortie,
        'misato.step',
        {
          step: {
            outcome: 'grant',
            tool: 'lists.show',
            args: { list: 'shopping' },
            result: { ...listView, surface: toChecklistSurface(listView) },
          },
        },
        listTime,
      );
      store.ledger.reply(listSortie, 'Here is your shopping list.', listTime);
      const evaWithInst = store.ledger.openSortie('misato', 'EVA instance fixture', 'trusted');
      store.ledger.note(evaWithInst, 'misato.request', { text: 'EVA instance fixture', conversation: 'dashboard' });
      const evaProp1 = store.ledger.propose(evaWithInst, {
        tool: 'notes.read',
        args: { path: 'a', limit: 1 },
        stage: 'test',
      });
      store.ledger.finished(evaWithInst, evaProp1.actionId, 'notes.read', { result: { ok: true } }, new Date(), 21, {
        jobId: 'job-browser-1',
        evaClass: 'eva-01',
        pilot: 'mail-brief',
      });
      store.ledger.reply(evaWithInst, 'Done.');

      const evaNoInst = store.ledger.openSortie('misato', 'EVA no instance fixture', 'trusted');
      store.ledger.note(evaNoInst, 'misato.request', { text: 'EVA no instance fixture', conversation: 'dashboard' });
      const evaProp2 = store.ledger.propose(evaNoInst, {
        tool: 'notes.read',
        args: { path: 'b', limit: 1 },
        stage: 'test',
      });
      store.ledger.finished(evaNoInst, evaProp2.actionId, 'notes.read', { result: { ok: true } }, new Date(), 11);
      store.ledger.reply(evaNoInst, 'Done.');

      const advised = store.ledger.openSortie('misato', 'Advice route fixture', 'trusted');
      store.ledger.note(advised, 'misato.request', { text: 'Advice route fixture', conversation: 'dashboard' });
      store.ledger.note(advised, 'misato.consult', {
        advice: 'Use the requested local reminder tool only.',
        model: 'fixture-adviser',
      });
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await viewport(1440, 1000);
      await page('Page.navigate', { url: origin + '/dashboard/#code=' + login.code });
      await until(
        `document.querySelector('.banner')?.textContent.includes('LIVE ·')&&!document.querySelector('.banner')?.textContent.includes('SIGNING IN')`,
      );
      await until(
        `document.querySelector('.snode[data-n="consult"]').classList.contains('done')&&document.querySelector('#edges path.loop.passed')`,
      );
      assert.equal(
        await evaluate(
          `(()=>{const probe=document.createElement('i');probe.style.color='var(--ok)';document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return getComputedStyle(document.querySelector('#edges path.loop.passed')).stroke===expected})()`,
        ),
        true,
        'completed advice route is painted as passed',
      );
      await screenshot('dashboard-advise-route');
      // F-082-T05: dashboard chat renders the checklist card and ticking it updates the store.
      await until(`document.querySelector('#log .checklist-card input[data-checklist-toggle]')!==null`);
      const milkItemId = listAdded.items[0].id;
      await evaluate(
        `document.querySelector('#log .checklist-card input[data-checklist-toggle="${milkItemId}"]')?.click()`,
      );
      await until(
        `document.querySelector('#log .checklist-card input[data-checklist-toggle="${milkItemId}"]:not(:disabled)')?.checked===true`,
      );
      const updatedList = store.lists.show('shopping');
      assert.equal(
        updatedList?.items.find((x) => x.id === milkItemId)?.done,
        true,
        'ticking dashboard chat checklist updates store',
      );
      // F-051-T06: Sephirot EVA cage shows recorded pilot + instance, and 'none' when absent.
      await evaluate(`document.querySelector('[data-s="S-${evaWithInst.slice(0, 4).toUpperCase()}"]')?.click()`);
      await until(
        `document.querySelector('#sd-eva')?.textContent.includes('pilot mail-brief · EVA-01 (job-browser-1)')`,
      );
      await evaluate(`document.querySelector('[data-s="S-${evaNoInst.slice(0, 4).toUpperCase()}"]')?.click()`);
      await until(`document.querySelector('#sd-eva')?.textContent.includes('pilot none · instance none')`);
      // F-057: exercise the actual header button and browser clipboard, not only the helper.
      await until(`document.querySelector('#build').dataset.commit.length>=7`);
      const reportedBuild = await (
        await fetch(origin + '/api/doctor', { headers: { authorization: 'Bearer ' + token } })
      ).json();
      const runningCommit = reportedBuild.build.shortCommit;
      assert.match(runningCommit, /^[0-9a-f]{4,40}$/);
      assert.equal(
        await evaluate(`document.querySelector('#build').dataset.copyCommit`),
        runningCommit,
        'button uses the server’s Git-verified ID',
      );
      await call('Browser.grantPermissions', {
        origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      });
      await evaluate(`document.querySelector('#build').click()`);
      assert.equal(
        await evaluate(`navigator.clipboard.readText()`),
        runningCommit,
        'header copies Git’s unique running commit',
      );
      assert.equal(
        await evaluate(`document.querySelector('#build').title`),
        'Commit ' + runningCommit + ' · click to copy',
        'hover and clipboard use the same identifier',
      );
      // F-053: sparse dynamic noise is decorative and opt-in; reduced motion stops and clears it.
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.crt-noise')).display`), 'none');
      await evaluate(`document.querySelector('#btn-crt').click()`);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.crt-noise')).display`), 'block');
      assert.equal(await evaluate(`document.querySelector('.crt-noise').getAttribute('aria-hidden')`), 'true');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.wrap')).animationDuration`), '31s');
      assert.equal(
        await evaluate(
          `(()=>{const probe=document.createElement('i');probe.style.color='var(--eva01)';document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return getComputedStyle(document.querySelector('#magi-big')).borderTopColor===expected})()`,
        ),
        true,
        'MAGI has its violet identity',
      );
      await evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
      await evaluate(
        `{const flicker=document.querySelector('.wrap').getAnimations().find(a=>a.animationName==='crt-flicker');flicker.pause();flicker.currentTime=0}`,
      );
      // B-592: the picked sortie replays step by step, and its result is a dash until the replay reaches the MAGI:
      // measure once the pattern and the reason are there, whatever the machine's speed.
      await until(
        `!state.replay&&!!document.querySelector('#mres-pattern .badge')&&document.querySelector('#mres-reason').textContent.trim().length>1`,
      );
      assert.deepEqual(await evaluate(axeRun('.s-magi', MAGI_SEATS)), NO_FINDINGS, 'MAGI axe with CRT');
      // B-154: MAGI in every Theme · Mode · Colour, CRT off and on (its flicker paused outside a dip, B-592), with each
      // seat verdict. axe cannot measure text over the seat polygons (SVG), so textContrast measures it, and the
      // timeline with its MAGI step, through the CRT scanline rows.
      const pick = async (id, value) => {
        await evaluate(
          `(()=>{const s=document.getElementById('${id}');s.value='${value}';s.dispatchEvent(new Event('change'))})()`,
        );
        await new Promise((done) => setTimeout(done, 60));
      };
      // Transitions off while measuring: a seat's fill fades over 0.2 s, so a reading right after a change is mid-fade.
      await evaluate(
        `{const s=document.createElement('style');s.id='b154-still';s.textContent='*,*::before,*::after{transition:none!important}';document.head.append(s)}`,
      );
      const verdicts = await evaluate(
        `[...document.querySelectorAll('#magi-big .mseat, .tmagi .tseat')].map(e=>[e.dataset.v ?? null, e.className])`,
      );
      for (const theme of ['eva', 'simple'])
        for (const mode of ['dark', 'light'])
          for (const accent of ['orange', 'blue', 'green', 'violet', 'ochre', 'mono'])
            for (const crt of theme === 'eva' ? [false, true] : [false]) {
              await pick('theme', theme);
              await pick('mode', mode);
              await pick('accent', accent);
              if ((await evaluate(`document.body.classList.contains('crt-on')`)) !== crt)
                await evaluate(`document.querySelector('#btn-crt').click()`);
              if (crt)
                await evaluate(
                  `{const flicker=document.querySelector('.wrap').getAnimations().find(a=>a.animationName==='crt-flicker');if(flicker){flicker.pause();flicker.currentTime=0}}`,
                );
              for (const vote of ['none', 'approve', 'reject', 'pending', 'abstain']) {
                await evaluate(
                  `document.querySelectorAll('#magi-big .mseat').forEach(s=>s.dataset.v='${vote}');document.querySelectorAll('.tmagi .tseat').forEach(s=>s.className='tseat ${vote}')`,
                );
                const name = `MAGI ${theme} · ${mode} · ${accent}${crt ? ' · CRT' : ''} · ${vote}`;
                assert.deepEqual(await evaluate(axeRun('.s-magi', MAGI_SEATS)), NO_FINDINGS, name + ' axe');
                const low = [
                  ...(await evaluate(textContrast('.s-magi'))),
                  ...(await evaluate(textContrast('#timeline'))),
                ].filter((f) => !(crt && mode === 'dark' && f.ratio >= CRT_DARK_ROWS.floor));
                assert.deepEqual(low, [], name + ' text contrast');
              }
            }
      await evaluate(`document.getElementById('b154-still').remove()`);
      await evaluate(
        `(${JSON.stringify(verdicts)}).forEach(([v,c],i)=>{const e=document.querySelectorAll('#magi-big .mseat, .tmagi .tseat')[i];if(v!==null)e.dataset.v=v;e.className=c})`,
      );
      await pick('theme', 'eva');
      await pick('mode', 'dark');
      await pick('accent', 'orange');
      if (!(await evaluate(`document.body.classList.contains('crt-on')`)))
        await evaluate(`document.querySelector('#btn-crt').click()`);
      await evaluate(
        `{const flicker=document.querySelector('.wrap').getAnimations().find(a=>a.animationName==='crt-flicker');flicker.pause();flicker.currentTime=21100}`,
      );
      await until(`document.querySelector('.crt-band-a').getAnimations().length===1`);
      assert.ok(
        await evaluate(`document.querySelector('.crt-band-a').getAnimations()[0].effect.getTiming().duration>=4500`),
        'randomized band motion is running',
      );
      await until(`document.querySelector('.crt-noise').width===innerWidth`);
      await evaluate(`window.crtNoiseFrameForTest=document.querySelector('.crt-noise').toDataURL()`);
      await until(`document.querySelector('.crt-noise').toDataURL()!==window.crtNoiseFrameForTest`);
      const density = await evaluate(
        `(()=>{const c=document.querySelector('.crt-noise'),data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let count=0;for(let i=3;i<data.length;i+=4)if(data[i])count++;return count/(c.width*c.height)})()`,
      );
      assert.ok(density > 0 && density <= 0.001, 'dynamic specks cover under 0.1% of the canvas; no matte field');
      await screenshot('dashboard-crt-on');
      await evaluate(`document.querySelector('.wrap').getAnimations().find(a=>a.animationName==='crt-flicker').play()`);
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.wrap')).animationName`), 'none');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.crt-band')).display`), 'none');
      await until(
        `crtMotionPreference.matches&&!crtMotionActive&&document.querySelector('.crt-band-a').getAnimations().length===0`,
      );
      assert.equal(
        await evaluate(`document.querySelector('.crt-band-b').getAnimations().length`),
        0,
        'reduced motion cancels both JavaScript animations',
      );
      assert.equal(
        await evaluate(
          `(()=>{const c=document.querySelector('.crt-noise');return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3&&v>0)})()`,
        ),
        false,
        'reduced motion clears all noise pixels',
      );
      await screenshot('dashboard-crt-reduced-motion');
      await page('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      try {
        await until(`!crtMotionPreference.matches&&document.querySelector('.crt-band-a').getAnimations().length===1`);
      } catch (error) {
        t.diagnostic(
          JSON.stringify(
            await evaluate(
              `({reduced:crtMotionPreference.matches,on:state.crt,theme:state.theme,hidden:document.hidden,generation:crtGeneration,bands:crtMotion.map(b=>({timer:b.timer,animation:!!b.animation})),lastFrame,now:performance.now(),animations:document.querySelector('.crt-band-a').getAnimations().map(a=>a.playState)})`,
            ),
          ),
        );
        t.diagnostic(JSON.stringify(errors));
        throw error;
      }
      await evaluate(
        `{const select=document.querySelector('#theme');select.value='simple';select.dispatchEvent(new Event('change',{bubbles:true}))}`,
      );
      assert.equal(
        await evaluate(`document.querySelector('.crt-band-a').getAnimations().length`),
        0,
        'Simple theme cancels band motion',
      );
      await evaluate(
        `{const select=document.querySelector('#theme');select.value='eva';select.dispatchEvent(new Event('change',{bubbles:true}))}`,
      );
      await until(`document.querySelector('.crt-band-a').getAnimations().length===1`);
      await evaluate(`document.querySelector('#btn-crt').click()`);
      assert.equal(
        await evaluate(`document.querySelector('.crt-band-a').getAnimations().length`),
        0,
        'turning CRT off cancels bands',
      );
      await evaluate(`document.querySelector('#tab-battery').click()`);
      await until(`document.querySelector('#budget-sub')?.textContent.includes('5 calls')`);
      assert.equal(await evaluate(`location.hash`), '', 'login code removed');
      assert.match(await evaluate(`document.querySelector('#budget').textContent`), /actual-model/);
      assert.match(await evaluate(`document.querySelector('#budget').textContent`), /requested-model/);
      assert.match(await evaluate(`document.querySelector('#budget').textContent`), /Outcome and usage unknown/);
      assert.match(await evaluate(`document.querySelector('#budget').textContent`), /price as of 2026-11-07/);
      assert.doesNotMatch(
        await evaluate(`document.querySelector('#budget').textContent`),
        /S² free|Cost tracking planned/,
      );
      await evaluate(`document.querySelector('[data-usage-page="older"]').focus();document.activeElement.click()`);
      await until(`document.querySelector('#budget-sub')?.textContent.includes('2 calls')`);
      assert.equal(await evaluate(`document.activeElement.dataset.usagePage`), 'newer');
      await evaluate(`document.querySelector('[data-usage-page="newer"]').click()`);
      await until(`document.querySelector('#budget-sub')?.textContent.includes('5 calls')`);
      await evaluate(`document.querySelector('#p-budget').focus()`);
      await evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
      for (const width of [1440, 390]) {
        await viewport(width, 1000);
        assert.deepEqual(await evaluate(axeRun('#p-budget')), NO_FINDINGS, 'Battery axe ' + width);
        assert.equal(
          await evaluate(`document.documentElement.scrollWidth<=innerWidth`),
          true,
          'dashboard accounting width ' + width,
        );
        await screenshot('dashboard-accounting-' + width);
      }
      // F-054-T03: Chronicle tab in #p-bases renders recorded milestones and passes axe.
      await evaluate(
        `{state.chronicle=[{day:'2030-01-02',version:'Simple',text:'Tabgha (NERV-02) enrolled.',sources:['registry:a1b2c3d4']}];renderChronicle();document.querySelector('#tab-chronicle').click()}`,
      );
      await until(`document.querySelector('#p-chronicle')?.hidden===false`);
      assert.match(
        await evaluate(`document.querySelector('#chronicle')?.textContent||''`),
        /Tabgha \(NERV-02\) enrolled\./,
      );
      assert.match(await evaluate(`document.querySelector('#chronicle')?.textContent||''`), /registry:a1b2c3d4/);
      for (const width of [1440, 390]) {
        await viewport(width, 1000);
        assert.deepEqual(await evaluate(axeRun('#p-chronicle')), NO_FINDINGS, 'Chronicle axe ' + width);
      }
      await evaluate(`document.querySelector('#tab-bases').click()`);
      await evaluate(
        `{state.log.push({t:Date.now(),msg:'accounting-lilith trace',who:'maya',s:null,cls:''});const search=document.querySelector('#sortie-q');search.value='accounting-lilith';search.dispatchEvent(new Event('input',{bubbles:true}))}`,
      );
      assert.match(await evaluate(`document.querySelector('#lilith mark')?.textContent||''`), /accounting-lilith/);
      assert.match(await evaluate(`document.querySelector('#log mark')?.textContent||''`), /accounting-lilith/);
      await evaluate(
        `{const search=document.querySelector('#sortie-q');search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#p-budget').focus()}`,
      );
      // Disable recovery intervals to prove the fetch stream, rather than the 3-second poll, refreshes a changed record.
      await evaluate(`for(let id=1;id<10000;id++)clearInterval(id)`);
      const pushed = store.usage.begin('casper.verdict');
      store.usage.finish(pushed, {
        route: 'local',
        requestedModel: 'new-request',
        returnedModel: 'pushed-model',
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        durationMs: 10,
        outcome: 'success',
      });
      await until(`document.querySelector('#budget')?.textContent.includes('pushed-model')`);
      // Navigate away and Back: a restored tab must resume authenticated reads/notifications.
      // Requirement changed (B-601): signed out here, the simple page starts in the language it had last, Italian above.
      await page('Page.navigate', { url: origin });
      await until(`document.querySelector('h1')?.textContent.includes('Il tuo mondo.')`);
      const navigation = await page('Page.getNavigationHistory');
      await page('Page.navigateToHistoryEntry', { entryId: navigation.entries[navigation.currentIndex - 1].id });
      await until(`document.querySelector('#tab-battery')!==null`);
      await evaluate(`document.querySelector('#tab-battery').click()`);
      await until(`document.querySelector('#budget')?.textContent.includes('pushed-model')`);
      const restored = store.usage.begin('model.complete');
      store.usage.finish(restored, {
        route: 'local',
        requestedModel: 'restored-request',
        returnedModel: 'restored-model',
        inputTokens: 2,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        durationMs: 4,
        outcome: 'success',
      });
      await until(`document.querySelector('#budget')?.textContent.includes('restored-model')`);
      assert.deepEqual(errors, [], 'no runtime exceptions or CSP violations');
    } finally {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.fail(new Error('Browser closed'));
      }
      pending.clear();
      ws?.terminate();
      if (child.exitCode === null) {
        await new Promise((/** @type {(value?: unknown) => void} */ done) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
          child.once('exit', () => {
            clearTimeout(timer);
            done();
          });
          child.kill();
        });
      }
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);
