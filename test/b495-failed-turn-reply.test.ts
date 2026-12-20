// B-495: a Misato turn that fails before any action (here: the cloud route has no API key) still answers the owner
// with the reason in words, and the sortie.failed event records that reason. A real Runtime (nervous + brain
// processes); no model or cloud call is made. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { RuntimePlanning } from '../src/runtime-planning.ts';

test('B-495: a turn refused by the brain replies with the reason and records it on sortie.failed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b495-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        // Port 9 refuses at once: the consultant gives no advice, as on 2026-12-20.
        local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'local-model' },
        cloud: { provider: 'anthropic', model: 'cloud-model', enabled: true },
        roles: { misato: { route: 'cloud' }, consultant: { route: 'local', model: 'local-model' } },
      },
    }),
  );
  // No anthropic-key file: the brain refuses the cloud step before any call.
  const rt = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await rt.ready();
    const out = await rt.chat('stampa una coppia di piedini', 'dashboard');
    assert.match(out.reply ?? '', /API key/);
    const events = (await rt.events(out.sortieId, 0, 50)) as { kind: string; payload: Record<string, unknown> }[];
    const reply = events.find((e) => e.kind === 'misato.reply');
    assert.match(String(reply?.payload.text ?? ''), /API key/);
    const failed = events.find((e) => e.kind === 'sortie.failed');
    assert.match(String(failed?.payload.reason ?? ''), /API key/);
  } finally {
    await rt.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-495: a blank brain error still gives a reply with a fixed reason, never ending in ": "', async () => {
  const finished: Record<string, unknown>[] = [];
  const host = {
    reminderPage: async () => ({ items: [] }),
    baseNames: async () => [],
    pilots: () => [],
    externalTools: async () => ({ docs: [], byName: new Map(), suspended: [] }),
    getRemoteConsultant: () => undefined,
    remoteOffers: async () => [],
    // Blank, not empty: an empty error is no error to the loop, which goes on planning.
    modelCall: async () => ({ error: '  ' }),
    record: async () => {},
    note: async () => {},
    nervous: {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === 'sorties.finish') finished.push(params);
        return method === 'memory.recall' ? [] : {};
      },
    },
  };
  const out = await new RuntimePlanning(host as unknown as ConstructorParameters<typeof RuntimePlanning>[0]).loop(
    'S-B495',
    'What is due today?',
    [],
    [],
    { consult: false },
  );
  assert.equal(out.reply, 'I could not complete this request: reason unknown.');
  assert.equal(finished.at(-1)?.reply, out.reply);
  assert.equal(finished.at(-1)?.status, 'failed');
  assert.equal('reason' in finished.at(-1)!, false);
});
