// F-174-T72: the open terminals and their ends through the real processes and their message checks (src/rpc-schemas.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './fixtures/watch-runtime.ts';

test('open ids, ends without byte counts and unknown terminals pass the message checks', async (t) => {
  const f = await setup([], { triggers: [] });
  t.after(() => f.close());
  const { runtime } = f;
  const id = '00000000-0000-4000-8000-000000000001';
  const started = '2026-12-25T10:00:00.000Z';
  const at = { folder: '/invented/relay', device: 'dashboard' };
  const sortieId = await runtime.recordTerminalOpen({ ...at, label: 'relay' });
  const entry = { id, sortieId, ...at, started, mains: { '/invented/relay': 'a'.repeat(40) }, label: 'relay' };
  await runtime.saveOpenTerminal(entry);
  assert.deepEqual(await runtime.openTerminals(), [entry]);
  const ended = '2026-12-25T11:00:00.000Z';
  await runtime.recordTerminalClosed({
    id,
    sortieId,
    ...at,
    started,
    ended,
    exitCode: null,
    bytesIn: null,
    bytesOut: null,
  });
  assert.equal((await runtime.openTerminals())[0]?.ended, true, 'the end and its mark are written together');
  await runtime.forgetOpenTerminal(id);
  assert.deepEqual(await runtime.openTerminals(), []);
  await runtime.recordTerminalUnknown({ id, seenAt: ended });
  await assert.rejects(runtime.saveOpenTerminal({ ...entry, mains: { x: 7 as never } }));
});
