/** F-256-T18: starts the updater with the parts of the running service, and says how NERV's own updates ended (B-108). */
import { inLanguage } from './notice-italian.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { approvalsInTheWay, runsInTheWay } from './approval-pages.ts';
import type { AppRunner } from './apps-launchd.ts';
import { buildInfo } from './build.ts';
import { readConfig, readToken } from './config.ts';
import type { Runtime } from './runtime.ts';
import type { UpdateControl } from './server-update.ts';
import { newestGreenRevision, type NewestGreen } from './update-green.ts';
import { defaultAutoUpdatePolicy } from './update-policy.ts';
import { reportUpdaterResult } from './updater-result.ts';
import { Updater, type Unit } from './updater-role.ts';
import {
  appUnits,
  besideNerv,
  coordinatorUnit,
  lacking,
  lookAfter,
  mainReader,
  ownPages,
  readBefore,
  type MainReader,
} from './updater-units.ts';
import { rounds } from './watch-rounds.ts';

const ROUND_MS = 5 * 60_000;
export const NERV_UNIT = 'nerv';

/** The newest revision for NERV's own schedule, without one that was put back because something stopped working. */
export async function newestUntried(updater: Updater | undefined, installed: string): Promise<NewestGreen> {
  const newest = await newestGreenRevision(installed);
  return 'revision' in newest && updater?.triedBadly(NERV_UNIT, newest.revision)
    ? { reason: `${newest.revision.slice(0, 9)} was tried and did not work: a newer one is waited for.` }
    : newest;
}

/** NERV itself: its own schedule updates it; this only looks, and goes back through the same guards. */
export function nervUnit(from: {
  commit: string | null;
  target: string;
  main: MainReader;
  runs(): Promise<number>;
  approvals(): Promise<number>;
  evaluate: UpdateControl['evaluate'] | undefined;
}): Unit {
  const { commit, target, main, evaluate } = from;
  return {
    id: NERV_UNIT,
    project: NERV_UNIT,
    name: 'NERV',
    target,
    async running() {
      if (!commit) throw new Error('the commit of this copy is not known');
      return commit;
    },
    newest: (running) => main(NERV_UNIT, running),
    async hold() {
      if (await from.runs()) return 'Something it is doing would end.';
      return (await from.approvals()) ? 'A card waits for your answer.' : null;
    },
    ...(evaluate
      ? {
          async back(revision) {
            const { outcome, reasons } = await evaluate({ target, channel: 'main', revision });
            if (outcome !== 'started' && outcome !== 'completed') throw new Error(reasons.join(' '));
          },
        }
      : {}),
  };
}

export function startUpdaterRole(from: {
  runtime: Runtime;
  home: string;
  apps: AppRunner;
  control: UpdateControl | undefined;
  port: number;
}): { stop(): void } {
  const { runtime, home, apps, control, port } = from;
  // B-108-T02: report the result the outside updater left (Update now, the scheduled apply, a terminal run): the update
  // restarts this service before the updater finishes, so look every 30 s, report once.
  const report = rounds(
    'Updater result',
    async () => {
      const live = readConfig(home);
      const language = live.language === 'it' ? 'it' : 'en';
      await reportUpdaterResult(home, (message, level) => runtime.notice(message, { level }), language, live.timeZone);
    },
    30_000,
  );
  report.unref();
  const spoken = () => (readConfig(home).language === 'it' ? 'it' : 'en');
  const main = mainReader(join(homedir(), '.coordinator-index', 'clones'));
  const pages = ownPages(`http://127.0.0.1:${port}`, () => readToken(home));
  const { commit } = buildInfo();
  const beside = besideNerv(pages, runtime.laneDb());
  const nerv: Unit = {
    ...nervUnit({
      commit,
      target: readConfig(home).base.id,
      main,
      runs: () => runsInTheWay(runtime),
      approvals: () => approvalsInTheWay(runtime),
      evaluate: control?.evaluate,
    }),
    also: beside.also,
  };
  const onMac = process.platform === 'darwin';
  const updater = new Updater(runtime.laneDb(), {
    units: async () => [
      nerv,
      ...(onMac ? [coordinatorUnit(main), ...appUnits(apps, main, () => readConfig(home).codingRepos ?? [])] : []),
    ],
    now: async () => ({ ...(await readBefore(pages)), ...(await beside.now()) }),
    look: (before) => lookAfter(pages, before),
    lacking: () => lacking(pages),
    policy: () => readConfig(home).updatePolicy ?? defaultAutoUpdatePolicy(),
    timeZone: () => runtime.scheduleSettings().timeZone,
    notify: (message, level) => void runtime.notice(inLanguage(message, spoken()), { level }).catch(() => {}),
  });
  runtime.updater = updater;
  const timer = rounds('Updater', async () => (await runtime.watchesHere()) && updater.tick(), ROUND_MS);
  return {
    stop() {
      clearInterval(report);
      clearInterval(timer);
    },
  };
}
