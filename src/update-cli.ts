import type { ServiceHost } from './node-lifecycle-execution.ts';
import { linuxServiceHost } from './node-lifecycle-linux.ts';
import { macServiceHost } from './node-lifecycle-mac.ts';
import { windowsServiceHost } from './node-lifecycle-windows.ts';
import { lifecycleGit, nervUpdate } from './nerv-update.ts';
import { writeUpdaterResult } from './updater-result.ts';
import { readConfig } from './config.ts';

const USAGE = 'Usage: nerv update [--check | --release-stop FENCE]';

/** `--check`, or `--release-stop FENCE` alone with a positive safe-integer fence (B-270); anything else is the usage. */
export function updateArgs(args: string[]): { check: boolean; releaseStop?: number } {
  if (args[0] === '--release-stop') {
    const fence = args.length === 2 && /^[1-9]\d*$/.test(args[1]!) ? Number(args[1]) : NaN;
    if (!Number.isSafeInteger(fence)) throw Error(USAGE);
    return { check: false, releaseStop: fence };
  }
  if (args.some((a) => a !== '--check')) throw Error(USAGE);
  return { check: args.includes('--check') };
}

/** `nerv update [--check | --release-stop FENCE]` (F-117-T02, B-270): wiring only; the logic is in nerv-update.ts. */
export async function updateCommand(args: string[], home: string): Promise<void> {
  const options = updateArgs(args);
  if (!['darwin', 'linux', 'win32'].includes(process.platform))
    throw Error('nerv update supports macOS, Linux and Windows only; nothing was changed.');
  // The host resolves the install folder (~/.nerv-app, or NERV_INSTALL), not the checkout this command runs from.
  const host: ServiceHost =
    process.platform === 'win32'
      ? windowsServiceHost(home)
      : process.platform === 'linux'
        ? linuxServiceHost(home)
        : macServiceHost(home);
  const report = await nervUpdate(
    {
      host,
      git: lifecycleGit,
      writeResult: (result) => writeUpdaterResult(home, result),
      language: readConfig(home).language === 'it' ? 'it' : 'en',
    },
    options,
  );
  console.log(report.lines.join('\n'));
  if (!report.ok) process.exitCode = 1;
}
