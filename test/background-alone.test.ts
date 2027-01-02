import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRootKey, signRecord, unlockRootKey, type RegistryBody, type SignedRecord } from '../src/kaji.ts';
import { Runtime } from '../src/runtime.ts';
import { enrolBases } from './fixtures/enrol.ts';

const root = unlockRootKey(createRootKey('a long test passphrase').file, 'a long test passphrase');
const pub = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
let serial = 0;
const signed = (body: object): SignedRecord =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const WATCHED = ['inbox.brief', 'watch.poll', 'instrumentality.claim'] as const;

/** Tabgha (NERV-02) with `main` as the main base, or never enrolled. Returns the background calls the timers made. */
async function ticks(main: 'NERV-01' | 'NERV-02' | undefined): Promise<string[]> {
  const home = mkdtempSync(join(tmpdir(), 'nerv-background-alone-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      base: { id: 'NERV-02', name: 'Tabgha' },
      ...(main ? { kaji: { root: root.publicKey } } : {}),
      models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'unreachable-fixture' } },
    }),
  );
  const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await r.ready();
    if (main)
      await enrolBases(r, [
        signed({ kind: 'enrol', baseId: 'NERV-01', name: 'Neo Tokyo-3', publicKey: pub(), address: '127.0.0.1:9' }),
        signed({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: pub(), address: '127.0.0.1:10' }),
        signed({ kind: 'main', baseId: main }),
      ]);
    const calls: string[] = [];
    const call = r.nervous.call.bind(r.nervous);
    r.nervous.call = async (method, params = {}, timeout) => {
      if ((WATCHED as readonly string[]).includes(method)) calls.push(method);
      return call(method, params, timeout);
    };
    r.startBrief(() => ({ at: '00:00', timeZone: 'UTC', language: 'en' }), undefined, 20);
    r.startWatch(20);
    r.startInstrumentality(() => ({ mode: { at: '00:00' }, timeZone: 'UTC' }), 20);
    await wait(600);
    return calls;
  } finally {
    await r.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe('B-537-T04: background work on a base under another main', { timeout: 30_000 }, () => {
  it('runs no brief, watch or Instrumentality tick', async () => {
    assert.deepEqual(await ticks('NERV-01'), []);
  });

  for (const [what, main] of [
    ['a NERV never enrolled', undefined],
    ['the main base itself', 'NERV-02'],
  ] as const)
    it(`${what} starts them as before`, async () => {
      const calls = await ticks(main);
      for (const method of ['inbox.brief', 'watch.poll'])
        assert.ok(calls.includes(method), `${method} never ran: ${calls.join(', ')}`);
    });
});
