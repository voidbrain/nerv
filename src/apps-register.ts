import { createHash } from 'node:crypto';
import type { AppChange, AppRow } from './app-row.ts';
import { AppRunner } from './apps-launchd.ts';
import { lockHolder } from './apps-lock.ts';
import { askLaunchd, type Probes } from './apps-state.ts';
import { isOpen, readRecord, updateFile, writeRecord, type UpdateRecord } from './apps-update-record.ts';
import {
  appBase,
  appsPlace,
  changeApps,
  checkAppId,
  checkRoom,
  inspectApp,
  logApp,
  readApps,
  type AppEntry,
  type AppsPlace,
  type InstalledApp,
} from './apps.ts';
import { readConfig } from './config.ts';
import { confirmAtMac, type OwnerQuestion } from './owner-confirm.ts';
import { TerminalRefused } from './terminal-refused.ts';
import { OwnerAtMac, onlyHere, type AskingPage } from './terminal-unguarded.ts';

/** The ports that NERV itself answers on. */
export function nervPorts(home: string): number[] {
  const config = readConfig(home);
  return [config.port, config.nativePort ?? 4319, ...(config.panel ? [config.panel.port] : [])];
}

/** An app as it would be registered now. */
export interface AppLook {
  apps: Map<string, AppEntry>;
  installed: InstalledApp;
  unread: string[];
  last: UpdateRecord | undefined;
}

/**
 * The last update's record, unless the app's data may still be aside: a registration, or a removal, would leave the app
 * without it. Data that is elsewhere is never set aside.
 */
export function lastUpdate(place: AppsPlace, id: string): UpdateRecord | undefined {
  const [base, file] = [appBase(place, id), updateFile(place.home, id, 'json')];
  const byHand = (where: string) =>
    `Its data can be in ${where}: put the right one in ${base}/data yourself, move ${file} away but keep it, and run this again. If the app has no launchd file, run its own installer first; the text of the old one is in that record.`;
  let last: UpdateRecord | undefined;
  try {
    last = readRecord(place.home, id);
  } catch (e) {
    throw new Error(`${(e as Error).message} ${byHand(`${base}/data, ${base}/snapshots or ${base}/data-set-aside-…`)}`);
  }
  if (last?.phase === 'back' && last.ownData) {
    const where = [...(last.hadData ? [last.snapshot] : []), last.aside].map((name) => `${base}/${name}`);
    throw new Error(
      `${id} is only half put back: tap Put back on its card. If that keeps failing: ${byHand(where.join(' or '))}`,
    );
  }
  return last;
}

/** Reads what would be registered, by every rule of the contract. */
export async function lookAtApp(place: AppsPlace, probes: Probes, ports: number[], id: string): Promise<AppLook> {
  const apps = readApps(place.home);
  if (apps.get(id)?.kind === 'site') throw new Error(`${id} is a website: remove it first.`);
  // First: halfway back, an always-on app has no launchd file to look at.
  const last = lastUpdate(place, id);
  const installed = inspectApp(place, id);
  const unread = checkRoom(place, installed, apps, ports);
  const loaded = await askLaunchd(probes, place.uid, id);
  if (loaded && loaded.path !== installed.agent)
    throw new Error(`launchd has ${id} loaded from another file: ${loaded.path}`);
  return { apps, installed, unread, last };
}

/** What a yes is for: two looks with the same mark would register the same thing. */
export const lookMark = ({ fingerprint, current, leadsTo, app }: InstalledApp): string =>
  createHash('sha256')
    .update(JSON.stringify([fingerprint, current, leadsTo, app.version, app.source.commit]))
    .digest('hex');

/** The update job writes apps.json at its end: nothing else may change the app meanwhile. */
export async function notUpdating(place: AppsPlace, probes: Probes, id: string): Promise<void> {
  if ((await lockHolder(place.home, id, probes)) === 'update')
    throw new Error(`An update of ${id} is running: try again when it is done.`);
}

/**
 * Writes the registration of what was looked at, with the owner's own idle time kept. `wrote` runs once it is saved;
 * `known`: only an app that is still registered.
 */
export function keepApp(place: AppsPlace, { installed, last }: AppLook, wrote: () => void, known = false): void {
  const { app, current, fingerprint } = installed;
  changeApps(place.home, (apps) => {
    const before = apps.get(app.id);
    if (known && before?.kind !== 'mac') throw new TerminalRefused(409, `${app.id} is not registered any more.`);
    const kept =
      before?.kind === 'mac'
        ? {
            ...(before.idleMinutes !== undefined ? { idleMinutes: before.idleMinutes } : {}),
            ...(before.previous && before.current === current ? { previous: before.previous } : {}),
          }
        : {};
    apps.set(app.id, { kind: 'mac', id: app.id, app, current, fingerprint, ...kept });
  });
  wrote();
  // The owner registered the app as it is now: there is nothing to put back any more.
  if (last && isOpen(last.phase)) writeRecord(place.home, { ...last, phase: 'done' });
}

/**
 * B-665-T01: registers again, from its card, an app that changed since the owner registered it. The page shows what would
 * run; the person at this Mac then says yes in the dialog of macOS, and the yes is for what was shown.
 */
export class AppRegister {
  readonly #runner: AppRunner;
  readonly #ports: () => number[];
  readonly #owner: OwnerAtMac;

  constructor(
    runner: AppRunner,
    confirm: ((question: OwnerQuestion) => Promise<boolean>) | undefined,
    ports: () => number[] = () => nervPorts(runner.place.home),
  ) {
    this.#runner = runner;
    this.#ports = ports;
    this.#owner = new OwnerAtMac(confirm, () => Date.now());
  }

  async #look(id: string, page: AskingPage | undefined): Promise<AppLook> {
    onlyHere(page, 'An app is registered only on the Mac itself, in a page signed in there.');
    checkAppId(id);
    const row = await this.#runner.row(id);
    if (!row) throw new TerminalRefused(404, 'No app with that id on this Mac.');
    if (row.state !== 'changed') throw new TerminalRefused(409, `${row.name} did not change: nothing to register.`);
    const { place, probes } = this.#runner;
    try {
      const look = await lookAtApp(place, probes, this.#ports(), id);
      await notUpdating(place, probes, id);
      return look;
    } catch (e) {
      throw new TerminalRefused(409, e instanceof Error ? e.message : String(e));
    }
  }

  /** What would run from now on, for the owner to read before the yes. */
  async look(id: string, page: AskingPage | undefined): Promise<AppChange> {
    const { apps, installed, unread } = await this.#look(id, page);
    const before = apps.get(id);
    const { app, current, args, leadsTo, variables, agent, fingerprint } = installed;
    const base = appBase(this.#runner.place, id);
    return {
      seen: lookMark(installed),
      name: app.name,
      what: app.what,
      before: before?.kind === 'mac' ? before.app.version : '',
      version: app.version,
      commit: app.source.commit.slice(0, 7),
      folder: `${base}/${current}`,
      runs: args.join(' ') + (leadsTo === args[0] ? '' : ` (${leadsTo})`),
      address: app.address,
      always: app.runs === 'always',
      ...(app.data === 'own' ? { data: `${base}/data` } : {}),
      agent,
      ...(app.build ? { update: { runs: app.build, from: app.source.checkout } } : {}),
      variables,
      sameWay: before?.kind === 'mac' && before.fingerprint === fingerprint,
      ...(unread.length ? { unread } : {}),
    };
  }

  async #shown(id: string, seen: unknown, page: AskingPage | undefined): Promise<AppLook> {
    const look = await this.#look(id, page);
    if (lookMark(look.installed) !== seen)
      throw new TerminalRefused(409, `${id} changed after the page showed it. Nothing was registered: look again.`);
    return look;
  }

  /** The digits that the dialog of macOS shows too. */
  async question(id: string, seen: unknown, page: AskingPage | undefined): Promise<{ question: string; code: string }> {
    await this.#shown(id, seen, page);
    return this.#owner.question('register', `${id} ${String(seen)}`, page!);
  }

  async register(
    id: string,
    seen: unknown,
    question: unknown,
    page: AskingPage | undefined,
  ): Promise<AppRow | undefined> {
    const { installed } = await this.#shown(id, seen, page);
    const target = `${id} ${String(seen)}`;
    await this.#owner.ask(question, 'register', target, `${id} ${installed.app.version}`, page!);
    const now = await this.#shown(id, seen, page);
    if (!page!.still())
      throw new TerminalRefused(403, 'The page that asked is gone or signed out, so nothing was done.');
    const { place, probes } = this.#runner;
    const { current, app } = now.installed;
    const what = `${current}, version ${app.version}, commit ${app.source.commit.slice(0, 7)}`;
    keepApp(place, now, () => logApp(place.home, id, `registered from the Apps page, ${what}`, probes.now()), true);
    // It is registered: a row that cannot be read now is no refusal.
    return this.#runner.row(id).catch(() => undefined);
  }
}

/** This base's apps, and the one way to ask the person at it: only macOS has the dialog (F-174-T73). */
export function macApps(home: string, language: 'en' | 'it') {
  const apps = new AppRunner(appsPlace(home));
  const confirm = process.platform === 'darwin' ? confirmAtMac(language) : undefined;
  return { apps, confirm, register: new AppRegister(apps, confirm) };
}
