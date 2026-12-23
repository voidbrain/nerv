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
  'F-002/F-010: Home signs in, and the old dashboard is bilingual, responsive and accessible',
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
    // F-167-T03: signed in, Home's language control saves the choice before the page follows it.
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
      await until(`!!document.querySelector('nerv-home')`);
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
      await audit('english-disconnected-desktop');
      await language('it');
      await audit('italian-disconnected-desktop');
      await language('en');
      // A refused sign-in must not reveal protected reminders or enable writes.
      await evaluate(
        `document.querySelector('input[type=password]').value='wrong-token';document.querySelector('nerv-sign-in form').requestSubmit()`,
      );
      await until(`!!document.querySelector('nerv-sign-in [role=alert]')?.textContent.trim()`);
      assert.equal(await evaluate(`document.querySelector('nerv-reminders')===null`), true);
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
        `document.querySelector('input[type=password]').value='${token}';document.querySelector('nerv-sign-in form').requestSubmit()`,
      );
      // Home's own behaviour is in home-page.browser.mjs; here its styles and its fit beside the old dashboard's.
      await until(`document.querySelector('nerv-home .cols')!==null`);
      assert.equal(
        await evaluate(
          `getComputedStyle(document.querySelector('nerv-home .cols')).gridTemplateColumns.split(' ').length`,
        ),
        2,
        'full stylesheet must load under the service CSP',
      );
      await audit('english-home-desktop');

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
      // Requirement changed (B-601): signed out here, Home starts in the language it had last, Italian above.
      await page('Page.navigate', { url: origin });
      await until(`!!document.querySelector('nerv-home') && document.documentElement.lang === 'it'`);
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
