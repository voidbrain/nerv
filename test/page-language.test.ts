import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const PAGE = '<!doctype html><html lang="en"></html>';

async function pageAnswer(languageSettings?: () => { language: 'it' | 'en' }) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-page-language-'));
  writeFileSync(join(dir, 'index.html'), PAGE);
  const store = new Store(':memory:');
  if (languageSettings) Object.assign(store, { languageSettings });
  const server = makeServer(store, 'w'.repeat(32), { webRoot: dir, language: 'it' });
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/workshop`);
    return { status: res.status, says: res.headers.get('server-timing'), text: await res.text() };
  } finally {
    await new Promise((done) => server.close(done));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('B-633: a page comes with the language of NERV, and byte for byte, as its service worker checks it', async () => {
  const page = { status: 200, says: 'language;desc="it"', text: PAGE };
  assert.deepEqual(await pageAnswer(), page);
  assert.deepEqual(await pageAnswer(() => ({ language: 'en' })), { ...page, says: 'language;desc="en"' });
});

test('B-633: the page comes also when the language cannot be read', async () => {
  const answer = await pageAnswer(() => {
    throw new Error('the settings cannot be read');
  });
  assert.deepEqual(answer, { status: 200, says: null, text: PAGE });
});
