// F-121-T13: what the Print window offers and the request it sends. Invented files, profiles and spools only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { MAX_COPIES, printPhrase } from '../src/model-view.ts';
import { readPrintChoices } from '../src/print-choices.ts';
import { MAX_PLATE_COPIES } from '../src/print-job.ts';
import { parseMiscPhrase } from '../src/print-misc.ts';
import { spoolWords } from '../src/printer-spools.ts';
import type { PrinterReading } from '../src/printer-status.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const profile = (name: string) => ({
  name,
  machineProfile: 'm.json',
  materialProfile: 'f.json',
  processProfile: 'p.json',
  plateType: 'Textured PEI Plate',
});
function home(t: TestContext, prints: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-print-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'slicer-profiles.json'), JSON.stringify([profile('A1 PLA Basic'), profile('A1 TPU 95A')]));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ base: { id: 'NERV-91', name: 'Invented' }, prints }));
  return dir;
}
const READING: PrinterReading = {
  state: 'IDLE',
  spools: [
    { slot: 'external', material: 'TPU', colour: '#161616' },
    { slot: 1, material: 'PLA', colour: '#00AE42' },
    { slot: 2, material: 'PETG' },
    { slot: 3, material: 'TPU' },
  ],
};
const never = () => Promise.reject(new Error('not asked'));

describe('F-121-T13: the request the window sends', () => {
  for (const language of ['it', 'en'] as const)
    for (const [count, slot] of [
      [1, undefined],
      [3, 1],
      [2, 'external'],
    ] as const)
      it(`is read back whole (${language}, ${count}, ${slot})`, () => {
        const said = printPhrase('pick-storage-2.stl', count, { material: 'PLA', ...(slot ? { slot } : {}) }, language);
        assert.match(said, language === 'it' ? /^stampa / : /^print /);
        const { phrase, want } = spoolWords(said);
        assert.deepEqual(want, slot ? { slot } : {});
        assert.deepEqual(parseMiscPhrase(phrase), {
          name: 'pick-storage-2.stl',
          ...(count > 1 ? { count } : {}),
          material: 'PLA',
        });
      });
  it('has the same limit of copies', () => assert.equal(MAX_COPIES, MAX_PLATE_COPIES));
});

describe('F-121-T13: what can be chosen', () => {
  it('the spools the printer reports, when a profile prints them; TPU from the external one only', async (t) => {
    const choices = await readPrintChoices(home(t, { slicer: 'NERV-92' }), never, async (base) => {
      assert.equal(base, 'NERV-92');
      return READING;
    });
    assert.equal(choices.printer, 'read');
    assert.deepEqual(choices.materials, ['TPU', 'PLA']);
    assert.deepEqual(
      choices.spools.map((s) => [s.slot, s.material, s.text.en]),
      [
        ['external', 'TPU', 'external spool, black TPU'],
        [1, 'PLA', 'AMS spool 1, green PLA'],
      ],
    );
    assert.match(choices.spools[1]!.text.it, /bobina 1.*PLA verde/);
  });

  it('a printer that is off or does not say: the materials of the profiles', async (t) => {
    for (const read of [async () => ({ state: 'OFFLINE' }), never, undefined])
      assert.deepEqual(await readPrintChoices(home(t, { slicer: 'NERV-92' }), never, read), {
        printer: 'unread',
        materials: ['TPU', 'PLA'],
        spools: [],
      });
    assert.equal((await readPrintChoices(home(t), never, never)).printer, 'none');
    assert.deepEqual(await readPrintChoices(undefined, never, never), { printer: 'none', materials: [], spools: [] });
  });

  it('GET /api/prints/choices answers the owner’s sign-ins only', async (t) => {
    const dir = home(t);
    const store = new Store(':memory:', undefined, { home: dir });
    const choices = await readPrintChoices(home(t, { slicer: 'NERV-92' }), never, async () => READING);
    Object.assign(store, { printChoices: async () => choices });
    const token = 'invented-admin-token-of-this-test';
    const server = makeServer(store, token, { printHome: dir });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      store.close();
    });
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
    const post = (path: string, bearer: string, value: unknown) =>
      fetch(at + path, {
        method: 'POST',
        body: JSON.stringify(value),
        headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
      }).then((r) => r.json() as Promise<{ code?: string; token?: string }>);
    const { code } = await post('session/codes', token, {});
    const session = (await post('session/exchange', '', { code })).token!;
    const get = (bearer: string) => fetch(at + 'prints/choices', { headers: { authorization: `Bearer ${bearer}` } });
    assert.equal((await get(token)).status, 403);
    assert.deepEqual(await (await get(session)).json(), choices);
  });
});
