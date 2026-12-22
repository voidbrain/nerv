import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  IDLE_MINUTES,
  appBase,
  appsPlace,
  checkAppId,
  checkRoom,
  checkSite,
  inspectApp,
  readApps,
  writeApps,
  type AppEntry,
  type AppsPlace,
  type InstalledApp,
} from './apps.ts';
import { appRows, askLaunchd, macProbes, type Probes } from './apps-state.ts';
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
const USAGE = 'Usage: apps | apps list | apps add ID | apps add-site ID --name NAME --url https://… | apps remove ID';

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
      return [config.port, config.nativePort ?? 4319];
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

async function add(io: AppsTerminal, id: string): Promise<void> {
  const { place } = io;
  if (io.platform !== 'darwin')
    throw new Error('Apps on this machine need a Mac. A website works here: apps add-site.');
  checkAppId(id);
  const look = async () => {
    const apps = readApps(place.home);
    if (apps.get(id)?.kind === 'site') throw new Error(`${id} is a website: remove it first.`);
    const installed = inspectApp(place, id);
    const unread = checkRoom(place, installed, apps, io.nervPorts());
    const loaded = await askLaunchd(io.probes, place.uid, id);
    if (loaded && loaded.path !== installed.agent)
      throw new Error(`launchd has ${id} loaded from another file: ${loaded.path}`);
    return { apps, installed, unread };
  };
  const shown = await look();
  describe(io, shown.installed, shown.unread);
  if (!(await confirmed(io, id))) return;
  // The yes is for what was printed: look again, and write only the same thing.
  const { apps, installed } = await look();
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
  save(io, apps, { kind: 'mac', id, app, current, fingerprint, ...kept });
}

/** One line in the service's own log (docs/decisions/app-contract.md, "What is written down"). Returns the words to add when it cannot be written. */
function writeLog(io: AppsTerminal, id: string, what: string): string {
  const line = `apps: ${id} ${what}, ${new Date(io.probes.now()).toISOString()}\n`;
  try {
    appendFileSync(join(io.place.home, 'service.log'), line, { mode: 0o600 });
    return '';
  } catch {
    return ', but not logged: NERV cannot write its service.log';
  }
}

function save(io: AppsTerminal, apps: Map<string, AppEntry>, entry: AppEntry): void {
  writeApps(io.place.home, apps.set(entry.id, entry));
  const what =
    entry.kind === 'site'
      ? new URL(entry.address).origin // the rest of an address can hold a key
      : `${entry.current}, version ${entry.app.version}, commit ${entry.app.source.commit.slice(0, 7)}`;
  const unlogged = writeLog(io, entry.id, `registered in a terminal, ${what}`);
  io.print(`${entry.id} is registered${unlogged}. nerv apps shows its state.`);
}

async function addSite(io: AppsTerminal, id: string, rest: string[]): Promise<void> {
  const [nameFlag, name, urlFlag, url] = rest;
  if (rest.length !== 4 || nameFlag !== '--name' || urlFlag !== '--url') throw new Error(USAGE);
  const site = checkSite(id, name!, url!);
  if (readApps(io.place.home).get(id)?.kind === 'mac') throw new Error(`${id} is an app: remove it first.`);
  io.print(`${site.name} (${id}): a link to ${site.address}. NERV runs nothing for it.`);
  if (await confirmed(io, id)) save(io, readApps(io.place.home), site);
}

export async function runApps(args: string[], io: AppsTerminal): Promise<void> {
  const [sub = 'list', id, ...rest] = args;
  if (sub === 'list' && !id) {
    const { mac, apps } = await appRows(io.place, io.probes, io.platform);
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
    const apps = readApps(io.place.home);
    if (!apps.delete(id)) throw new Error(`No app ${id}: nerv apps lists them.`);
    writeApps(io.place.home, apps);
    const unlogged = writeLog(io, id, 'removed in a terminal');
    io.print(
      `${id} is no longer registered${unlogged}. NERV stopped and deleted nothing: the app, its data and its launchd file stay.`,
    );
  } else if ((sub === 'add' && id && !rest.length) || (sub === 'add-site' && id)) {
    if (!io.interactive) throw new Error('Only you can register an app, in a terminal: nothing can answer for you.');
    await (sub === 'add' ? add(io, id) : addSite(io, id, rest));
  } else throw new Error(USAGE);
}
