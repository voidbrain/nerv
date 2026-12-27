import assert from 'node:assert/strict';
import { canonical } from '../src/kaji.ts';
import { confirmRunningUpdate } from '../src/lifecycle-confirm-running.ts';
import {
  hash,
  held,
  hostKind,
  journal,
  resource,
  serviceReceipt,
  type Action,
  type ServiceHost,
  type ServiceReceipt,
  type State,
} from '../src/node-lifecycle-execution.ts';

/** No system gives out a pid this high: the handler that ran the update is gone. */
export const GONE = 999999999;

/** B-589-T02: writes an update of the running service that ended uncertain into a neutral journal, and holds it. */
export async function holdUncertainUpdate(
  host: ServiceHost,
  options: { action?: Action; state?: State; last?: string; pid?: number } = {},
): Promise<ServiceReceipt> {
  const before = await host.inspect(),
    action = options.action ?? 'update',
    kind = hostKind(host),
    nonce = 'a'.repeat(32);
  const body = {
    version: 1,
    kind,
    action,
    context: host.context,
    before,
    ...(action === 'update' ? { nextRevision: before.revision } : {}),
    handler: '0'.repeat(64),
    nonce,
    created: '2026-01-01T00:00:00.000Z',
    blockers: [],
  };
  const db = journal(host.context, true)!;
  try {
    const fence = Number(db.prepare('SELECT value FROM clock WHERE id=1').get()!.value) + 1;
    const receipt: ServiceReceipt = {
      digest: hash(canonical(body)),
      resource: resource(host.context, kind),
      fence,
      nonce,
      pid: options.pid ?? GONE,
      identity: 'the handler that ran the update',
      state: options.state ?? 'uncertain',
      steps: ['build:completed', 'start:completed', options.last ?? 'verify:started'],
    };
    db.prepare('UPDATE clock SET value=? WHERE id=1').run(fence);
    db.prepare('INSERT INTO operations(digest,plan,receipt) VALUES(?,?,?)').run(
      receipt.digest,
      JSON.stringify({ ...body, digest: receipt.digest }),
      JSON.stringify(receipt),
    );
    db.prepare('INSERT INTO resource(id,digest,fence,nonce,pid) VALUES(1,?,?,?,?)').run(
      receipt.digest,
      fence,
      nonce,
      receipt.pid,
    );
    return receipt;
  } finally {
    db.close();
  }
}

export function lifecycleHeld(host: ServiceHost): boolean {
  const db = journal(host.context);
  try {
    return held(db);
  } finally {
    db?.close();
  }
}

/** Through a platform's own adapter: another process after the health check is refused, the same one is confirmed. */
export async function confirmsOnlyTheSameProcess(host: ServiceHost, setPid: (pid: number) => void): Promise<void> {
  const receipt = await holdUncertainUpdate(host);
  const { state: _state, ...kept } = receipt;
  host.command = async (step) => assert.fail(`${step} ran while confirming`);
  const health = host.health!.bind(host);
  let restarts = true;
  setPid(9999998);
  host.health = async (p) => {
    const h = await health(p);
    if (restarts) setPid(8888888);
    return h;
  };
  await assert.rejects(confirmRunningUpdate(host, receipt.fence), /process changed since the health check/);
  assert.deepEqual(serviceReceipt(host, receipt.digest), receipt);
  assert.ok(lifecycleHeld(host));
  restarts = false;
  setPid(9999998);
  const done = await confirmRunningUpdate(host, receipt.fence);
  const { state, confirmed, ...rest } = done;
  assert.equal(state, 'completed');
  assert.equal(confirmed?.health.nervousPid, 9999998);
  assert.deepEqual(rest, kept);
  assert.deepEqual(serviceReceipt(host, receipt.digest), done);
  assert.ok(!lifecycleHeld(host));
}
