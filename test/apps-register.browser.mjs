// @ts-check
// B-665-T01: a changed app is registered again from its card, in Chrome (run `npm run build` first). Invented apps only;
// the question at the Mac is a fake here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_FINDINGS, button, nerv, size, tap, text } from './fixtures/apps-page.mjs';
import { troubledApps } from './fixtures/apps-rows.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { until as gone } from './fixtures/delivery-fakes.ts';

for (const language of /** @type {const} */ (['en', 'it']))
  test(`B-665-T01: a changed app is registered again from its card (${language})`, { timeout: 180000 }, async (t) => {
    const folder = '/Users/someone/.swapped/versions/' + 'f'.repeat(40);
    const change = {
      seen: 'a'.repeat(64),
      name: 'Swapped',
      what: { en: 'An invented app', it: 'Un’app inventata' },
      before: '1.2.0',
      version: '2.0.0',
      commit: 'ffffff1',
      folder,
      runs: `/opt/node/bin/node ${folder}/server.mjs`,
      address: 'http://127.0.0.1:4391',
      always: false,
      agent: '/Users/someone/Library/LaunchAgents/io.swapped.agent.plist',
      update: { runs: 'scripts/build.mjs', from: '/Users/someone/Projects/swapped' },
      variables: ['SWAPPED_PORT'],
      sameWay: false,
    };
    let yes = () => {};
    /** @type {any} */
    let asking;
    const sent = [];
    let apps = troubledApps();
    const service = await nerv(
      t,
      async (req, url, page) => {
        if (!url.pathname.endsWith('/register')) return { status: 200, body: { mac: true, apps } };
        assert.ok(page?.session && page.still(), 'the owner’s page on this machine');
        if (req.method === 'GET') return { status: 200, body: { change } };
        let text = '';
        for await (const chunk of req) text += chunk;
        sent.push(JSON.parse(text));
        if (!sent.at(-1).question) return { status: 200, body: { question: 'q', code: '4821' } };
        // NERV may have the question later than the page has its code: held here, so that every run is that order.
        await new Promise((done) => setTimeout(done, 1500));
        asking = page;
        await new Promise((done) => (yes = () => done(undefined)));
        if (!page.still()) return { status: 403, body: { error: 'gone' } };
        apps = apps.map((a) => (a.id === 'swapped' ? { ...a, state: 'off', buttons: ['open'] } : a));
        return { status: 200, body: {} };
      },
      language,
    );
    const it = language === 'it';
    await browser(async ({ page, evaluate, until, errors }) => {
      await service.open(page);
      await until(`!!${button('swapped', 'register')}`, 30000);
      await tap(page, button('swapped', 'register'));
      await until(`${text('bx-dialog dl')}.includes('1.2.0 → 2.0.0 (ffffff1)')`, 10000);
      assert.match(
        await evaluate(text('[data-testid="apps-same"]')),
        it ? /Non è cambiata solo la versione/ : /More than the version changed/,
      );
      assert.match(await evaluate(text('bx-dialog dl')), /scripts\/build\.mjs.*\/Users\/someone\/Projects\/swapped/);
      assert.deepEqual(sent, [], 'reading it registers nothing');
      for (const width of [1280, 320]) {
        await size(page, width);
        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${width} px`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('bx-dialog')), NO_FINDINGS, `axe at ${width} px`);
      }
      // Cancel takes the question back: a yes at the Mac after it counts for nothing.
      await tap(page, `document.querySelector('[data-testid="apps-register"] button')`);
      await until(`/4821/.test(${text('[data-testid="apps-code"]')})`, 10000);
      // The page has its code before NERV has the question that waits for the yes.
      await gone(() => !!asking);
      await tap(page, `document.querySelector('[data-testid="apps-register-no"] button')`);
      await gone(() => !asking.still());
      yes();
      await until(`!${text('body')}.includes('${it ? 'Conferma sul Mac' : 'Confirm at the Mac'}')`, 10000);
      await tap(page, button('swapped', 'register'));
      await until(`${text('bx-dialog dl')}.includes('2.0.0')`, 10000);
      sent.length = 0;
      asking = undefined;
      await tap(page, `document.querySelector('[data-testid="apps-register"] button')`);
      await until(`/4821/.test(${text('[data-testid="apps-code"]')})`, 10000);
      const waits = it ? 'Conferma sul Mac' : 'Confirm at the Mac';
      await until(`${button('swapped', 'register')}.textContent.includes('${waits}')`, 10000);
      await gone(() => !!asking);
      yes();
      const done = it ? 'registrata di nuovo' : 'registered again';
      await until(`${text('[data-testid="apps-notice"]')}.includes('${done}')`, 10000);
      await until(`!!${button('swapped', 'open')} && !${button('swapped', 'register')}`, 10000);
      assert.deepEqual(sent, [{ seen: change.seen }, { seen: change.seen, question: 'q' }]);
      assert.deepEqual(errors, []);
    });
  });
