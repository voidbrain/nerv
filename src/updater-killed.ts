/**
 * B-555-T05: what happens when the updater's own process was ended after it stopped NERV. The updater cannot start NERV
 * again nor say that it is off, so its job does it (src/updater-job.ts), and NERV itself when the Mac starts it and it
 * may not run.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAgain, type ManualUpdateResult } from './manual-update.ts';
import {
  area,
  held,
  journal,
  stored,
  type HeldStart,
  type ServiceHost,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';
import { processAlive, releaseUntouched, unfinishedSteps } from './node-lifecycle-apply.ts';

const KILLED = 'The updater was ended before it finished.';

/** The last operation the journal took, and whether it still holds the service. */
function lastOperation(host: ServiceHost): { receipt: ServiceReceipt; action: string; holds: boolean } | undefined {
  const db = journal(host.context);
  try {
    const row = db
      ?.prepare("SELECT digest, plan FROM operations ORDER BY json_extract(receipt,'$.fence') DESC LIMIT 1")
      .get() as { digest: string; plan: string } | undefined;
    const receipt = row && stored(db, row.digest);
    return receipt && { receipt, action: (JSON.parse(row!.plan) as { action: string }).action, holds: held(db) };
  } finally {
    db?.close();
  }
}

/** The steps by hand; a plan that cannot be read must not keep NERV from saying that it is off. */
function steps(host: ServiceHost, receipt: ServiceReceipt): string[] {
  try {
    return unfinishedSteps(host, receipt);
  } catch {
    return [`nerv nodes lifecycle-status --digest ${receipt.digest} says where the update stopped.`];
  }
}

function off(host: ServiceHost, revision: string | null, receipt: ServiceReceipt): ManualUpdateResult {
  return {
    outcome: 'uncertain',
    channel: 'main',
    revision,
    stopped: true,
    reasons: [KILLED],
    recovery: ['NERV is stopped: the update did not finish.', ...steps(host, receipt)],
  };
}

/**
 * After the updater with this process id was killed: NERV starts again on the version it had when nothing was changed;
 * otherwise it stays stopped, and the result says what to do. Undefined when that updater did not leave NERV off.
 */
export async function afterKilledUpdater(
  host: ServiceHost,
  revision: string,
  pid: number,
): Promise<ManualUpdateResult | undefined> {
  const last = lastOperation(host);
  if (!last || last.receipt.pid !== pid) return undefined;
  const now = await host.inspect();
  // Registered: the service manager starts it, and its own guard decides.
  if (now.registration !== 'absent') return undefined;
  const untouched = last.holds
    ? releaseUntouched(host, last.receipt.fence, now)
    : last.action === 'stop' && last.receipt.state === 'completed';
  if (!untouched) return off(host, revision, last.receipt);
  return startAgain({}, host, {
    outcome: 'refused',
    channel: 'main',
    revision,
    reasons: [KILLED],
    recovery: ['Run nerv update again.'],
  });
}

/** The service manager starts NERV every few seconds: the owner hears of one operation once. */
function firstTime(host: ServiceHost, name: string, fence: number): boolean {
  const told = join(area(host.context), name);
  if (existsSync(told) && readFileSync(told, 'utf8') === String(fence)) return false;
  rmSync(told, { force: true });
  writeFileSync(told, String(fence), { mode: 0o600, flag: 'wx' });
  return true;
}

const STARTED = {
  checked: {
    en: (fence: number) =>
      `NERV stopped while its update was not closed yet, and started again by itself on the new version, which had passed its check. To close the update, run nerv update --confirm-running ${fence} on this computer.`,
    it: (fence: number) =>
      `NERV si è fermato prima che il suo aggiornamento fosse chiuso, ed è ripartito da solo sulla nuova versione, che aveva superato il controllo. Per chiudere l’aggiornamento, esegui nerv update --confirm-running ${fence} su questo computer.`,
  },
  before: {
    en: () =>
      'The last update of NERV was interrupted before it changed anything. NERV started again on the version it had; the update can be tried again.',
    it: () =>
      'L’ultimo aggiornamento di NERV si è interrotto prima di cambiare qualcosa. NERV è ripartito sulla versione che aveva; l’aggiornamento si può ripetere.',
  },
};
/** What NERV tells the owner after it started while an update was held: once for each update. */
export function startedAgain(host: ServiceHost, start: HeldStart, language: 'en' | 'it'): string | undefined {
  return firstTime(host, 'told-started', start.fence) ? STARTED[start.version][language](start.fence) : undefined;
}

/** What to tell the owner when NERV was started and may not run: once for each operation whose updater is gone. */
export async function stoppedStart(host: ServiceHost): Promise<ManualUpdateResult | undefined> {
  const last = lastOperation(host);
  if (!last?.holds || processAlive(last.receipt.pid)) return undefined;
  if (!firstTime(host, 'told-stopped', last.receipt.fence)) return undefined;
  return off(host, null, last.receipt);
}
