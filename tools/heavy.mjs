#!/usr/bin/env node
// F-173-T25: the dispatcher of heavy runs on a machine: test suites, builds and browser runs of every project and every
// agent wait in one line, first come first served, and one runs at a time. Copied from the project harness `core/tools/`.
//   node tools/heavy.mjs -- npm run test:tools     waits its turn and runs it behind what the person at the machine does
//   node tools/heavy.mjs --list                    who runs, since when, and who waits (--json for a program)
// A run ends after 30 minutes (HARNESS_HEAVY_MINUTES), with everything it started; when its dispatcher was killed or
// stands still, the next in line ends it. The guard refuses such a command without this tool. In CI, and inside a run
// that has the place, the command runs at once.
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { constants, tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUEUE, startOf } from './shell-words.mjs';

const SCRIPT = /^(?:test|build|e2e|coverage|evals?)(?::|$)|^check:(?:fast|all)$/;
const MANAGER = /^(npm|pnpm|yarn|bun)$/;
// their options that take a value of their own
const VALUED = {
  npm: /^(--prefix|-C|-w|--workspace)$/,
  pnpm: /^(--filter|-F|-C|--dir)$/,
  yarn: /^--cwd$/,
  bun: /^--(cwd|filter)$/,
  node: /^(--import|-r|--require|--loader|--experimental-loader|--test-reporter|--test-reporter-destination|--test-name-pattern|--test-skip-pattern|--env-file|-C|--conditions)$/,
};
const TEST_RUNNER = /^(ng|playwright|vitest|jest)$/;

/** Is this simple command (its words) a heavy run? One test file is not. */
export function isHeavy(w) {
  const at = startOf(w);
  if (w.slice(0, at).some((x) => QUEUE.test(x))) return false; // it waits its turn
  const tool = w[at]?.split('/').pop(),
    rest = w.slice(at + 1).map((x) => x.replace(/^\d*[<>].*$/, ''));
  if (rest.some((x) => /^(--help|-h|--version)$/.test(x))) return false;
  const plain = rest.filter((x, i) => x && !x.startsWith('-') && !VALUED[tool]?.test(rest[i - 1]));
  if (/^(bunx|pnpx)$/.test(tool)) return isHeavy(plain);
  if (MANAGER.test(tool)) {
    if (tool === 'yarn' && plain[0] === 'workspace') plain.splice(0, 2);
    const [verb, script] = plain;
    // what it hands to another program: npm exec vitest, pnpm exec playwright test, yarn vitest
    if (/^(exec|x|dlx)$/.test(verb)) return isHeavy(plain.slice(1));
    if (tool !== 'npm' && TEST_RUNNER.test(verb)) return isHeavy(plain);
    return (
      /^(t|test|tst)$/.test(verb) ||
      SCRIPT.test(/^run(-script)?$/.test(verb) ? (script ?? '') : tool === 'npm' ? '' : (verb ?? ''))
    );
  }
  if (tool === 'ng') return /^(build|test|e2e)$/.test(plain[0]);
  if (TEST_RUNNER.test(tool)) return tool !== 'playwright' || plain[0] === 'test';
  if (tool !== 'node' || !rest.includes('--test')) return false;
  return plain.length !== 1 || /[*{]/.test(plain[0]) || !/\.[cm]?[jt]sx?$/.test(plain[0]);
}

const SKIPS = /^(?:GITHUB_ACTIONS|HARNESS_HEAVY(?:_LOCK)?)=["']?[^"']/;
/** Of the simple commands of a line: the one that sets a variable with which a run does not wait its turn, or undefined. */
export function skipsLine(commands) {
  const waits = (w) => isHeavy(w) || w.slice(0, startOf(w)).some((x) => QUEUE.test(x));
  if (!commands.some(waits)) return undefined;
  const exported = commands.some((w) => w[0] === 'export');
  return commands.find((w) => {
    const at = startOf(w);
    if (/^(export|declare|typeset)$/.test(w[at])) return w.some((x) => SKIPS.test(x));
    // before the command itself, or alone and exported by the next one
    return w.slice(0, at).some((x) => SKIPS.test(x)) && (waits(w) || (at === w.length && exported));
  });
}

// one line for every project and session of this person; the shared folder, since a sandbox changes TMPDIR
const place = () =>
  process.env.HARNESS_HEAVY_LOCK ||
  (process.platform === 'win32' ? join(tmpdir(), 'harness-heavy') : `/tmp/harness-heavy-${userInfo().uid}`);
const read = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
const TURN = 250; // how often a waiter looks
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** Says that this process goes on: a stopped one (SIGSTOP) is alive and says nothing. */
const touch = (path) => {
  try {
    utimesSync(path, new Date(), new Date());
  } catch {
    /* it is gone */
  }
};
/** Looks that count how long a file stays untouched. Looks, not the clock: after a sleep of the machine nobody is late. */
function watcher() {
  const looks = Number(process.env.HARNESS_HEAVY_SILENT_SECONDS || 15) * (1000 / TURN);
  const seen = new Map();
  return (path) => {
    const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    const last = seen.get(path);
    seen.set(path, { at, n: last && last.at === at ? last.n + 1 : 0 });
    return seen.get(path).n >= looks;
  };
}
/** When a process started, or '' when there is none, or the session may not ask. */
const startedAt = (pid) =>
  process.platform === 'win32'
    ? ''
    : (spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
        encoding: 'utf8',
        env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' },
      }).stdout?.trim() ?? '');
/** Does this run still work: it, or what it started (its process group) after it was killed, until its time is over?
 * `silent`: its dispatcher no longer says that it goes on, so nobody else keeps its time. */
const works = (run, silent = false) =>
  (alive(run.pid) && !(silent && run.until && Date.now() >= run.until)) ||
  (!!run.group && process.platform !== 'win32' && Date.now() < run.until && alive(-run.group));
/** Ends what a run over its time left working. A number may belong to somebody else by now, so the start must fit. */
async function end(run) {
  if (process.platform === 'win32' || !run?.group || !alive(-run.group)) return;
  if (!run.started || startedAt(run.group) !== run.started) return;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    try {
      process.kill(-run.group, signal);
    } catch {
      return; // it has ended
    }
    for (let i = 0; i < 20 && alive(-run.group); i++) await wait(100);
  }
}

/** The runs in line, the first come first; a ticket whose session ended is taken away. */
function line(root) {
  const out = [];
  for (const name of readdirSync(join(root, 'line'))
    .filter((f) => /^\d+-\d+\.json$/.test(f))
    .sort()) {
    const path = join(root, 'line', name);
    const ticket = read(path);
    if (ticket ? alive(ticket.pid) : Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 10_000)
      out.push({ name, ...ticket });
    else rmSync(path, { force: true });
  }
  return out;
}
/** Who has the machine now, or null. */
function running(root, silent) {
  const now = join(root, 'now'),
    run = read(join(now, 'run.json'));
  if (run) return works(run, silent) ? run : null;
  // a place without a name was made a moment ago
  const made = statSync(now, { throwIfNoEntry: false })?.mtimeMs;
  return made && Date.now() - made < 10_000 ? { command: 'starting' } : null;
}
/** Takes the machine for the first in line. One at a time decides, and the folder is made at once or not at all, so two
 * never have it. */
async function take(root, run, silent) {
  if (running(root, silent)) return false;
  const now = join(root, 'now'),
    door = join(root, 'door');
  // a door left by a run that was killed in it
  if (Date.now() - (statSync(door, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 30_000)
    rmSync(door, { recursive: true, force: true });
  try {
    mkdirSync(door);
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
  try {
    if (running(root, silent)) return false; // somebody took it since
    await end(read(join(now, 'run.json')));
    rmSync(now, { recursive: true, force: true });
    mkdirSync(now);
    writeFileSync(join(now, 'run.json'), JSON.stringify(run));
    return true;
  } finally {
    rmSync(door, { recursive: true, force: true });
  }
}
function open(root) {
  mkdirSync(join(root, 'line'), { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  if (statSync(root).uid !== userInfo().uid) throw Error(`${root} belongs to somebody else`);
  chmodSync(root, 0o700);
}
const text = (r) => `${r.command} (${r.project ?? '?'}, process ${r.pid ?? '?'}, since ${r.since ?? '?'})`;

function list(root, json) {
  let now = null,
    waiting = [];
  try {
    now = running(root);
    waiting = line(root).filter((r) => r.pid !== now?.pid);
  } catch {
    /* no run was ever started here */
  }
  if (json) return console.log(JSON.stringify({ running: now, waiting }));
  console.log(now ? `Runs: ${text(now)}` : 'No heavy run.');
  for (const [i, r] of waiting.entries()) console.log(`${i + 1}. waits: ${text(r)}`);
}

async function main(argv) {
  const root = place();
  if (argv[0] === '--list') return list(root, argv.includes('--json'));
  const command = argv[0] === '--' ? argv.slice(1) : argv;
  if (!command.length) throw Error('node tools/heavy.mjs -- <command>');
  const minutes = Number(process.env.HARNESS_HEAVY_MINUTES || 30);
  if (!(minutes > 0)) throw Error('HARNESS_HEAVY_MINUTES must be a number of minutes');
  // CI has the machine to itself. CI=1 before a command on a person's machine changes how its tests run, not its turn.
  let free =
    !!process.env.GITHUB_ACTIONS || (process.env.HARNESS_HEAVY && running(root)?.key === process.env.HARNESS_HEAVY);
  const me = {
    pid: process.pid,
    key: `${process.pid}-${Date.now()}`,
    command: command.join(' ').slice(0, 200),
    project: basename(process.cwd()),
    since: new Date().toISOString(),
  };
  const ticket = `${Date.now()}-${process.pid}.json`;
  const leave = () => rmSync(join(root, 'line', ticket), { force: true });
  let mine = false;
  const release = () => {
    if (mine && read(join(root, 'now', 'run.json'))?.key === me.key)
      rmSync(join(root, 'now'), { recursive: true, force: true });
    mine = false;
  };
  if (!free)
    try {
      open(root);
      writeFileSync(join(root, 'line', ticket), JSON.stringify(me));
    } catch (e) {
      free = true;
      console.error(`Not in line, as this session cannot write to ${root} (${e.code ?? e.message}): running at once.`);
    }
  if (!free) {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, () => {
        if (mine) return;
        leave();
        process.exit(128 + constants.signals[signal]);
      });
    const still = watcher();
    for (let said = ''; ; await wait(TURN)) {
      touch(join(root, 'line', ticket));
      // one that stands still is passed; it has its place again when it goes on
      const before = line(root)
        .filter((r) => r.name === ticket || !still(join(root, 'line', r.name)))
        .findIndex((r) => r.name === ticket);
      const silent = still(join(root, 'now', 'run.json'));
      const run = { ...me, since: new Date().toISOString(), until: Date.now() + minutes * 60_000 };
      if (before <= 0 && (await take(root, run, silent))) {
        mine = true;
        break;
      }
      const now = running(root),
        say = `${now?.pid} ${before}`;
      if (say !== said)
        console.error(`Waiting, ${before} before this one. Running: ${now ? text(now) : 'the next one starts'}.`);
      said = say;
    }
    leave();
  }
  // behind what the person does: the lowest place in the queue for the processor, and on a Mac also for the disk
  const low =
    free || process.platform === 'win32'
      ? []
      : [...(process.platform === 'darwin' ? ['/usr/sbin/taskpolicy', '-c', 'utility'] : []), 'nice', '-n', '15'];
  const [program, ...args] = [...low, ...command];
  const child = spawn(program, args, {
    stdio: 'inherit',
    env: { ...process.env, ...(mine ? { HARNESS_HEAVY: me.key } : {}) },
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  });
  const now = join(root, 'now', 'run.json');
  if (mine && child.pid)
    writeFileSync(now, JSON.stringify({ ...read(now), group: child.pid, started: startedAt(child.pid) }));
  if (mine) setInterval(() => read(now)?.key === me.key && touch(now), 1000).unref();
  const stop = (signal) => {
    if (!child.pid) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    else
      try {
        process.kill(-child.pid, signal);
      } catch {
        /* it has ended */
      }
  };
  /** What the command left running in the background would work on beside the next run. */
  const clear = async () => {
    if (process.platform === 'win32' || !child.pid || !alive(-child.pid)) return;
    stop('SIGTERM');
    for (let i = 0; i < 20 && alive(-child.pid); i++) await wait(100);
    if (alive(-child.pid)) stop('SIGKILL');
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal));
  let late = false;
  const limit = mine
    ? setTimeout(() => {
        late = true;
        console.error(
          `Stopped after ${minutes} minutes: others wait for this machine. Run a part of it, or leave the whole to CI.`,
        );
        void clear();
      }, minutes * 60_000)
    : undefined;
  child.on('error', (e) => {
    clearTimeout(limit);
    release();
    console.error(e.message);
    process.exit(127);
  });
  child.on('exit', async (code, signal) => {
    clearTimeout(limit);
    if (mine) await clear();
    release();
    process.exit(late ? 124 : (code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
