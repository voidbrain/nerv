import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FinalLookError, finalLook, processAlive, verifyUpdateBackup } from './node-lifecycle-apply.ts';
import { canonical } from './kaji.ts';
import { isSetting } from './config.ts';
import {
  CommandTimedOut,
  fileHash,
  held,
  journal,
  journalTransaction,
  planOf,
  processIdentity,
  stored,
  type ServiceHealthCheck,
  type ServiceHost,
  type ServiceObservation,
  type ServicePlan,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';

/**
 * A refusal, with what the owner does next: `again` when NERV or the updater was only busy, `repair` when something
 * beside a healthy NERV has to be put back first, `steps` when the update is not healthy and its other steps apply,
 * `fence` when no update can be confirmed under the typed number, `manual` when this command cannot check the service
 * and the owner has to resolve the update by hand.
 */
export class ConfirmRefused extends Error {
  readonly next: 'again' | 'repair' | 'steps' | 'fence' | 'manual';
  constructor(message: string, next: ConfirmRefused['next']) {
    super(message);
    this.next = next;
  }
}

/** The receipt of an update the owner already confirmed under this fence. */
export function confirmedUpdate(host: ServiceHost, fence: number): ServiceReceipt | undefined {
  const db = journal(host.context);
  try {
    const row = db?.prepare("SELECT receipt FROM operations WHERE json_extract(receipt,'$.fence')=?").get(fence) as
      { receipt: string } | undefined;
    const receipt = row && (JSON.parse(row.receipt) as ServiceReceipt);
    return receipt?.state === 'completed' && receipt.confirmed ? receipt : undefined;
  } finally {
    db?.close();
  }
}

/** The uncertain update that holds the lifecycle under this fence, with its plan; anything else is refused. */
function uncertainUpdate(host: ServiceHost, fence: number): { receipt: ServiceReceipt; plan: ServicePlan } {
  const none = () => new ConfirmRefused(`No uncertain update holds fence ${fence}.`, 'fence');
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
    if (!receipt.steps.at(-1)?.startsWith('verify:'))
      throw new ConfirmRefused(
        `The update at fence ${fence} did not end at its last check (${receipt.steps.at(-1)}).`,
        'steps',
      );
    return { receipt, plan };
  } finally {
    db?.close();
  }
}

/**
 * Why the health check failed. A NERV that did not answer in time is looked at once more: on the new version it may have
 * recovered, be busy, or still start, and none of these leads to the steps that stop it.
 */
async function unhealthy(host: ServiceHost, plan: ServicePlan, health: ServiceHealthCheck): Promise<ConfirmRefused> {
  const failed = `NERV did not pass its health check (${health.failures.join('; ')}).`;
  if (health.commit !== null) return new ConfirmRefused(failed, 'steps');
  const o = await host.inspect();
  const outcome = o.doctor?.outcome;
  let now: string | undefined;
  if (o.definition === 'owned' && o.registration === 'owned' && o.revision === plan.nextRevision) {
    if (o.runtime === 'owned') now = 'It answers now.';
    else if (o.runtime === 'unknown' && (outcome === 'busy' || outcome === 'timeout')) now = 'It runs, but it is busy.';
    else if (o.runtime === 'unknown' && outcome === 'error' && o.pids.length)
      now = `Its processes are there (pid ${o.pids.join(', ')}), but it takes no connection: it starts slowly or crashes. If the next try names other pids, it crashes: then go on with the next steps the update printed.`;
  }
  return now ? new ConfirmRefused(`${failed} ${now}`, 'again') : new ConfirmRefused(failed, 'steps');
}

/**
 * The profile files changed since the update's own backup: files, and settings by name, never a value; a key that NERV
 * does not know is only counted. Undefined when that backup cannot tell.
 */
function changedProfile(host: ServiceHost, receipt: ServiceReceipt, plan: ServicePlan) {
  try {
    const { home } = host.context;
    const { dir, files } = verifyUpdateBackup(
      host.context,
      plan.digest,
      plan.before.schema,
      receipt.rehearsal?.source.digest,
    );
    const read = (folder: string) =>
      JSON.parse(readFileSync(join(folder, 'config.json'), 'utf8')) as Record<string, unknown>;
    const was = read(dir),
      now = read(home);
    const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
      (key) => canonical(was[key] ?? null) !== canonical(now[key] ?? null),
    );
    const known = changed.filter(isSetting),
      others = changed.length - known.length;
    return {
      settings: [...known, ...(others ? [`${others} other setting${others === 1 ? '' : 's'}`] : [])],
      files: ['token', 'base-key', 'base.pub'].filter((name) => fileHash(join(home, name)) !== files[name]),
    };
  } catch {
    return undefined;
  }
}

/**
 * What the start of the update checked beside the running service, and may have changed since. A changed setting is
 * accepted, as a fresh start accepts it, and so is a changed token, which the health check just used; both are returned
 * by name. A changed key is not: nothing here shows which one NERV runs with.
 */
function checkSelected(host: ServiceHost, receipt: ServiceReceipt, plan: ServicePlan, o: ServiceObservation): string[] {
  const schema = receipt.rehearsal?.result?.schema ?? plan.before.schema;
  if (o.schema !== schema) throw new ConfirmRefused(`The database schema is ${o.schema}, expected ${schema}.`, 'steps');
  if (!o.clean) throw new ConfirmRefused('The install folder has changed files.', 'repair');
  if (o.profile === plan.before.profile) return [];
  const changed = changedProfile(host, receipt, plan);
  if (!changed)
    throw new ConfirmRefused(
      "NERV's configuration or keys changed since the update began, and the update's backup cannot tell which.",
      'repair',
    );
  const keys = changed.files.filter((name) => name !== 'token');
  if (keys.length) throw new ConfirmRefused(`NERV's ${keys.join(' and ')} changed since the update began.`, 'repair');
  return [...changed.settings, ...changed.files];
}

/**
 * B-589-T02: closes an update that ended uncertain at its last check, or right after it, although NERV runs. It asks the
 * full health check and the final look again, compares schema, checkout and profile, and writes only when all pass: the
 * journal is the one thing it changes, in one transaction that refuses a receipt or an owner other than the ones it checked. It never stops, starts or changes NERV.
 */
export async function confirmRunningUpdate(host: ServiceHost, fence: number): Promise<ServiceReceipt> {
  const { receipt, plan } = uncertainUpdate(host, fence);
  // A pid the system gave to another program counts as gone; one whose identity cannot be read counts as the updater.
  if (processAlive(receipt.pid)) {
    const now = await (host.identity ?? processIdentity)(receipt.pid);
    if (!now || now === receipt.identity)
      throw new ConfirmRefused(`The process that ran the update still runs (pid ${receipt.pid}).`, 'again');
  }
  if (!host.health) throw new ConfirmRefused('This service has no health check.', 'manual');
  let health: ServiceHealthCheck, changed: string[];
  try {
    health = await host.health(plan);
    if (!health.ok) throw await unhealthy(host, plan, health);
    if (!health.nervousPid) throw new ConfirmRefused('The health check did not name the process id of NERV.', 'steps');
    changed = checkSelected(host, receipt, plan, await finalLook(host, plan, health));
  } catch (error) {
    if (error instanceof FinalLookError) throw new ConfirmRefused(error.message, error.passing ? 'again' : 'steps');
    if (error instanceof CommandTimedOut) throw new ConfirmRefused(error.message, 'again');
    throw error;
  }
  const done: ServiceReceipt = {
    ...receipt,
    state: 'completed',
    confirmed: { at: new Date().toISOString(), health, ...(changed.length ? { changed } : {}) },
  };
  const db = journal(host.context, true)!;
  try {
    return journalTransaction(db, () => {
      const owner = db.prepare('SELECT * FROM resource WHERE id=1').get();
      const now = stored(db, receipt.digest);
      // The same command in another terminal was first.
      if (now?.state === 'completed' && now.confirmed) return now;
      if (
        !now ||
        canonical(now) !== canonical(receipt) ||
        owner?.digest !== receipt.digest ||
        owner.fence !== receipt.fence ||
        owner.nonce !== receipt.nonce ||
        owner.pid !== receipt.pid
      )
        throw new ConfirmRefused(`The update at fence ${fence} changed during the checks.`, 'again');
      db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(done), done.digest);
      db.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(done.fence, done.nonce);
      return done;
    });
  } finally {
    db.close();
  }
}
