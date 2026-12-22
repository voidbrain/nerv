// @ts-check
// F-130-T19: each surface kind goes from its producer through the API into bricks' bx-surface on the simple page, in
// Chrome (run `npm run build` first). Lists: the list view over GET /api/lists/show, ticked through POST /api/lists/toggle.
// Cooking: the recipe card docs.show produces, carried by a chat step over GET /api/sorties/:id/events. Photos: a photo
// uploaded through POST /api/recipes/:id/photos, on that recipe card, its address served by GET /api/photos/:id.
// Neutral data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateSurfaceResult } from '@voidbrain/bricks/contract';
import { execute } from '../src/executors.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';

// A 1x1 PNG, so the browser decodes the served photo.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test(
  'F-130-T19 join: lists, cooking and photos surfaces reach bx-surface through the API',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-surface-join-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-surface-join-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const api = async (path, init = {}) => {
      const r = await fetch(origin + path, {
        ...init,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      });
      assert.ok(r.ok, `${path}: ${r.status}`);
      return r.json();
    };
    /** The surface a granted chat step carried, as the web reads it from the sortie's events. */
    const stepSurface = async (tool, args) => {
      const sortie = store.ledger.openSortie('misato', 'Surface join', 'trusted');
      store.ledger.note(sortie, 'misato.step', {
        step: { outcome: 'grant', tool, args, result: execute(store, tool, args) },
      });
      const events = await api(`/api/sorties/${sortie}/events`);
      const step = (Array.isArray(events) ? events : events.events).find((e) => e.kind === 'misato.step');
      return step.payload.step.result.surface;
    };
    try {
      store.lists.addItems('pantry', ['flour']);
      const doc = store.documents.save({ title: 'Oat cake', category: 'recipes', body: '200 g oats\n100 ml water' });

      const listSurface = (await api('/api/lists/show?name=pantry')).surface;
      const cookingSurface = await stepSurface('docs.show', { id: doc.id });
      const photo = await api(`/api/recipes/${doc.id}/photos`, {
        method: 'POST',
        body: JSON.stringify({ dataBase64: PNG, mimeType: 'image/png', caption: 'Plated' }),
      });
      const photoSurface = await stepSurface('docs.show', { id: doc.id });
      for (const s of [listSurface, cookingSurface, photoSurface])
        assert.equal(validateSurfaceResult(s).ok, true, 'the served surface validates against bricks');

      const code = (await api('/api/session/codes', { method: 'POST' })).code;
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/#code=' + code });
        await until(`!!document.querySelector('nerv-nodo bx-surface bx-status-card')`, 30000);
        const show = (s) => evaluate(`window.__nervSetSurface(${JSON.stringify(s)})`);

        // Lists: rendered, and ticking it goes back through POST /api/lists/toggle to the store.
        // B-477: the page holds the toggle's answer until the next surface is shown, as a slow answer on a loaded CI
        // runner did; `__toggleSettled` turns true once the page has read that answer.
        await evaluate(`(() => {
          const fetch0 = window.fetch;
          let release;
          window.__toggleHeld = new Promise((done) => (release = done));
          window.__releaseToggle = release;
          window.fetch = async (input, init) => {
            const r = await fetch0(input, init);
            if (!String(input).includes('/api/lists/toggle')) return r;
            await window.__toggleHeld;
            const json = r.json.bind(r);
            r.json = async () => {
              const value = await json();
              setTimeout(() => (window.__toggleSettled = true));
              return value;
            };
            return r;
          };
        })()`);
        await show(listSurface);
        await until(`document.querySelector('bx-surface bx-checklist-card')?.textContent.includes('flour')`);
        await evaluate(`document.querySelector('bx-checklist-card input[type="checkbox"]').click()`);
        await until(`document.querySelector('bx-checklist-card [role="status"]')?.textContent === '1/1'`);
        const ticked = () => store.lists.show('pantry')?.items[0]?.done === true;
        for (let i = 0; i < 100 && !ticked(); i++) await new Promise((done) => setTimeout(done, 50));
        assert.equal(ticked(), true, 'the tick reached the store through the API');

        // Cooking: the recipe card docs.show produced; the toggle's late answer does not put the list back over it.
        await show(cookingSurface);
        await evaluate(`window.__releaseToggle()`);
        await until(`window.__toggleSettled === true`, 5000);
        assert.equal(
          await evaluate(`window.__nervApp.customSurface()?.component`),
          cookingSurface.component,
          'the late toggle answer left the recipe card shown',
        );
        await until(`document.querySelector('bx-surface bx-recipe-card pre')?.textContent.includes('200 g oats')`);

        // Photos: the uploaded photo on the recipe card, its address served by the API. B-468: an <img> sends no bearer
        // token, so the page fetches the photo with it and shows a blob; the image loads and the token is not in the address.
        await show(photoSurface);
        await until(`!!document.querySelector('bx-surface bx-recipe-card img')`);
        await until(`document.querySelector('bx-surface bx-recipe-card img').naturalWidth > 0`, 10000);
        const src = await evaluate(`document.querySelector('bx-surface bx-recipe-card img').getAttribute('src')`);
        assert.ok(src.startsWith('blob:'), 'the photo is shown from a blob address');
        assert.ok(!src.includes(token), 'the token is not in the address');
        const served = await fetch(origin + photo.url, { headers: { authorization: 'Bearer ' + token } });
        assert.equal(served.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(PNG, 'base64'));
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
