// B-461-T01: decide() looked up the card with approvals.pending at limit 50, over the RPC schema's maximum of 20,
// so the lookup was always refused and the card's item keys were never locked. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { validateParams } from '../src/rpc.ts';

test('B-461-T01: decide() asks approvals.pending within its schema limit, so the lookup is not refused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b461-'));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    const original = runtime.nervous.call.bind(runtime.nervous) as (
      m: string,
      p?: Record<string, unknown>,
      t?: number,
    ) => Promise<unknown>;
    const refused: string[] = [];
    (runtime.nervous as unknown as { call: typeof original }).call = async (method, params, timeout) => {
      if (method === 'approvals.pending') {
        try {
          validateParams('approvals.pending', params ?? {});
        } catch (e) {
          refused.push((e as Error).message);
          throw e;
        }
      }
      return original(method, params, timeout);
    };
    await runtime.decide('00000000-0000-4000-8000-000000000000', 'reject').catch(() => undefined);
    assert.deepEqual(refused, [], 'the pending lookup passed the RPC schema');
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-461-T01: decide() finds a real pending card and locks its item keys', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b461-'));
  writeFileSync(join(home, 'scrolls.json'), JSON.stringify({ blue: ['reminders.cancel'] }), { mode: 0o600 });
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    const act = await runtime.act({ request: 'Cancel it', tool: 'reminders.cancel', args: { id: 'r-1' } });
    assert.equal(act.outcome, 'approval');
    const locks = (
      runtime as unknown as { itemLocks: { withLock: (k: string | string[], f: () => unknown) => unknown } }
    ).itemLocks;
    const original = locks.withLock.bind(locks);
    const taken: (string | string[])[] = [];
    locks.withLock = (keys, fn) => {
      taken.push(keys);
      return original(keys, fn);
    };
    assert.equal((await runtime.decide(act.approvalId!, 'reject', 'api')).decision, 'reject');
    assert.deepEqual(taken[0], ['reminder:r-1'], "decide() locked the pending card's item keys");
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
