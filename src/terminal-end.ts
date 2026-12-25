/**
 * F-174-T72: ends every terminal when the owner stops NERV for good (docs/decisions/terminal-host-job.md). A signal always
 * means that the terminals go on, so `nerv service stop`, `uninstall`, an owner's `lifecycle-apply` of either and `kaji
 * promote` ask the running service first, stop it, and then end the host. An update takes none of these steps.
 */
import { existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { macProbes, type RunProgram } from './apps-state.ts';
import { readConfig, readToken } from './config.ts';
import { endAllOnHost } from './terminal-host-link.ts';
import {
  TERMINAL_HOST_LABEL,
  askHostJob,
  bootoutHostJob,
  hostSecretPath,
  hostSocketPath,
  terminalsDir,
  usesHostJob,
} from './terminal-launchd.ts';

const ANSWER_MS = 15_000;

export interface TerminalEnds {
  /** Asks the service that still runs; when it does not say that all ended, `after` ends them. */
  before(): Promise<void>;
  /** Once the service is stopped: ends what is left and the host. `forGood`: no later service comes for the exits. */
  after(forGood: boolean): Promise<void>;
}

export function terminalEnds(
  home: string,
  options: {
    label?: string;
    uid?: number;
    userHome?: string;
    platform?: NodeJS.Platform;
    run?: RunProgram;
    /** Whether the service is installed: one in the foreground is not stopped by these commands. */
    installed?: () => boolean;
    say?: (line: string) => void;
  } = {},
): TerminalEnds {
  const {
    label = TERMINAL_HOST_LABEL,
    uid = process.getuid?.() ?? -1,
    run = macProbes.run,
    say = (line) => console.error(line),
    installed = () =>
      ['io.nerv.agent', 'io.nodo.agent'].some((x) => existsSync(join(homedir(), 'Library/LaunchAgents', `${x}.plist`))),
  } = options;
  const own = usesHostJob(home, options);
  const place = { socketPath: hostSocketPath(home), secretPath: hostSecretPath(home) };
  return {
    async before() {
      if (!own || !installed()) return;
      try {
        await fetch(`http://127.0.0.1:${readConfig(home).port}/api/terminals/end`, {
          method: 'POST',
          headers: { authorization: `Bearer ${readToken(home)}` },
          signal: AbortSignal.timeout(ANSWER_MS),
        });
      } catch {
        /* no service answers: `after` ends them */
      }
    },
    async after(forGood) {
      if (!own) return;
      const job = await askHostJob(run, uid, label);
      if (job.pid !== undefined) {
        const { ended, exits } = await endAllOnHost(place).catch(() => ({ ended: false, exits: 0 }));
        // The host keeps them, for a day at most: the next service writes them into the ledger.
        if (ended && exits && !forGood) return;
      }
      // Its signal hangs up every shell that is still there.
      if (!(await bootoutHostJob(run, uid, label))) {
        say(`The terminal host did not end. To end it: launchctl bootout gui/${uid}/${label}`);
        return;
      }
      if (forGood) rmSync(terminalsDir(home), { recursive: true, force: true });
      else for (const path of Object.values(place)) rmSync(path, { force: true });
    },
  };
}
