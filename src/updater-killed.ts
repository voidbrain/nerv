/**
 * B-555-T05: what happens when the updater's own process was ended after it stopped NERV. The updater cannot start NERV
 * again nor say that it is off, so the process that watches it does (src/updater-job.ts), and NERV itself when the
 * service manager starts it and it may not run (src/service-startup.ts).
 */
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readConfig } from './config.ts';
import { startAgain, type ManualUpdateResult } from './manual-update.ts';
import {
  area,
  hostKind,
  journal,
  type HeldReports,
  type HeldStart,
  type ServiceHost,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';
import { handlerGone, heldReceipt, releaseUntouched, unfinishedSteps } from './service-startup.ts';
import { WATCH } from './updater-job.ts';
import { sendNotice } from './updater-notice.ts';
import { writeUpdaterResult } from './updater-result.ts';
import { markUpdaterFailed } from './updater-status.ts';

const RETRY_MS = 60_000;
type Operation = { receipt: ServiceReceipt; action: string };

/** The journal's operations, the newest first. */
function operations(host: ServiceHost): Operation[] {
  const db = journal(host.context);
  try {
    const rows = (db
      ?.prepare(
        "SELECT receipt, json_extract(plan,'$.action') AS action FROM operations ORDER BY json_extract(receipt,'$.fence') DESC",
      )
      .all() ?? []) as { receipt: string; action: string }[];
    return rows.map(({ receipt, action }) => ({ receipt: JSON.parse(receipt) as ServiceReceipt, action }));
  } finally {
    db?.close();
  }
}

/** `stopped` and `stopAlive` only when that was seen. */
function off(
  host: ServiceHost,
  revision: string,
  receipt: ServiceReceipt | undefined,
  seen: { stopped?: true; stopAlive?: true } = {},
): ManualUpdateResult {
  return {
    outcome: 'uncertain',
    channel: 'main',
    revision,
    ...seen,
    reasons: ['The updater was ended before it finished.'],
    recovery: [
      seen.stopped ? 'NERV is stopped: the update did not finish.' : 'NERV may be off: the update did not finish.',
      ...(receipt ? unfinishedSteps(host, receipt) : ['nerv service status says whether NERV runs.']),
    ],
  };
}

/**
 * After the updater with this process id was killed: NERV starts again on the version it had when that updater stopped it
 * and nothing was changed; otherwise it stays as it is, and the result says what to do. Undefined when that updater left
 * nothing behind, or NERV is registered: then the service manager starts it, and its own guard decides.
 */
export async function afterKilledUpdater(
  host: ServiceHost,
  revision: string,
  pid: number,
): Promise<ManualUpdateResult | undefined> {
  const all = operations(host);
  const last = all[0];
  if (!last || last.receipt.pid !== pid || !(await handlerGone(host, last.receipt))) return undefined;
  const now = await host.inspect();
  if (now.registration !== 'absent') return undefined;
  const { receipt, action } = last;
  const untouched = heldReceipt(host)
    ? await releaseUntouched(host, receipt.fence, now)
    : receipt.state === 'refused' || (action === 'stop' && receipt.state === 'completed');
  if (!untouched)
    return off(host, revision, receipt, {
      ...(now.runtime === 'stopped' ? { stopped: true } : now.pids.length ? { stopAlive: true } : {}),
    });
  const refused: ManualUpdateResult = {
    outcome: 'refused',
    channel: 'main',
    revision,
    reasons: ['The updater was ended before it changed anything.'],
    recovery: ['Run nerv update again.'],
  };
  // A NERV that the owner had stopped stays stopped.
  const stoppedIt = all.some(
    (o) =>
      o.action === 'stop' &&
      o.receipt.state === 'completed' &&
      o.receipt.pid === pid &&
      o.receipt.identity === receipt.identity,
  );
  return stoppedIt ? startAgain({}, host, refused) : refused;
}

/** Runs the updater as a child, and does what it could not do itself when it is killed. */
export async function watchUpdater(
  host: ServiceHost,
  home: string,
  revision: string,
  command: string[] = [...process.execArgv, ...process.argv.slice(1)],
  send?: Parameters<typeof sendNotice>[2],
  pause: () => Promise<unknown> = () => sleep(RETRY_MS),
): Promise<unknown> {
  const { [WATCH]: _watch, ...env } = process.env;
  const child = spawn(process.execPath, command, { stdio: 'inherit', env });
  const ended = await new Promise<{ code: number | null; signal: string | null }>((done, fail) => {
    child.once('error', fail);
    child.once('exit', (code, signal) => done({ code, signal }));
  });
  process.exitCode = ended.code ?? 1;
  if (!ended.signal) return { updater: 'ended', status: ended.code };
  const after = await afterKilledUpdater(host, revision, child.pid!).catch((error: unknown) => {
    console.error(error);
    return off(host, revision, undefined);
  });
  if (!after) {
    markUpdaterFailed(home, { channel: 'main', revision }, Error('The updater was ended before it finished.'));
    return { updater: 'killed', nerv: 'left as it is' };
  }
  try {
    writeUpdaterResult(home, after);
  } catch (error) {
    // A full disk: the owner still hears it.
    console.error(error);
  }
  if (after.outcome !== 'uncertain') return after;
  // NERV is off, so nothing else tries again: an hour for a computer without a network, unless NERV is back before.
  const kind = after.stopped ? 'stopped' : after.stopAlive ? 'stopAlive' : 'unsure';
  for (let tries = 1; !(await sendNotice(home, kind, send)) && tries < 60; tries++) {
    await pause();
    // Not readable is not back: the text is still due.
    const now = await host.inspect().catch(() => undefined);
    if (now?.registration === 'owned') break;
  }
  return after;
}

const TOLD = 'told-stopped.json';
/**
 * NERV was started by the service manager and may not run: the owner is told once for each held operation. The manager
 * starts it every few seconds, so a text that did not go out (no network yet) is tried again once a minute.
 */
export async function tellStopped(
  host: ServiceHost,
  home: string,
  send?: Parameters<typeof sendNotice>[2],
  now = Date.now(),
): Promise<void> {
  const receipt = heldReceipt(host);
  if (!receipt || !(await handlerGone(host, receipt))) return;
  // Windows names no process of the service: there NERV must be seen not running.
  const seen = await host.inspect();
  if (hostKind(host) === 'windows-service' ? seen.runtime === 'owned' : seen.servicePid !== process.pid) return;
  const file = join(area(host.context), TOLD);
  const { fence } = receipt;
  let told: { fence?: number; sent?: boolean; at?: number } = {};
  try {
    told = JSON.parse(readFileSync(file, 'utf8')) as typeof told;
  } catch {
    /* none yet, or half written: it is written now */
  }
  const again = told.fence === fence;
  if (again && (told.sent || now - (told.at ?? 0) < RETRY_MS)) return;
  // Written before the text goes out: without it NERV would write every few seconds.
  const note = (sent: boolean) => writeFileSync(file, JSON.stringify({ fence, sent, at: now }), { mode: 0o600 });
  note(false);
  if (!again)
    appendFileSync(
      join(home, 'updater.log'),
      ['NERV is stopped: an earlier update, start or stop did not finish.', ...unfinishedSteps(host, receipt), ''].join(
        '\n',
      ),
      { mode: 0o600 },
    );
  if (await sendNotice(home, 'held', send)) note(true);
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
let started: { host: ServiceHost; start: HeldStart; home: string } | undefined;

export const heldReports = (home: string): HeldReports => ({
  refused: (host) => tellStopped(host, home),
  started: (host, start) => void (started = { host, start, home }),
});

/** Once NERV runs: says that it started although an update was held, once for each update. */
export async function tellStartedAgain(notify: (text: string) => Promise<void>, from = started): Promise<void> {
  if (!from) return;
  const { host, start, home } = from;
  const file = join(area(host.context), 'told-started');
  try {
    if (readFileSync(file, 'utf8') === String(start.fence)) return;
  } catch {
    /* not told of any yet */
  }
  try {
    await notify(STARTED[start.version][readConfig(home).language === 'it' ? 'it' : 'en'](start.fence));
    writeFileSync(file, String(start.fence), { mode: 0o600 });
  } catch (error) {
    console.error(`The start during an update was not reported: ${error instanceof Error ? error.message : 'error'}`);
  }
}
