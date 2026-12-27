// F-163-T03: "Update this base" on the base that serves the dashboard: offered only when an update is available, asked
// first in words that name the base and the revision, and handed to the safe updater with exactly the confirmed revision.
// The updater is a stub: no service is stopped, updated or started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as view from '../src/health-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { UpdateAvailability } from '../src/update-availability.ts';

type Question = { heading: string; text: string; yes: string; request: { channel: string; revision: string } };
const question = (update: unknown, base: string | undefined, language: 'en' | 'it'): Question | null => {
  const ask = (view as Record<string, unknown>)['baseUpdateQuestion'];
  assert.equal(typeof ask, 'function', 'src/health-view.ts asks before the update');
  return (ask as (u: unknown, b: string | undefined, l: string) => Question | null)(update, base, language);
};

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const available: UpdateAvailability = {
  version: 1,
  channel: 'main',
  installedRevision: A,
  runningRevision: A,
  availableRevision: B,
  status: 'update-available',
  updateAvailable: true,
  restartRequired: false,
  checkedAt: '2030-01-01T10:00:00.000Z',
};

test('F-163-T03: the question names the base and the revision and says what the update does', () => {
  const en = question(available, 'NERV-01', 'en')!;
  assert.equal(en.heading, 'Update NERV-01?');
  assert.match(en.text, /bbbbbbb/);
  assert.match(en.text, /rehears/i);
  assert.match(en.text, /back/i);
  assert.match(en.text, /restart/i);
  assert.equal(en.yes, 'Update this base');
  assert.deepEqual(en.request, { channel: 'main', revision: B });
  const it = question(available, 'NERV-01', 'it')!;
  assert.equal(it.heading, 'Aggiornare NERV-01?');
  assert.match(it.text, /bbbbbbb/);
  assert.equal(it.yes, 'Aggiorna questa base');
  assert.equal(question(available, undefined, 'en')!.heading, 'Update this base?');
});

test('F-163-T03: nothing is asked without an available revision', () => {
  for (const update of [
    null,
    {},
    { ...available, status: 'up-to-date' },
    { ...available, status: 'offline' },
    { ...available, availableRevision: null },
  ])
    assert.equal(question(update, 'NERV-01', 'en'), null, JSON.stringify(update));
});

test('F-163-T03: the confirmed request reaches the outside updater with the confirmed revision', async () => {
  const store = new Store(':memory:');
  const token = 't'.repeat(32);
  const started: unknown[] = [];
  const server = makeServer(store, token, {
    // main moved on after the question was shown: the owner confirmed B, so B is what is installed.
    updateCheck: async () => ({ ...available, availableRevision: 'c'.repeat(40) }),
    startUpdater: async (input) => {
      started.push(input);
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}/api/update/apply`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(question(available, 'NERV-01', 'en')!.request),
    });
    assert.equal(((await response.json()) as { outcome: string }).outcome, 'started');
    assert.deepEqual(started, [{ channel: 'main', revision: B }]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

test('F-163-T03: the lists of bases, which name the others too, have no update', () => {
  for (const file of ['web/src/base-switcher.ts', 'web/src/bases-panel.ts'])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /update\/apply|updateThisBase|hlUpdate/i, file);
});
