// F-256-T30: a look from outside NERV says when NERV did no round for an hour, only reads NERV's base and starts nothing; its
// own last run is in the roles table, so it and the stall watch watch each other. An invented silent NERV.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it, test } from 'node:test';
import { PROMOTION_MARKER_FILE } from '../src/coordinator-promote.ts';
import { ROLES } from '../src/keeper-duties.ts';
import { inLanguage } from '../src/notice-italian.ts';
import { roleStalls, roleTimesNow } from '../src/role-stalls.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { Schedules } from '../src/schedules.ts';
import type { SilentRun } from '../src/silence.ts';
import { machineMessage, silentLook, type LookDeps } from '../src/silent-look.ts';
import { lastSilentRun } from '../src/silent-run.ts';
import { silentTimer } from '../src/silent-timer.ts';

const NOW = new Date(Date.UTC(2026, 11, 30, 12));
const ago = (minutes: number, from = NOW) => new Date(from.getTime() - minutes * 60_000);
const iso = (minutes: number) => ago(minutes).toISOString();

describe('F-256-T30 the look from outside NERV', () => {
  let home: string;
  let told: string[];
  let asked: number;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'nerv-silent-'));
    told = [];
    asked = 0;
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const file = () => join(home, 'nerv.sqlite');
  const round = (at: string) => {
    const db = new DatabaseSync(file());
    new Schedules(db);
    db.exec(
      `INSERT OR IGNORE INTO schedules VALUES('nerv:project-keepers','k','{}','{}','UTC','on','${at}','x');
       INSERT INTO schedule_runs VALUES('nerv:project-keepers','${at}','done',NULL,0,'${at}');`,
    );
    db.close();
  };
  /** One look; `answers`: what NERV does each time it is asked, the last one again and again. */
  const look = (answers: boolean[], now = NOW, more: Partial<LookDeps> = {}) =>
    silentLook(home, file(), {
      now: () => now,
      answers: async () => answers[Math.min(asked++, answers.length - 1)]!,
      wait: async () => {},
      tell: (text) => void told.push(text),
      say: () => {},
      ...more,
    });

  it('a stopped NERV with no round for an hour is told at once, with its last round', async () => {
    round(iso(130));
    assert.equal(await look([false]), 1);
    assert.equal(told.length, 1);
    assert.match(told[0]!, /NERV did no round/);
    assert.match(told[0]!, /NERV non ha fatto nessun giro/);
    assert.deepEqual(lastSilentRun(home), {
      at: NOW.toISOString(),
      silent: true,
      last: iso(130),
      told: NOW.toISOString(),
    });
  });

  it('a round within the hour is no silence, and NERV is not even asked', async () => {
    round(iso(20));
    assert.equal(await look([false]), 0);
    assert.deepEqual([told.length, asked], [0, 0]);
    assert.equal(lastSilentRun(home)?.silent, false);
  });

  it('one that is starting, as after an update, is asked again before anything is said', async () => {
    round(iso(130));
    assert.equal(await look([false, true]), 0);
    assert.equal(told.length, 0);
  });

  it('one that answers after the machine slept is not silent; one that answers and does no round for two looks is', async () => {
    round(iso(600));
    assert.equal(await look([true], ago(60)), 0, 'it has not had the time to do its round');
    assert.equal(lastSilentRun(home)?.silent, false);
    assert.equal(await look([true]), 1);
    assert.equal(told.length, 1);
    round(iso(-30));
    assert.equal(await look([true], ago(-60)), 0);
  });

  it('a second look right after the first proves nothing more', async () => {
    round(iso(600));
    await look([true], ago(2));
    assert.equal(await look([true]), 0);
  });

  it('the same silence is told once a day, a new one at once', async () => {
    round(iso(130));
    await look([false]);
    await look([false], ago(-60));
    assert.equal(told.length, 1);
    await look([false], ago(-25 * 60));
    assert.equal(told.length, 2);
    round(iso(-26 * 60));
    await look([false], ago(-28 * 60));
    assert.equal(told.length, 3);
  });

  it('a base that does no rounds, as one that is not the main base, is silent only when it does not answer', async () => {
    round(iso(60 * 24 * 30));
    assert.equal(await look([true], ago(60)), 0);
    assert.equal(await look([true]), 0);
    assert.equal(await look([false]), 1);
  });

  it('with the hourly round switched off, one that answers is not silent', async () => {
    round(iso(600));
    const db = new DatabaseSync(file());
    db.exec("UPDATE schedules SET state = 'paused'");
    db.close();
    await look([true], ago(60));
    assert.equal(await look([true]), 0);
  });

  it('only reads the base: it makes none, changes none, and keeps its own run in a file beside it', async () => {
    assert.equal(await look([false]), 1);
    assert.equal(existsSync(file()), false, 'it made no base');
    round(iso(130));
    const before = readFileSync(file());
    await look([false]);
    assert.ok(readFileSync(file()).equals(before));
    assert.deepEqual(readdirSync(home).sort(), ['nerv.sqlite', 'silent-look.json']);
  });

  it('a base that cannot be read is no good sign: NERV is asked', async () => {
    writeFileSync(file(), 'no base at all, but some text that is long enough to be read as one');
    assert.equal(await look([true]), 0);
    assert.equal(await look([false]), 1);
    assert.equal(told.length, 1);
  });

  it('looks at nothing while the base moves to another machine', async () => {
    writeFileSync(join(home, PROMOTION_MARKER_FILE), '{}');
    assert.equal(await look([false]), 0);
    assert.deepEqual([told.length, asked, lastSilentRun(home)], [0, 0, undefined]);
  });

  it('what the message says holds no name, path or address', async () => {
    round(iso(130));
    await look([false]);
    assert.ok(!told[0]!.includes(home));
    assert.match(told[0]!, /^[\w .,:/’()-]+$/m);
  });

  it('NERV reads the last look beside its base, and a file it cannot read is a look that is not known', async () => {
    round(iso(5));
    const db = new DatabaseSync(file());
    const roles = async () => (await roleTimesNow(db, [], {}, undefined, NOW)).roles['silent-look']!;
    assert.equal((await roles()).result, null);
    writeFileSync(join(home, 'silent-look.json'), '{"at": 3}');
    assert.equal((await roles()).result, null);
    await look([true]);
    assert.equal((await roles()).result, 'done');
    db.close();
  });
});

const times = (outside?: SilentRun) =>
  readRoleTimes(new DatabaseSync(':memory:'), {
    now: NOW,
    projects: [],
    commit: () => true,
    ...(outside ? { outside } : {}),
  });

test('F-256-T30: its own last run is in the roles table, and the silence it saw is late, in both languages', () => {
  const role = ROLES.find((r) => r.id === 'silent-look')!;
  assert.deepEqual(role.by, ['code']);
  assert.equal(times().roles['silent-look']!.result, null, 'not run yet: not known');
  const last = times({ at: iso(10), silent: true, last: iso(130) }).roles['silent-look']!;
  assert.deepEqual([last.at, last.result, last.since], [iso(10), 'late', iso(70)]);
  assert.match(inLanguage(last.why!, 'en'), /NERV did no round for an hour/);
  assert.match(inLanguage(last.why!, 'it'), /NERV non ha fatto nessun giro/);
  assert.equal(times({ at: iso(10), silent: false, last: iso(20) }).roles['silent-look']!.result, 'done');
});

test('F-256-T30: when the look itself stops, the stall watch inside NERV tells it', () => {
  const stopped = times({ at: iso(5 * 60), silent: false, last: iso(5 * 60) });
  assert.equal(stopped.roles['silent-look']!.result, 'late');
  assert.ok(roleStalls(stopped).some((s) => s.key === 'role:silent-look'));
});

test('F-256-T30: the message of a Mac and of Windows, whose words are never read as a command', () => {
  const text = 'a "b" \'c\' $(d) ’; e';
  const mac = machineMessage('darwin', text)!;
  assert.equal(mac.program, '/usr/bin/osascript');
  assert.ok(mac.args.at(-1) === text && !mac.args.slice(0, -1).join(' ').includes(text));
  const windows = machineMessage('win32', text)!;
  assert.match(windows.program, /powershell/i);
  assert.ok(!windows.args.join(' ').includes('$(d)'));
  assert.equal(windows.env?.['NERV_SAYS'], text);
  assert.equal(machineMessage('linux', text), null);
});

const place = { home: '/h & co', root: '/r', node: '/n/node', user: 'PC\\someone' };

test('F-256-T30: a timer of the Mac starts the look every hour, apart from the service', () => {
  const t = silentTimer('darwin', { ...place, directory: '/agents', domain: 'gui/1' })!;
  const plist = String(t.files[0]!.body);
  assert.equal(t.files[0]!.path, '/agents/io.nerv.silent-look.plist');
  assert.match(plist, /<key>StartInterval<\/key><integer>3600<\/integer>/);
  assert.match(plist, /<string>\/r\/src\/cli\.ts<\/string><string>silent-look<\/string>/);
  assert.match(plist, /\/h &amp; co/);
  assert.doesNotMatch(plist, /KeepAlive|RunAtLoad/);
  assert.deepEqual(t.load, [['launchctl', 'bootstrap', 'gui/1', '/agents/io.nerv.silent-look.plist']]);
  assert.deepEqual(t.unload, [['launchctl', 'bootout', 'gui/1/io.nerv.silent-look']]);
});

test('F-256-T30: a task of Windows starts the look every hour, with no window', () => {
  const at = {
    home: 'C:\\h',
    root: 'C:\\r',
    node: 'C:\\n\\node.exe',
    user: 'PC\\someone',
    directory: 'C:\\h',
    domain: '',
  };
  const t = silentTimer('win32', at)!;
  const task = t.files.find((f) => f.path.endsWith('.xml'))!;
  const xml = Buffer.from(task.body as Uint8Array).toString('utf16le');
  assert.match(xml, /<TimeTrigger>.*<Interval>PT1H<\/Interval>.*<\/TimeTrigger>/s);
  assert.doesNotMatch(xml, /LogonTrigger|RestartOnFailure|updater/);
  assert.match(String(t.files.find((f) => f.path.endsWith('.vbs'))!.body), /src\\cli\.ts"" silent-look/);
  assert.deepEqual(t.load[0]!.slice(0, 4), ['schtasks', '/Create', '/TN', 'NERV silent look']);
  assert.deepEqual(t.unload, [['schtasks', '/Delete', '/TN', 'NERV silent look', '/F']]);
  assert.equal(silentTimer('linux', at), null);
});

test('F-256-T30: no line of the look or its timer starts, stops or restarts the service', () => {
  for (const name of ['silent-look.ts', 'silent-run.ts', 'silent-timer.ts', 'silence.ts'])
    assert.doesNotMatch(
      readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, ''),
      /kickstart|'restart'|'start'|'stop'|io\.nerv\.agent|WINDOWS_TASK/,
    );
});

test('F-256-T30: the page of the roles takes nothing that only runs on a machine', () => {
  const silence = readFileSync(new URL('../src/silence.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(silence, /from 'node:/);
  const roleTimes = readFileSync(new URL('../src/role-times.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(roleTimes, /^import (?!type).*silent-look/m);
});
