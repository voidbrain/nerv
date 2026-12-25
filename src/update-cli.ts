import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { databasePath } from './config.ts';
import { clearDrain } from './eva-jobs.ts';
import { liveDatabase, type ServiceHost } from './node-lifecycle-execution.ts';
import { linuxServiceHost } from './node-lifecycle-linux.ts';
import { macServiceHost } from './node-lifecycle-mac.ts';
import { windowsServiceHost } from './node-lifecycle-windows.ts';
import { lifecycleGit, nervUpdate } from './nerv-update.ts';
import { writeUpdaterResult } from './updater-result.ts';
import { noticeStopped } from './updater-notice.ts';
import type { ManualUpdateResult } from './manual-update.ts';
import { readConfig } from './config.ts';
import { markUpdaterFailed, markUpdaterRunning } from './updater-status.ts';
import { updateProgress } from './update-progress.ts';

const USAGE =
  'Usage: nerv update [--check | --release-stop FENCE | --confirm-running FENCE | --background | --cancel-drain]';

/**
 * `--check`, or `--release-stop FENCE` (B-270) or `--confirm-running FENCE` (B-589) alone with a positive safe-integer
 * fence, or `--background` or
 * `--cancel-drain` alone (F-226); anything else is the usage.
 */
export function updateArgs(args: string[]): {
  check: boolean;
  releaseStop?: number;
  confirmRunning?: number;
  background?: true;
  cancelDrain?: true;
} {
  if (args.length === 1 && args[0] === '--background') return { check: false, background: true };
  if (args.length === 1 && args[0] === '--cancel-drain') return { check: false, cancelDrain: true };
  if (args[0] === '--release-stop' || args[0] === '--confirm-running') {
    const fence = args.length === 2 && /^[1-9]\d*$/.test(args[1]!) ? Number(args[1]) : NaN;
    if (!Number.isSafeInteger(fence)) throw Error(USAGE);
    return { check: false, [args[0] === '--release-stop' ? 'releaseStop' : 'confirmRunning']: fence };
  }
  if (args.some((a) => a !== '--check')) throw Error(USAGE);
  return { check: args.includes('--check') };
}

/** `nerv update [--check | --release-stop FENCE | --confirm-running FENCE]` (F-117-T02, B-270, B-589): wiring only; the logic is in nerv-update.ts. */
export async function updateCommand(args: string[], home: string): Promise<void> {
  const options = updateArgs(args);
  if (!['darwin', 'linux', 'win32'].includes(process.platform))
    throw Error('nerv update supports macOS, Linux and Windows only; nothing was changed.');
  // F-226: the waiting update sees its drain gone and stops without changing anything.
  if (options.cancelDrain) {
    const db = liveDatabase(databasePath(home), false);
    try {
      console.log(
        clearDrain(db)
          ? 'Drain cancelled: NERV starts coding jobs again; the waiting update stops without changing anything.'
          : 'No drain is waiting (none, or the update is already past waiting and ends it itself); nothing was changed.',
      );
    } finally {
      db.close();
    }
    return;
  }
  // F-226: the same update in its own session, so it outlives this terminal while it drains; its output is the log.
  if (options.background) {
    const log = join(home, 'updater.log');
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'update'], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')],
    });
    // B-586-T03: said below; unheard, the raw error would end the command first.
    child.on('error', () => undefined);
    if (!child.pid) throw Error('The background update did not start; nothing was changed. Run nerv update instead.');
    child.unref();
    console.log(
      `nerv update runs in the background (pid ${child.pid}); its output goes to ${log} and the inbox reports the result. \`nerv update --cancel-drain\` cancels a drain.`,
    );
    return;
  }
  // The host resolves the install folder (~/.nerv-app, or NERV_INSTALL), not the checkout this command runs from.
  const host: ServiceHost =
    process.platform === 'win32'
      ? windowsServiceHost(home)
      : process.platform === 'linux'
        ? linuxServiceHost(home)
        : macServiceHost(home);
  let run: { channel: string; revision: string } | undefined;
  let ended: ManualUpdateResult | undefined;
  const language = readConfig(home).language === 'it' ? 'it' : 'en';
  const progress = updateProgress(process.stdout, process.env, language);
  const report = await nervUpdate(
    {
      host,
      git: lifecycleGit,
      writeResult: (result) => writeUpdaterResult(home, (ended = result)),
      language,
      progress,
      // The step's line is closed first, or it would go on writing over the question.
      ...(process.stdin.isTTY && process.stdout.isTTY
        ? {
            ask: async (question: string) => {
              progress.done(true);
              const lines = createInterface({ input: process.stdin, output: process.stdout });
              try {
                return await lines.question(question);
              } finally {
                lines.close();
              }
            },
          }
        : {}),
      // F-226: the Health page shows the run and its steps.
      onStart: (started) => markUpdaterRunning(home, (run = started)),
    },
    options,
  ).catch(async (error: unknown) => {
    progress.done(false);
    // B-555-T02: a full disk refuses the result's file; the owner still hears that NERV is stopped.
    if (ended) await noticeStopped(home, ended);
    // The Health page shows a failed run, never one left "running" (as nodes self-update does).
    if (run) markUpdaterFailed(home, run, error);
    throw error;
  });
  progress.done(report.ok);
  console.log(report.lines.join('\n'));
  if (report.result) await noticeStopped(home, report.result);
  if (!report.ok) process.exitCode = 1;
}
