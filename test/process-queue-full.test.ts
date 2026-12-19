import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { MAX_CHILD_REQUESTS } from '../src/process-client.ts';
import type { RpcFault } from '../src/rpc.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The nervous child stops answering: every request is held and released in order later (as in periodic-overlap). */
function stall(runtime: Runtime) {
  const child = runtime.nervous.child as unknown as {
    send: (message: unknown, callback?: (error: Error | null) => void) => boolean;
  };
  const original = child.send.bind(child);
  const held: { message: unknown; callback?: (error: Error | null) => void }[] = [];
  child.send = (message, callback) => {
    held.push({ message, callback });
    return true;
  };
  return {
    release() {
      if (child.send === original) return;
      child.send = original;
      for (const h of held.splice(0)) original(h.message, h.callback);
    },
  };
}

test('B-436-T01: calls beyond the process queue bound wait for a slot and are answered, never refused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b436-'));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  let child: ReturnType<typeof stall> | undefined;
  try {
    await runtime.ready();
    child = stall(runtime);
    // Two running queues' worth of Telegram delivery, card cleanup and Kaji calls: more than the bound at once.
    const outcome = (p: Promise<unknown>) =>
      p.then(
        () => 'answered',
        (e: RpcFault) => `refused ${e.code}: ${e.message}`,
      );
    const calls = Array.from({ length: MAX_CHILD_REQUESTS + 8 }, () => outcome(runtime.nervous.call('kaji.main')));
    await wait(50);
    child.release();
    const results = await Promise.all(calls);
    assert.deepEqual(
      results.filter((r) => r !== 'answered'),
      [],
      'no call is refused with "Process queue is full"',
    );
  } finally {
    child?.release();
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
