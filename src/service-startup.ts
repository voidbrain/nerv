/**
 * The startup guard: whether NERV may start while an update, a start or a stop is held in the lifecycle journal, and
 * what happens to that operation then (docs/decisions/node-lifecycle.md, "Which starts are allowed while an update is held").
 */
import { rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonical } from './kaji.ts';
import { updateResolves } from './lifecycle-unresolved-stop.ts';
import {
  confirmRunningStep,
  manualRecoverySteps,
  processAlive,
  serviceEvidence,
  stopRecoverySteps,
} from './node-lifecycle-apply.ts';
import {
  area,
  handler,
  held,
  journal,
  journalTransaction,
  liveDatabase,
  planOf,
  present,
  processIdentity,
  stored,
  type ServiceHost,
  type ServiceObservation,
  type ServicePlan,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';
import { linuxServiceHost } from './node-lifecycle-linux.ts';
import { macServiceHost } from './node-lifecycle-mac.ts';
import { windowsServiceHost } from './node-lifecycle-windows.ts';

/** B-589-T03, B-555-T05: NERV started again while an update is held under `fence`: on which version. */
export interface HeldStart {
  version: 'checked' | 'before';
  fence: number;
}
/** A pid the system gave to another program counts as gone; one whose identity cannot be read counts as the handler. */
export async function handlerGone(host: ServiceHost, r: ServiceReceipt): Promise<boolean> {
  if (!processAlive(r.pid)) return true;
  const now = await (host.identity ?? processIdentity)(r.pid);
  return !!now && now !== r.identity;
}
/** The steps of an update that change neither code, data nor service. */
const NOTHING_CHANGED = /^(backup|fetch|rehearse):/;
/** An unfinished operation that got no further than those; one just accepted counts too. */
const changedNothing = (r: ServiceReceipt): boolean =>
  ['running', 'uncertain'].includes(r.state) && r.steps.every((s) => NOTHING_CHANGED.test(s));
const mayBeHeldStart = (r: ServiceReceipt): boolean =>
  changedNothing(r) || (['running', 'uncertain'].includes(r.state) && r.steps.at(-1)!.startsWith('verify:'));
/**
 * The two starts the owner allows while an update is held whose own start is over (2026-12-31): the new version once its
 * health check passed, and the old one when the updater ended before the checkout. Undefined for every other state.
 */
async function heldStart(host: ServiceHost, r: ServiceReceipt, plan: ServicePlan): Promise<HeldStart | undefined> {
  if (plan.action !== 'update' || !mayBeHeldStart(r)) return undefined;
  if (!changedNothing(r))
    return r.health?.ok === true && r.health.commit === plan.nextRevision
      ? { version: 'checked', fence: r.fence }
      : undefined;
  if (!(await handlerGone(host, r))) return undefined;
  return { version: 'before', fence: r.fence };
}
/** The start is the service manager's own, on that version, with the code, settings and database layout it had then. */
async function mayStartHeld(host: ServiceHost, start: HeldStart, r: ServiceReceipt, plan: ServicePlan) {
  const { nextRevision: _next, ...old } = plan;
  const before = start.version === 'before';
  const db = liveDatabase(join(host.context.home, 'nerv.sqlite'));
  try {
    const schema = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if (schema !== (before ? plan.before.schema : (r.rehearsal?.result?.schema ?? plan.before.schema))) return false;
  } finally {
    db.close();
  }
  return host.authorizedStart!(before ? old : plan);
}
/** The receipt that holds the service under this fence, changed by `change` in one transaction; false when it is not that one. */
async function whenGone(
  host: ServiceHost,
  fence: number,
  change: (receipt: ServiceReceipt, plan: ServicePlan) => { receipt: ServiceReceipt; release: boolean } | undefined,
): Promise<boolean> {
  const seen = heldReceipt(host);
  if (seen?.fence !== fence || !(await handlerGone(host, seen))) return false;
  const db = journal(host.context, true)!;
  try {
    return journalTransaction(db, () => {
      const owner = db.prepare('SELECT * FROM resource WHERE id=1').get();
      const receipt = owner && stored(db, String(owner.digest));
      if (
        !receipt ||
        canonical(receipt) !== canonical(seen) ||
        owner.fence !== fence ||
        owner.nonce !== receipt.nonce ||
        owner.pid !== receipt.pid
      )
        return false;
      const { plan } = db.prepare('SELECT plan FROM operations WHERE digest=?').get(receipt.digest) as { plan: string };
      const done = change(receipt, planOf(JSON.parse(plan), host));
      if (!done) return false;
      db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(done.receipt), receipt.digest);
      if (done.release)
        db.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt.fence, receipt.nonce);
      return true;
    });
  } finally {
    db.close();
  }
}
export function heldReceipt(host: ServiceHost): ServiceReceipt | undefined {
  const db = journal(host.context);
  try {
    if (!held(db)) return undefined;
    return stored(db, String(db!.prepare('SELECT digest FROM resource WHERE id=1').get()!.digest));
  } finally {
    db?.close();
  }
}
/**
 * B-555-T05: closes as refused the update under this fence whose handler is gone and that changed neither code, data nor
 * service. `now` is compared with the plan; NERV's own start leaves it out, since its guard compared the same things.
 */
export const releaseUntouched = (host: ServiceHost, fence: number, now?: ServiceObservation): Promise<boolean> =>
  whenGone(host, fence, (receipt, p) => {
    if (p.action !== 'update' || !changedNothing(receipt)) return undefined;
    if (now && canonical(serviceEvidence(now)) !== canonical(serviceEvidence(p.before))) return undefined;
    if (receipt.steps.at(-1) === 'backup:started')
      rmSync(join(area(host.context), 'backups', p.digest), { recursive: true, force: true });
    const refusal = 'The updater was ended before it changed anything.';
    return { receipt: { ...receipt, state: 'refused', refusal }, release: true };
  });
/** B-589-T03: an update whose handler ended during the last check becomes uncertain, so that `--confirm-running` can close it. */
const leaveUncertain = (host: ServiceHost, fence: number): Promise<boolean> =>
  whenGone(host, fence, (receipt, p) =>
    receipt.state === 'running'
      ? { receipt: { ...receipt, state: 'uncertain', recovery: recoverySteps(p, receipt) }, release: false }
      : undefined,
  );
/** The steps to take by hand after an operation whose handler is gone, as its own end would have named them. */
function recoverySteps(p: ServicePlan, r: ServiceReceipt): string[] {
  if (p.action === 'stop') return stopRecoverySteps(p, r.fence);
  const steps = manualRecoverySteps(p, r.rehearsal?.result?.forwardOnly === true);
  return p.action === 'update' && r.steps.at(-1)?.startsWith('verify:')
    ? [confirmRunningStep(r.fence), ...steps]
    : steps;
}
/** Those of a stored operation; a plan that cannot be read must not keep NERV from saying that it is off. */
export function unfinishedSteps(host: ServiceHost, r: ServiceReceipt): string[] {
  const db = journal(host.context);
  try {
    const row = db!.prepare('SELECT plan FROM operations WHERE digest=?').get(r.digest) as { plan: string };
    return recoverySteps(planOf(JSON.parse(row.plan), host), r);
  } catch {
    return [`nerv nodes lifecycle-status --digest ${r.digest} says where it stopped.`];
  } finally {
    db?.close();
  }
}
/**
 * A retained resource fences ordinary startup. Only the exact manager-owned start already recorded by its live handler
 * can pass, and the two of `heldStart`, which it returns.
 */
export async function assertServiceStartup(host: ServiceHost, managedStart = false): Promise<HeldStart | undefined> {
  const db = journal(host.context);
  if (!db) return undefined;
  let snapshot: ServiceReceipt | undefined, plan: ServicePlan | undefined, again: HeldStart | undefined;
  try {
    if (!held(db)) return undefined;
    const owner = db.prepare('SELECT * FROM resource WHERE id=1').get()!;
    snapshot = stored(db, String(owner.digest));
    if (!snapshot || snapshot.fence !== owner.fence || snapshot.nonce !== owner.nonce || snapshot.pid !== owner.pid)
      throw Error('Lifecycle ownership requires reconciliation.');
    const unresolved = 'Lifecycle operation is unresolved; inspect its receipt before startup.';
    const starting = snapshot.state === 'running' && snapshot.steps.at(-1) === 'start:started';
    if (!managedStart || !host.authorizedStart || !(starting || mayBeHeldStart(snapshot))) throw Error(unresolved);
    const row = db.prepare('SELECT plan FROM operations WHERE digest=?').get(snapshot.digest) as { plan: string };
    plan = planOf(JSON.parse(row.plan), host);
    if (!starting) {
      again = await heldStart(host, snapshot, plan);
      if (!again) throw Error(unresolved);
    }
  } finally {
    db.close();
  }
  if (
    !snapshot ||
    !plan ||
    // An update starts the candidate revision, whose lifecycle files may differ from the installed code that made the
    // plan; the live applying handler (identity below) checked its own handler at apply time and owns this start.
    (plan.action !== 'update' && plan.handler !== handler()) ||
    (again
      ? !(await mayStartHeld(host, again, snapshot, plan))
      : (await (host.identity ?? processIdentity)(snapshot.pid)) !== snapshot.identity ||
        !(await host.authorizedStart!(plan)))
  )
    throw Error('Lifecycle startup is not authorized by the live selected operation.');
  const check = journal(host.context)!;
  try {
    const owner = check.prepare('SELECT * FROM resource WHERE id=1').get();
    if (!owner) return undefined;
    const current = stored(check, snapshot.digest);
    if (
      !current ||
      canonical(current) !== canonical(snapshot) ||
      owner.digest !== snapshot.digest ||
      owner.fence !== snapshot.fence ||
      owner.nonce !== snapshot.nonce ||
      owner.pid !== snapshot.pid
    )
      throw Error('Lifecycle startup ownership changed.');
  } finally {
    check.close();
  }
  return again;
}
/** What is done about a start of NERV itself while an operation is held (src/updater-killed.ts). */
export interface HeldReports {
  /** B-555-T05: NERV may not start. */
  refused(host: ServiceHost): Promise<void>;
  /** B-589-T03: NERV starts all the same. */
  started(host: ServiceHost, start: HeldStart): void;
}
/** The guard with what follows from it. Only a failed close of an untouched update refuses a start; a failed report never changes the answer. */
export async function guardService(host: ServiceHost, managed: boolean, reports?: HeldReports): Promise<void> {
  let start: HeldStart | undefined;
  try {
    start = await assertServiceStartup(host, managed);
    if (start?.version === 'before' && !(await releaseUntouched(host, start.fence)) && heldReceipt(host))
      throw Error('Lifecycle operation is unresolved; the interrupted update could not be closed.');
  } catch (error) {
    if (managed) await reports?.refused(host).catch(unsaid);
    throw error;
  }
  if (!start) return;
  try {
    if (start.version === 'checked') await leaveUncertain(host, start.fence);
    // An updater that still runs closes its update itself.
    if (heldReceipt(host)?.state !== 'running') reports?.started(host, start);
  } catch (error) {
    unsaid(error);
  }
}
const unsaid = (error: unknown) =>
  console.error(`The held update was not reported: ${error instanceof Error ? error.message : String(error)}`);
/** The OS service manages only the user's default data folder (every lifecycle host refuses another profile), so a
 * command on another folder, such as a test's temporary home, never reads the service journal (B-365, B-273: an
 * unresolved live update failed every local CLI test). The folder is compared by identity, so a symlink or another
 * case of ~/.nerv stays fenced; `actsOnService` keeps the fence for the legacy `nerv service` actions, which drive the
 * one OS service whatever folder they are given. `passes` lets the command through that resolves what is held (B-488). */
export async function guardLocalService(
  home: string,
  managedStart = false,
  actsOnService = false,
  passes?: (host: ServiceHost) => boolean,
  reports?: HeldReports,
): Promise<void> {
  const serviceHome = resolve(join(homedir(), '.nerv'));
  if (process.platform !== 'darwin' && process.platform !== 'linux' && process.platform !== 'win32') return;
  const own = sameFolder(home, serviceHome);
  if ((!own && !actsOnService) || !present(join(homedir(), '.nerv-lifecycle'))) return;
  const host =
    process.platform === 'win32'
      ? windowsServiceHost(serviceHome)
      : process.platform === 'linux'
        ? linuxServiceHost(serviceHome)
        : macServiceHost(serviceHome);
  if (passes?.(host)) return;
  await guardService(host, managedStart && own, reports);
}
function sameFolder(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    const x = statSync(a),
      y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return false;
    throw e;
  }
}
/** The guard of a `nerv` command: which ones it is asked for, and which start NERV itself. */
export async function guardCommand(home: string, command: string | undefined, args: string[], reports: HeldReports) {
  if (
    ['nodes', 'help', 'backup'].includes(command ?? 'help') ||
    (command === 'root-migration' && args[0] !== 'apply') ||
    (command === 'service' && args[0] === 'status')
  )
    return;
  await guardLocalService(
    home,
    command === 'serve' || command === 'launch',
    command === 'service',
    command === 'update' ? updateResolves(args) : undefined,
    reports,
  );
}
