/**
 * F-256-T30: a look from outside NERV. The stall watch runs inside the program, so with NERV down, or that watch stopped,
 * nobody is told. This look is started every hour by a timer of the machine (src/silent-timer.ts). It reads NERV's base,
 * asks NERV whether it answers, and tells the owner on this machine when NERV is silent. It starts, stops and repairs
 * nothing, and writes only its own last run, in a file beside the base, which the roles table shows: so the two watch each
 * other. Plain TypeScript.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PROMOTION_MARKER_FILE } from './coordinator-promote.ts';
import { nervAnswers } from './service.ts';
import { SILENT_MS, SILENT_WHY, silentRun, type SilentRun } from './silence.ts';
import { KEEPERS_SCHEDULE } from './keeper-duties.ts';
import { inItalian } from './notice-italian.ts';
import { setSilentTimer } from './silent-timer.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A base whose last round is older does no rounds (it is not the main base): it is silent when it does not answer. */
const ROUNDS_MS = 7 * DAY;
/** NERV that starts, as after an update, answers within this. */
const STARTS_MS = 2 * MINUTE;
/** A busy machine is slow to answer, which is no silence. */
const ANSWER_MS = 15_000;
/** After a sleep NERV does the round it missed within minutes; one that answers and still did none after this is stuck. */
const DOUBT_MS = 50 * MINUTE;

const fileOf = (home: string) => join(home, 'silent-look.json');

/** The last look kept beside the base; undefined when it never ran or cannot be read. */
export function lastSilentRun(home: string): SilentRun | undefined {
  return existsSync(fileOf(home)) ? silentRun(readFileSync(fileOf(home), 'utf8')) : undefined;
}
/** The same for an open base: none for one in memory. */
export const silentRunOf = (db: DatabaseSync): SilentRun | undefined => {
  const file = db.location();
  return file ? lastSilentRun(dirname(file)) : undefined;
};

interface Rounds {
  /** The newest round of the scheduler or of a keeper; null when there is none, or the base cannot be read. */
  last: string | null;
  /** The hourly round is switched on. */
  hourly: boolean;
}

function readRounds(databaseFile: string, say: (line: string) => void): Rounds {
  const none = { last: null, hourly: false };
  if (!existsSync(databaseFile)) return none;
  try {
    const db = new DatabaseSync(databaseFile, { readOnly: true, timeout: 5000 });
    try {
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
      const newest = (table: string, sql: string) =>
        has.get(table) ? ((db.prepare(sql).get() as { at: string | null }).at ?? null) : null;
      const rounds = [
        newest('schedule_runs', "SELECT max(created) AS at FROM schedule_runs WHERE state <> 'skipped'"),
        newest('keeper_readings', 'SELECT max(at) AS at FROM keeper_readings'),
      ];
      const times = rounds.flatMap((at) => (at && Number.isFinite(Date.parse(at)) ? [Date.parse(at)] : []));
      const on = "SELECT 1 FROM schedules WHERE id = ? AND state = 'on'";
      return {
        last: times.length ? new Date(Math.max(...times)).toISOString() : null,
        hourly: !!has.get('schedules') && !!db.prepare(on).get(KEEPERS_SCHEDULE),
      };
    } finally {
      db.close();
    }
  } catch (e) {
    say(`NERV's base could not be read: ${e instanceof Error ? e.message : String(e)}`);
    return none;
  }
}

export interface LookDeps {
  now: () => Date;
  answers: () => Promise<boolean>;
  wait: (ms: number) => Promise<void>;
  /** Shows the owner a message of the machine. */
  tell: (text: string) => void;
  say: (line: string) => void;
}

/** One look; 1 when NERV is silent, else 0. */
export async function silentLook(home: string, databaseFile: string, d: LookDeps): Promise<0 | 1> {
  // The base is being moved: it may be away for a moment, and only `nerv kaji promote` goes on with it.
  if (existsSync(join(home, PROMOTION_MARKER_FILE))) {
    d.say('The main base is being moved: not looked.');
    return 0;
  }
  const before = lastSilentRun(home);
  const { last, hourly } = readRounds(databaseFile, d.say);
  const at = d.now();
  const since = last === null ? Infinity : at.getTime() - Date.parse(last);
  let silent = false;
  let doubt: string | undefined;
  if (since > SILENT_MS) {
    let answers = await d.answers();
    if (!answers) {
      await d.wait(STARTS_MS);
      answers = await d.answers();
    }
    silent = !answers;
    if (answers && hourly && since <= ROUNDS_MS) {
      doubt = (before?.last === last ? before.doubt : undefined) ?? at.toISOString();
      silent = at.getTime() - Date.parse(doubt) >= DOUBT_MS;
    }
  }
  // The same silence is told once a day.
  const same = before?.silent && before.last === last ? before.told : undefined;
  const tells = silent && !(same && at.getTime() - Date.parse(same) < DAY);
  const told = silent ? (tells ? at.toISOString() : same) : undefined;
  const look: SilentRun = {
    ...{ at: at.toISOString(), silent, last },
    ...(told ? { told } : {}),
    ...(doubt ? { doubt } : {}),
  };
  writeFileSync(`${fileOf(home)}.new`, JSON.stringify(look) + '\n', { mode: 0o600 });
  renameSync(`${fileOf(home)}.new`, fileOf(home));
  d.say(`${look.at} ${silent ? 'NERV is silent' : 'NERV is there'}; its last round: ${last ?? 'not known'}`);
  if (tells) d.tell(silenceText(last));
  return silent ? 1 : 0;
}

/** The message in both languages: the look reads no settings. Times only. */
const silenceText = (last: string | null): string =>
  [SILENT_WHY, inItalian(SILENT_WHY)].map((words) => `${words}${last ? ` (${last.slice(0, 16)}Z)` : ''}.`).join('\n');

/** The program that shows a message of the machine itself; the words go in as data. Null where there is none. */
export function machineMessage(
  platform: string,
  text: string,
): { program: string; args: string[]; env?: Record<string, string> } | null {
  if (platform === 'darwin') {
    const script = 'on run words\ndisplay notification (item 1 of words) with title "NERV"\nend run';
    return { program: '/usr/bin/osascript', args: ['-e', script, text] };
  }
  if (platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
      '$icon = New-Object System.Windows.Forms.NotifyIcon',
      '$icon.Icon = [System.Drawing.SystemIcons]::Warning',
      '$icon.Visible = $true',
      '$icon.ShowBalloonTip(20000, "NERV", $env:NERV_SAYS, "Warning")',
      'Start-Sleep -Seconds 20',
      '$icon.Dispose()',
    ].join('; ');
    return { program: 'powershell', args: ['-NoProfile', '-Command', script], env: { NERV_SAYS: text } };
  }
  return null;
}

function showMessage(text: string): void {
  const m = machineMessage(process.platform, text);
  const shown =
    m && spawnSync(m.program, m.args, { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...m.env } });
  if (shown?.status !== 0) console.error('The message of this machine could not be shown.');
}

/** `nerv silent-look [on | off | test]`: one look, its hourly timer, or the message alone to see that it shows. */
export async function silentLookCommand(args: readonly string[], home: string, databaseFile: string): Promise<number> {
  const [what] = args;
  if (what === 'on' || what === 'off') {
    console.log(setSilentTimer(what === 'on', home));
    return 0;
  }
  if (what === 'test') {
    showMessage(silenceText(null));
    return 0;
  }
  if (what !== undefined) throw new Error('Usage: nerv silent-look [on | off | test]');
  return silentLook(home, databaseFile, {
    now: () => new Date(),
    answers: () => nervAnswers(home, ANSWER_MS),
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    tell: showMessage,
    say: (line) => console.log(line),
  });
}
