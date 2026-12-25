// F-265-T04/T06: a Mac with the stand-in app registered. launchd is a fake that keeps what was loaded, and the clock
// moves only when NERV waits or a test says so; nothing here talks to the real launchd.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRunner } from '../../src/apps-launchd.ts';
import { inspectApp, writeApps, type AppsPlace } from '../../src/apps.ts';
import type { Probes } from '../../src/apps-state.ts';
import { parseAgentFile } from '../../src/apps-plist.ts';
import { installStandIn } from './stand-in-app/install.ts';

export const posix = { skip: process.platform === 'win32' ? 'POSIX file owners and modes' : false };
export const PID = 777;
export const BORN = 'Tue Dec 22 10:00:00 2026';

export interface Mac {
  place: AppsPlace;
  agent: string;
  probes: Probes;
  runner: AppRunner;
  /** launchctl calls that change something, in order. */
  changes: string[][];
  loaded: { path: string; pid?: number; args?: string[] } | null;
  /** The checkout's newest commit, as git says it. */
  newest?: string;
  /** Told each start of the app, with the file it runs. */
  onRun?: (program: string) => void;
  /** The version whose start gives no answer. */
  broken?: string;
  /** launchd's jobs of an update, by label; `bootstrap` of one is told here. */
  onJob?: (label: string, file: string) => void;
  /** What a bootstrap does. */
  onStart: 'runs' | 'crashes' | 'silent' | 'refused';
  /** Seconds a bootout takes; Infinity: it never ends. */
  stopTakes: number;
  busy: boolean;
  /** What its health says. */
  lastUse: string;
  pass: (minutes: number) => void;
  /** Its health does not answer. */
  mute: boolean;
  stranger: boolean;
  /** Start times by process number, as ps tells them. */
  processes: Map<number, string>;
  seconds: () => number;
  log: () => string[];
}
const argsOf = (agent: string) => parseAgentFile(readFileSync(agent, 'utf8')).ProgramArguments as string[];
/** A Mac with the stand-in registered; its clock moves only when NERV waits. */
export function mac(
  t: TestContext,
  runs: 'on-demand' | 'always' = 'on-demand',
  port = 4390,
  more: Record<string, unknown> = {},
): Mac {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-apps-start-')));
  chmodSync(userHome, 0o755);
  t.after(() => rmSync(userHome, { recursive: true, force: true }));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  const place: AppsPlace = { userHome, home, installs: [], uid: process.getuid?.() ?? 0, launchdFolders: [] };
  const agent = installStandIn(userHome, { runs, app: { address: `http://127.0.0.1:${port}`, ...more } });
  const { app, current, fingerprint } = inspectApp(place, 'standin');
  writeApps(home, new Map([['standin', { kind: 'mac', id: 'standin', app, current, fingerprint }]]));
  let clock = Date.parse('2026-12-22T15:00:00Z');
  const began = clock;
  let gone = Infinity;
  const m = {
    place,
    agent,
    changes: [],
    loaded: null,
    onStart: 'runs',
    stopTakes: 1,
    busy: false,
    lastUse: '2026-12-22T14:59:00Z',
    pass: (minutes: number) => {
      clock += minutes * 60_000;
    },
    mute: false,
    stranger: false,
    processes: new Map([[process.pid, BORN]]),
    seconds: () => (clock - began) / 1000,
    log: () =>
      existsSync(join(home, 'service.log')) ? readFileSync(join(home, 'service.log'), 'utf8').trim().split('\n') : [],
  } as unknown as Mac;
  const listens = () =>
    m.loaded?.pid !== undefined && m.onStart === 'runs' && !(m.broken && m.loaded.args?.[1]?.includes(m.broken));
  m.probes = {
    now: () => clock,
    connects: async () => listens() || m.stranger,
    health: async () =>
      m.mute ? null : { app: 'standin', version: '1.2.0', lastUse: m.lastUse, busy: m.busy },
    run: async (program, args, env) => {
      if (clock >= gone) {
        m.loaded = null;
        gone = Infinity;
      }
      if (program === '/bin/ps') {
        assert.equal(env?.TZ, 'UTC', 'ps prints local time: a journey must not change what it says');
        const born = m.processes.get(Number(args.at(-1)));
        return { status: born ? 0 : 1, out: born ? `${born}\n` : '' };
      }
      if (program === '/usr/bin/git') {
        if (!m.newest) return { status: 128, out: '' };
        if (args.includes('rev-parse')) return { status: 0, out: `${m.newest}\n` };
        // The installed commit is behind the newest one, unless it is that one.
        return { status: 0, out: args.includes('log') ? 'refs/remotes/origin/main@{1798031100}\n' : '' };
      }
      if (program === '/usr/sbin/lsof')
        return {
          status: 0,
          out:
            (listens() ? `p${PID}\ncnode\nf9\nn127.0.0.1:${port}\n` : '') +
            (m.stranger ? `p5\ncpython\nf9\nn127.0.0.1:${port}\n` : ''),
        };
      assert.equal(program, '/bin/launchctl');
      const [verb, target, file] = args;
      const label = `gui/${place.uid}/com.voidbrain.standin`;
      if (target?.includes('/io.nerv.app-update.')) return { status: 113, out: '' };
      if (verb === 'bootstrap' && file?.includes('app-updates')) {
        m.onJob?.(target!, file);
        return { status: 0, out: '' };
      }
      if (verb === 'print') {
        assert.equal(target, label);
        if (!m.loaded) return { status: 113, out: '' };
        const argv = (m.loaded.args ?? argsOf(m.loaded.path)).map((a) => `\t\t${a}\n`).join('');
        const pid = m.loaded.pid ? `\tpid = ${m.loaded.pid}\n` : '';
        return { status: 0, out: `x = {\n\tpath = ${m.loaded.path}\n\targuments = {\n${argv}\t}\n${pid}}\n` };
      }
      m.changes.push(args);
      if (verb === 'bootstrap') {
        assert.deepEqual([target, file, args.length], [`gui/${place.uid}`, agent, 3]);
        if (m.onStart === 'refused') return { status: 5, out: '' };
        const argv = argsOf(agent);
        m.loaded = { path: agent, args: argv, ...(m.onStart === 'crashes' ? {} : { pid: PID }) };
        m.onRun?.(argv[1]!);
      } else {
        assert.deepEqual([verb, target, args.length], ['bootout', label, 2]);
        gone = clock + m.stopTakes * 1000;
      }
      return { status: 0, out: '' };
    },
  };
  m.runner = new AppRunner(place, m.probes, async (ms) => {
    clock += ms;
    await new Promise((done) => setImmediate(done));
  });
  return m;
}
