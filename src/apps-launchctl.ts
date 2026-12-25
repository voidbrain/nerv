import { askLaunchd, type Probes } from './apps-state.ts';
import { agentPath, appLabel, appPort, type AppsPlace, type MacApp } from './apps.ts';

/** F-265-T04: the two launchctl calls that change something, on the app's own label and file, and the proof of a stop. */
const STOP_LIMIT_MS = 30_000;

export function launchctl(
  probes: Probes,
  place: AppsPlace,
  verb: 'bootstrap' | 'bootout',
  app: MacApp,
): Promise<{ status: number }> {
  const domain = `gui/${place.uid}`;
  const args =
    verb === 'bootstrap'
      ? [verb, domain, agentPath(place, app.id, app.app.runs)]
      : [verb, `${domain}/${appLabel(app.id)}`];
  // No answer in time is no result: the look afterwards decides.
  return probes.run('/bin/launchctl', args).catch(() => ({ status: -1 }));
}

/** True when launchd no longer lists the label and, if `quiet`, the port accepts no connection. */
export async function letGo(
  probes: Probes,
  pause: (ms: number) => Promise<unknown>,
  place: AppsPlace,
  app: MacApp,
  quiet: boolean,
): Promise<boolean> {
  const until = probes.now() + STOP_LIMIT_MS;
  for (;;) {
    const loaded = await askLaunchd(probes, place.uid, app.id).catch(() => undefined);
    if (loaded === null && !(quiet && (await probes.connects(appPort(app.app.address))))) return true;
    if (probes.now() >= until) return false;
    await pause(500);
  }
}
