// @ts-check
// F-130-T19: each surface kind goes from its producer through the API as Bricks' bx-surface reads it. Lists: the list
// view over GET /api/lists/show (Home's chat draws and ticks one, home-page.browser.mjs). Cooking: the recipe card
// docs.show produces, carried by a chat step over GET /api/sorties/:id/events. Photos: a photo uploaded through POST
// /api/recipes/:id/photos, on that recipe card, its address served by GET /api/photos/:id. Neutral data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSurfaceResult } from '@voidbrain/bricks/contract';
import { execute } from '../src/executors.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

// A 1x1 PNG, so the browser decodes the served photo.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test(
  'F-130-T19 join: lists, cooking and photos surfaces leave the API as bx-surface reads them',
  { timeout: 180000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-surface-join-home-'));
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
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

      // The photo's address, served by the API to a signed-in reader.
      assert.ok(JSON.stringify(photoSurface).includes(photo.url), 'the recipe card names the photo');
      const served = await fetch(origin + photo.url, { headers: { authorization: 'Bearer ' + token } });
      assert.equal(served.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(PNG, 'base64'));
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
