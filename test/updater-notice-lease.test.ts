// B-555-T04 (owner 2026-12-22: "y but tell me"): the notice that an update left NERV off goes out also when this base's
// right to use the bot has run out with NERV off, and says so itself. The one exception to F-016-T19: a base that is
// known not to be in charge stays silent. Invented bases and a scratch home; nothing is sent.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pinKajiRoot, setBase } from '../src/config.ts';
import { coordinatorChannelAuthority } from '../src/coordinator-serve.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';
import { Registry, signRecord } from '../src/kaji.ts';
import type { ManualUpdateResult } from '../src/manual-update.ts';
import { Store } from '../src/store.ts';
import { noticeStopped } from '../src/updater-notice.ts';

const STOPPED = { outcome: 'uncertain', revision: 'b'.repeat(40), stopped: true } as unknown as ManualUpdateResult;
const MINUTE = 60_000;

/** The notice of BASE-01, in this state of the coordinator; `main` and `epoch` are what the owner signed last. */
async function told(
  state: { mode?: string; epoch?: number; lease: number },
  options: { main?: string; signedEpoch?: number; language?: 'en' | 'it' } = {},
): Promise<string[]> {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b555-lease-'));
  try {
    const root = generateKeyPairSync('ed25519');
    const rootPub = root.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    setBase(home, { id: 'BASE-01', name: 'Neutral' });
    pinKajiRoot(home, rootPub, true);
    const file = join(home, 'config.json');
    writeFileSync(
      file,
      JSON.stringify({
        ...(JSON.parse(readFileSync(file, 'utf8')) as object),
        language: options.language ?? 'en',
        telegram: { chatId: 4242 },
      }),
    );
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      const registry = new Registry(store.db, rootPub);
      let serial = 0;
      const sign = (body: Omit<Parameters<typeof signRecord>[1], 'serial' | 'issued'>) =>
        registry.add(signRecord(root.privateKey, { ...body, serial: ++serial, issued: '2026-11-24T10:00:00.000Z' }));
      for (const [baseId, port] of [
        ['BASE-01', 4320],
        ['BASE-02', 4321],
      ] as const)
        sign({
          kind: 'enrol',
          baseId,
          name: baseId,
          publicKey: generateKeyPairSync('ed25519')
            .publicKey.export({ type: 'spki', format: 'der' })
            .toString('base64'),
          address: `127.0.0.1:${port}`,
        });
      sign({ kind: 'main', baseId: options.main ?? 'BASE-01', coordinatorEpoch: options.signedEpoch ?? 2 });
      store.db.exec(COORDINATOR_STATE_SCHEMA);
      store.db
        .prepare(
          "INSERT INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, head_seq, lease_expires_at, state_digest) VALUES (1, ?, 1, ?, 0, ?, 'd')",
        )
        .run(state.epoch ?? 2, state.mode ?? 'active', state.lease);
    } finally {
      store.close();
    }
    const sent: string[] = [];
    await noticeStopped(home, STOPPED, async (chatId, text) => {
      assert.equal(chatId, 4242);
      sent.push(text);
    });
    // The exception is the notice's alone: the channel's own check still answers no.
    const channel = coordinatorChannelAuthority({
      home,
      databasePath: join(home, 'nerv.sqlite'),
      baseId: 'BASE-01',
      root: rootPub,
    });
    try {
      if (state.lease <= Date.now()) assert.equal(channel(), false);
    } finally {
      channel.close();
    }
    return sent;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('B-555-T04: the right ran out while NERV was off: the notice goes out and says so, in English and Italian', async () => {
  for (const [language, stopped, late] of [
    ['en', /NERV is stopped on BASE-01/, /BASE-01 sends this itself.*may no longer be the base in charge/],
    ['it', /NERV è fermo su BASE-01/, /Lo scrive BASE-01 stessa.*potrebbe non essere più la base principale/],
  ] as const) {
    const [text, ...more] = await told({ lease: Date.now() - 5 * MINUTE }, { language });
    assert.ok(text, language);
    assert.deepEqual(more, []);
    assert.match(text, stopped);
    assert.match(text, late);
  }
});

test('B-555-T04: a base whose right still holds sends the notice without that line', async () => {
  const [text] = await told({ lease: Date.now() + MINUTE / 2 });
  assert.match(text!, /NERV is stopped on BASE-01/);
  assert.doesNotMatch(text!, /in charge/);
});

test('B-555-T04: a base known not to be in charge says nothing', async () => {
  const lease = Date.now() - 5 * MINUTE;
  for (const mode of ['standby', 'draining', 'fenced']) assert.deepEqual(await told({ mode, lease }), [], mode);
  assert.deepEqual(await told({ lease }, { main: 'BASE-02' }), [], 'the owner signed another main');
  assert.deepEqual(await told({ lease }, { signedEpoch: 3 }), [], 'a newer epoch was signed');
  assert.deepEqual(await told({ lease: 0 }), [], 'a promoted base that never had the right');
});
