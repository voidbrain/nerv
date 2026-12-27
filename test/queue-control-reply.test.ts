// B-545 (owner 2026-12-22, "resume but did not work. or did not feedback. resume still visible after first click"): the
// answer to Pause, Stop and Resume waited for the supervisor's whole pass (it reads the live index and GitHub and makes
// the queue's card), so the page showed the old state meanwhile. The answer now comes once the control is stored.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { needCards } from '../src/needs-view.ts';
import { toApproval } from '../src/dashboard-view.ts';
import { removeDir } from './fixtures/teardown.ts';

// F-268: only a queue on the unsandboxed opencode-local still asks with a card.
const CONFIG = {
  port: 4317,
  language: 'en',
  timeZone: 'Europe/Rome',
  queueRunner: { runner: 'opencode-local', model: 'default' },
};

it('B-545: Resume answers once its control is stored, while the supervisor still makes the queue card', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-reply-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify(CONFIG));
  const store = new Runtime(join(home, 'nerv.db'), undefined, home, { freeGB: () => 100 });
  // The pass makes the queue's card through the gate; this gate answers only when the test lets it.
  let answer = () => {};
  let asked = false;
  const held = new Promise<void>((done) => (answer = done));
  const supervisor = (store as unknown as { queueSupervisor(): { deps: Record<string, unknown> } }).queueSupervisor();
  supervisor.deps.nodes = async () => [];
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
    // Windows keeps the folder while the runtime's child process still ends.
    await store.close();
    removeDir(home);
  }
});

it('B-545: a queue whose card waits says so with the card, and at once that it is paused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-card-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify(CONFIG));
  const store = new Runtime(join(home, 'nerv.db'), undefined, home, { freeGB: () => 100 });
  const supervisor = (
    store as unknown as {
      queueSupervisor(): { deps: Record<string, unknown>; control(queue: number, action: 'resume'): Promise<void> };
    }
  ).queueSupervisor();
  supervisor.deps.nodes = async () => [];
  supervisor.deps.act = async () => ({ outcome: 'approval', reason: '', approvalId: 'invented' });
  try {
    store.forecastSettings().save({ queues: 1 });
    store.queues().freeze(1, ['alpha:F-001-T01']);
    await supervisor.control(1, 'resume');
    const [card] = store.queueHealth();
    assert.deepEqual([card?.state, card?.causes, card?.approval], ['waiting', ['card'], 'invented']);
    // Stored, and the pass that obeys it has not run yet.
    store.queues().setControl(1, 'paused');
    const [paused] = store.queueHealth();
    assert.deepEqual([paused?.state, paused?.causes], ['paused', []]);
  } finally {
    await store.close();
    removeDir(home);
  }
});

it('B-545: a lane card says it is approved in Telegram, where alone the service takes it', () => {
  const card = (tool: string) =>
    toApproval({
      id: `ap-${tool}`,
      card: {
        sortieId: 'ffee0000-0000-4000-8000-000000000002',
        actionId: 'act-1',
        tool,
        args: { queue: 1 },
        effect: 'write-local',
        pattern: 'blue',
        reason: 'invented',
        expires: '2026-11-25T09:00:00.000Z',
      },
      expires: '2026-11-25T09:00:00.000Z',
      decision: null,
    });
  const said = needCards(['lane.approve', 'queue.start_batch'].map(card), [], 'en').map((c) =>
    c.kind === 'single' ? c.approveOnlyIn : undefined,
  );
  assert.deepEqual(said, ['Approve in Telegram', null]);
});
