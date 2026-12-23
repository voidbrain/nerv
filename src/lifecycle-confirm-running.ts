import { finalLook, processAlive } from './node-lifecycle-apply.ts';
import { canonical } from './kaji.ts';
import {
  held,
  journal,
  journalTransaction,
  planOf,
  processIdentity,
  stored,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';

/** The uncertain update that holds the lifecycle under this fence, with its plan; anything else is refused. */
function uncertainUpdate(host: ServiceHost, fence: number): { receipt: ServiceReceipt; plan: ServicePlan } {
  const none = () => Error(`No uncertain update holds fence ${fence}.`);
  const db = journal(host.context);
  try {
    if (!held(db)) throw none();
    const owner = db!.prepare('SELECT * FROM resource WHERE id=1').get()!;
    const receipt = stored(db, String(owner.digest));
    const row = db!.prepare('SELECT plan FROM operations WHERE digest=?').get(String(owner.digest)) as
      { plan: string } | undefined;
    if (
      !receipt ||
      !row ||
      receipt.fence !== fence ||
      receipt.state !== 'uncertain' ||
      owner.fence !== receipt.fence ||
      owner.nonce !== receipt.nonce ||
      owner.pid !== receipt.pid
    )
      throw none();
    const plan = planOf(JSON.parse(row.plan), host);
    if (plan.action !== 'update' || plan.digest !== receipt.digest) throw none();
    if (receipt.steps.at(-1) !== 'verify:started')
      throw Error(`The update at fence ${fence} did not end at its last check (${receipt.steps.at(-1)}).`);
    return { receipt, plan };
  } finally {
    db?.close();
  }
}

/**
 * B-589-T02: closes an update that ended uncertain at its last check although NERV runs. It asks the full health check
 * and the final look again and writes only when both pass: the journal is the one thing it changes, in one transaction
 * that refuses a receipt or an owner other than the ones it checked. It never stops, starts or changes NERV.
 */
export async function confirmRunningUpdate(host: ServiceHost, fence: number): Promise<ServiceReceipt> {
  const { receipt, plan } = uncertainUpdate(host, fence);
  // A pid the system gave to another program counts as gone; one whose identity cannot be read counts as the updater.
  if (processAlive(receipt.pid)) {
    const now = await (host.identity ?? processIdentity)(receipt.pid);
    if (!now || now === receipt.identity)
      throw Error(`The process that ran the update still runs (pid ${receipt.pid}).`);
  }
  if (!host.health) throw Error('This service has no health check.');
  const health = await host.health(plan);
  if (!health.ok) throw Error(`NERV did not pass its health check (${health.failures.join('; ')}).`);
  if (!health.nervousPid) throw Error('The health check did not name the process id of NERV.');
  await finalLook(host, plan, health);
  const done: ServiceReceipt = {
    ...receipt,
    state: 'completed',
    confirmed: { at: new Date().toISOString(), health },
  };
  const db = journal(host.context, true)!;
  try {
    return journalTransaction(db, () => {
      const owner = db.prepare('SELECT * FROM resource WHERE id=1').get();
      const now = stored(db, receipt.digest);
      if (
        !now ||
        canonical(now) !== canonical(receipt) ||
        owner?.digest !== receipt.digest ||
        owner.fence !== receipt.fence ||
        owner.nonce !== receipt.nonce ||
        owner.pid !== receipt.pid
      )
        throw Error(`The update at fence ${fence} changed during the checks.`);
      db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(done), done.digest);
      db.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(done.fence, done.nonce);
      return done;
    });
  } finally {
    db.close();
  }
}
