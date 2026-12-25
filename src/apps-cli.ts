import { createInterface } from 'node:readline/promises';
import {
  IDLE_MINUTES,
  appBase,
  appsPlace,
  changeApps,
  checkAppId,
  checkRoom,
  checkSite,
  inspectApp,
  isIdleTime,
  logApp,
  readApps,
  type AppEntry,
  type AppsPlace,
  type InstalledApp,
} from './apps.ts';
import { lockHolder } from './apps-lock.ts';
import { appRows, askLaunchd, macProbes, type Probes } from './apps-state.ts';
import {
  isOpen,
  jobLabel,
  readRecord,
  updateFile,
  updateWork,
  writeRecord,
  type UpdateRecord,
} from './apps-update-record.ts';
import { UpdateJob } from './apps-update.ts';
import { readConfig } from './config.ts';

/**
 * F-265-T03: `nerv apps`. The only way to register an app: the owner, in a terminal, after reading what will run and
 * typing the app's id (docs/decisions/app-contract.md, "Who may register").
 */
export interface AppsTerminal {
  /** Both the input and the output are a terminal. */
  interactive: boolean;
  platform: NodeJS.Platform;
  print: (line: string) => void;
  ask: (question: string) => Promise<string>;
  place: AppsPlace;
  nervPorts: () => number[];
  probes: Probes;
}
const USAGE =
  'Usage: apps | apps list | apps add ID | apps add-site ID --name NAME --url https://… [--icon ICON] [--en TEXT --it TEXT] | apps idle ID MINUTES|always | apps remove ID';

export function appsTerminal(home: string): AppsTerminal {
  return {
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    platform: process.platform,
    print: (line) => console.log(line),
    ask: async (question) => {
      const lines = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await lines.question(question);
      } finally {
        lines.close();
      }
    },
    place: appsPlace(home),
    nervPorts: () => {
      const config = readConfig(home);
      return [config.port, config.nativePort ?? 4319, ...(config.panel ? [config.panel.port] : [])];
    },
    probes: macProbes,
  };
}

async function confirmed(io: AppsTerminal, id: string): Promise<boolean> {
  if ((await io.ask(`Type ${id} to register it: `)).trim() === id) return true;
  io.print('Nothing was registered.');
  return false;
}

function describe(
  io: AppsTerminal,
  { app, args, leadsTo, current, variables, agent }: InstalledApp,
  unread: string[],
): void {
  const base = appBase(io.place, app.id);
  const lines = [
    `${app.name} (${app.id}): ${app.what.en}`,
    app.runs === 'always'
      ? 'How long: always on. macOS starts it at every login without asking NERV.'
      : `How long: started from NERV; it stops after ${IDLE_MINUTES} minutes without use.`,
    `Runs: ${args.join(' ')}`,
    ...(leadsTo === args[0] ? [] : [`Its Node path is a link to ${leadsTo}`]),
    `Version: ${app.version} (${app.source.commit.slice(0, 7)}), in ${base}/${current}`,
    `Address: ${app.address}, on this Mac only`,
    `Data: ${app.data === 'own' ? `in ${base}/data` : 'in a folder of its own choice, outside its version folders'}`,
    `launchd file: ${agent}`,
    `Variables: ${variables.join(', ') || 'none'} (values not shown)`,
    app.build
      ? `Update: at your tap, runs ${app.build} and new code from the main branch of ${app.source.checkout}`
      : 'Update: not from NERV; it has no build file.',
    ...unread.map((path) => `Not checked, because NERV cannot read it: ${path}`),
  ];
  for (const line of lines) io.print(line);
}

/**
 * The last update's record, unless the app's data may still be aside: a registration, or a removal, would leave the app
 * without it. Data that is elsewhere is never set aside.
 */
function lastUpdate({ place }: AppsTerminal, id: string): UpdateRecord | undefined {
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

async function add(io: AppsTerminal, id: string): Promise<void> {
  const { place } = io;
  if (io.platform !== 'darwin')
    throw new Error('Apps on this machine need a Mac. A website works here: apps add-site.');
  checkAppId(id);
  const look = async () => {
    const apps = readApps(place.home);
    if (apps.get(id)?.kind === 'site') throw new Error(`${id} is a website: remove it first.`);
    // First: halfway back, an always-on app has no launchd file to look at.
    const last = lastUpdate(io, id);
    const installed = inspectApp(place, id);
    const unread = checkRoom(place, installed, apps, io.nervPorts());
    const loaded = await askLaunchd(io.probes, place.uid, id);
    if (loaded && loaded.path !== installed.agent)
      throw new Error(`launchd has ${id} loaded from another file: ${loaded.path}`);
    return { apps, installed, unread, last };
  };
  const shown = await look();
  describe(io, shown.installed, shown.unread);
  if (!(await confirmed(io, id))) return;
  // The yes is for what was printed: look again, and write only the same thing.
  const { apps, installed, last } = await look();
  await notUpdating(io, id);
  const { app, current, fingerprint } = installed;
  if (
    fingerprint !== shown.installed.fingerprint ||
    current !== shown.installed.current ||
    installed.leadsTo !== shown.installed.leadsTo ||
    app.version !== shown.installed.app.version ||
    app.source.commit !== shown.installed.app.source.commit
  )
    throw new Error(`${id} changed while the question waited. Nothing was registered: run it again.`);
  const before = apps.get(id);
  const kept =
    before?.kind === 'mac'
      ? {
          ...(before.idleMinutes !== undefined ? { idleMinutes: before.idleMinutes } : {}),
          ...(before.previous && before.current === current ? { previous: before.previous } : {}),
        }
      : {};
  save(io, { kind: 'mac', id, app, current, fingerprint, ...kept });
  // The owner registered the app as it is now: there is nothing to put back any more.
  if (last && isOpen(last.phase)) writeRecord(place.home, { ...last, phase: 'done' });
}

/** The update job writes apps.json at its end: nothing else may change the app meanwhile. */
async function notUpdating(io: AppsTerminal, id: string): Promise<void> {
  if ((await lockHolder(io.place.home, id, io.probes)) === 'update')
    throw new Error(`An update of ${id} is running: try again when it is done.`);
}

/** Writes the log line; returns the words to add when it could not. */
const logged = (io: AppsTerminal, id: string, what: string): string =>
  logApp(io.place.home, id, what, io.probes.now()) ? '' : ', but not logged: NERV cannot write its service.log';

function save(io: AppsTerminal, entry: AppEntry): void {
  changeApps(io.place.home, (apps) => apps.set(entry.id, entry));
  const what =
    entry.kind === 'site'
      ? new URL(entry.address).origin // the rest of an address can hold a key
      : `${entry.current}, version ${entry.app.version}, commit ${entry.app.source.commit.slice(0, 7)}`;
  const unlogged = logged(io, entry.id, `registered in a terminal, ${what}`);
  io.print(`${entry.id} is registered${unlogged}. nerv apps shows its state.`);
}

async function addSite(io: AppsTerminal, id: string, rest: string[]): Promise<void> {
  const given = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i]!, rest[i + 1]];
    if (!['--name', '--url', '--icon', '--en', '--it'].includes(flag) || value === undefined || given.has(flag))
      throw new Error(USAGE);
    given.set(flag, value);
  }
  const [name, url, en, it] = ['--name', '--url', '--en', '--it'].map((flag) => given.get(flag));
  if (name === undefined || url === undefined || (en === undefined) !== (it === undefined)) throw new Error(USAGE);
  const site = checkSite(id, name, url, { icon: given.get('--icon'), what: en === undefined ? undefined : { en, it } });
  if (readApps(io.place.home).get(id)?.kind === 'mac') throw new Error(`${id} is an app: remove it first.`);
  io.print(
    `${site.icon ? site.icon + ' ' : ''}${site.name} (${id}): a link to ${site.address}. NERV runs nothing for it.`,
  );
  if (site.what) io.print(`On its card: ${site.what.en} / ${site.what.it}`);
  if (await confirmed(io, id)) save(io, site);
}

/** F-265-T06: how long an on-demand app may stay unused; the card has no control for it. */
async function setIdle(io: AppsTerminal, id: string, time: string): Promise<void> {
  if (time !== 'always' && !(/^[1-9]\d*$/.test(time) && isIdleTime(Number(time))))
    throw new Error('Give the minutes without use, 3 to 1440, or always.');
  await notUpdating(io, id);
  const apps = readApps(io.place.home);
  const entry = apps.get(id);
  if (entry?.kind !== 'mac') throw new Error(`No app ${id} on this Mac: nerv apps lists them.`);
  if (time !== 'always' && entry.app.runs === 'always')
    throw new Error(`${entry.app.name} is always on: macOS starts it at every login, so NERV does not stop it.`);
  const idleMinutes = time === 'always' ? null : Number(time);
  changeApps(io.place.home, (now) => {
    const app = now.get(id);
    if (app?.kind === 'mac') now.set(id, { ...app, idleMinutes });
  });
  const what = time === 'always' ? 'stays on until you stop it' : `stops after ${time} minutes without use`;
  io.print(`${entry.app.name} ${what}${logged(io, id, `${what}, set in a terminal`)}.`);
}

export async function runApps(args: string[], io: AppsTerminal): Promise<void> {
  const [sub = 'list', id, ...rest] = args;
  if (sub === 'list' && !id) {
    const { mac, apps } = await appRows(io.place, io.probes, io.platform, (app) =>
      updateWork(io.place, io.probes, app),
    );
    for (const a of apps)
      io.print(
        [
          `${a.name} (${a.id})`,
          a.state.replace('-', ' '),
          a.address,
          ...(a.version ? [a.version] : []),
          ...(a.usedBy !== undefined ? [`used by ${a.usedBy ?? 'another program'}`] : []),
          ...(a.update ? [`newer version known: ${a.update.newest.slice(0, 7)}`] : []),
          ...(a.why ? [a.why] : []),
        ].join(' · '),
      );
    if (!apps.length) io.print('No apps registered: nerv apps add ID.');
    if (!mac) io.print('Apps on this machine need a Mac.');
  } else if (sub === 'remove' && id && !rest.length) {
    await notUpdating(io, id);
    lastUpdate(io, id);
    changeApps(io.place.home, (apps) => {
      if (!apps.delete(id)) throw new Error(`No app ${id}: nerv apps lists them.`);
    });
    const unlogged = logged(io, id, 'removed in a terminal');
    io.print(
      `${id} is no longer registered${unlogged}. NERV stopped and deleted nothing: the app, its data and its launchd file stay.`,
    );
  } else if (sub === 'idle' && id && rest.length === 1) {
    await setIdle(io, id, rest[0]!);
  } else if (sub === 'update-job' && id && rest.length === 1 && (rest[0] === 'update' || rest[0] === 'back')) {
    // F-265-T07: launchd runs this after the owner's tap; a line typed in a terminal is no tap.
    checkAppId(id);
    if (process.env.XPC_SERVICE_NAME !== jobLabel(id))
      throw new Error('An app is updated from its card on the Apps page.');
    await new UpdateJob(io.place).run(id, rest[0]);
    process.exit(0); // a copy that took too long ends here
  } else if ((sub === 'add' && id && !rest.length) || (sub === 'add-site' && id)) {
    if (!io.interactive) throw new Error('Only you can register an app, in a terminal: nothing can answer for you.');
    await (sub === 'add' ? add(io, id) : addSite(io, id, rest));
  } else throw new Error(USAGE);
}
