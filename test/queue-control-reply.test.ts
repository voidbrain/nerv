// B-545 (owner 2026-12-22, "resume but did not work. or did not feedback. resume still visible after first click"): the
// answer to Pause, Stop and Resume waited for the supervisor's whole pass (it reads the live index and GitHub and makes
// the queue's card), so the page showed the old state meanwhile. The answer now comes once the control is stored.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';

it('B-545: Resume answers once its control is stored, while the supervisor still makes the queue card', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-reply-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome' }));
  const store = new Runtime(join(home, 'nerv.db'), undefined, home);
  // The pass makes the queue's card through the gate; this gate answers only when the test lets it.
  let answer = () => {};
  let asked = false;
  const held = new Promise<void>((done) => (answer = done));
  const supervisor = (store as unknown as { queueSupervisor(): { deps: Record<string, unknown> } }).queueSupervisor();
  supervisor.deps.act = async () => {
    asked = true;
    await held;
    return { outcome: 'approval', reason: '', approvalId: 'invented' };
  };
  try {
    store.forecastSettings().save({ queues: 1 });
    store.queues().freeze(1, ['alpha:F-001-T01']);
    store.queues().setControl(1, 'paused');
    const reply = store.queueControl(1, 'resume');
    const first = await Promise.race([reply, new Promise<'late'>((done) => setTimeout(() => done('late'), 2_000))]);
    assert.deepEqual(store.queues().controls(), [], 'the pause is gone at once');
    // The answer may come before the pass gets to the card: wait for it.
    for (const end = Date.now() + 2_000; !asked && Date.now() < end;) await new Promise((done) => setTimeout(done, 10));
    assert.ok(asked, 'the pass makes the card');
    answer();
    await reply;
    assert.deepEqual(first, [], 'the answer does not wait for the pass');
  } finally {
    answer();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
