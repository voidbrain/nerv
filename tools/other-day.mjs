#!/usr/bin/env node
// Runs the unit tests of a project with another date, hour, time zone and home folder, so that a test that depends on
// the clock or the machine fails here and is found, not on the day it breaks a merge. CI runs it once a week
// (.github/workflows/other-day.yml); what fails is a finding, never a merge gate.
//
//   node tools/other-day.mjs [--days=N] [--hours=N] [--tz=Zone] [-- command…]
//
// The command is `otherDay.command` in .harness.json, or `npm test`. `otherDay.setup` runs first, on the ordinary
// clock and in the real home folder (the install of packages the tests need beyond Node's); when it fails the output
// says "Setup failed". The plan of the week is the default.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ZONES = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'Australia/Lord_Howe', 'America/St_Johns'];
const WEEK_MS = 7 * 86_400_000;

/** The plan of the week of `now`: the same all week, another next week. */
export function plan(now = new Date()) {
  const week = Math.floor(now.getTime() / WEEK_MS);
  const pick = (salt, n) => (Math.imul(week + salt, 2654435761) >>> 0) % n;
  return { days: 1 + pick(1, 180), hours: pick(2, 24), tz: ZONES[pick(3, ZONES.length)] };
}

// Loaded before the tests: the clock of the process runs `days` and `hours` ahead, and all else of Date stays as it is.
const SHIFT = (ms) => `const real = Date;
const now = () => real.now() + ${ms};
function Shifted(...a) {
  if (!new.target) return new Shifted().toString();
  return Reflect.construct(real, a.length ? a : [now()], new.target);
}
Object.defineProperties(Shifted, { ...Object.getOwnPropertyDescriptors(real), name: { value: 'Date' } });
Shifted.now = now;
real.prototype.constructor = Shifted;
globalThis.Date = Shifted;
`;

const tailOf = (done) =>
  `${done.stdout ?? ''}${done.stderr ?? ''}${done.error ?? ''}`.split('\n').slice(-60).join('\n');

/**
 * Runs `setup` (when there is one) on the ordinary clock, then `command` in `cwd` under `plan`; the output holds the
 * finding, or the failed setup.
 */
export function otherDay({ cwd, command, setup, plan: p }) {
  if (setup?.length) {
    const first = spawnSync(setup[0], setup.slice(1), { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (first.error || first.status !== 0) {
      return {
        ok: false,
        output: `Setup failed: \`${setup.join(' ')}\` is no finding of the tests, they did not run.\n${tailOf(first)}`,
      };
    }
  }
  const work = mkdtempSync(join(tmpdir(), 'other-day-'));
  const preload = join(work, 'shift.mjs');
  writeFileSync(preload, SHIFT(p.days * 86_400_000 + p.hours * 3_600_000));
  const home = p.home ?? mkdtempSync(join(work, 'home-'));
  const env = {
    ...process.env,
    CI: process.env.CI ?? 'true', // a runner that watches in a terminal ends here
    TZ: p.tz,
    HOME: home,
    USERPROFILE: home,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim(),
  };
  delete env.NODE_TEST_CONTEXT; // a test run inside a test run reports to the outer one, not by its exit code
  const done = spawnSync(command[0], command.slice(1), { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (!done.error && done.status === 0) return { ok: true, output: '' };
  const tail = tailOf(done);
  const how = `${p.days} days and ${p.hours} hours ahead, time zone ${p.tz}, home folder ${home}`;
  return { ok: false, output: `Finding: \`${command.join(' ')}\` fails ${how}.\n${tail}` };
}

function main(argv) {
  const cut = argv.indexOf('--');
  const options = cut < 0 ? argv : argv.slice(0, cut);
  const get = (name) => options.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const week = plan();
  let command = cut < 0 ? [] : argv.slice(cut + 1);
  const settings = existsSync('.harness.json')
    ? (JSON.parse(readFileSync('.harness.json', 'utf8')).otherDay ?? {})
    : {};
  if (!command.length && settings.command) command = settings.command.split(' ');
  if (!command.length) command = ['npm', 'test'];
  const { setup } = settings;
  if (setup !== undefined && (typeof setup !== 'string' || !setup.trim())) {
    console.log(`Setup failed: "otherDay.setup" in .harness.json is one command, not ${JSON.stringify(setup)}.`);
    return 1;
  }
  const result = otherDay({
    cwd: process.cwd(),
    command,
    setup: setup?.trim().split(/\s+/),
    plan: {
      days: Number(get('days') ?? week.days),
      hours: Number(get('hours') ?? week.hours),
      tz: get('tz') ?? week.tz,
    },
  });
  if (!result.ok) console.log(result.output);
  else console.log('other-day: the tests pass on another day.');
  return result.ok ? 0 : 1;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false; // loaded without a program of its own
  }
};
if (isMain()) process.exit(main(process.argv.slice(2)));
