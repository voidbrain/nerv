/**
 * F-256-T68: once a day NERV compares a number it shows with its source, read again in another way. A difference is a
 * finding with both values; a source that does not answer is said, never taken as equal. Plain code, no framework.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DateLanguage } from './dates.ts';

type Read = number | null | undefined;

export interface NumberCheck {
  name: Record<DateLanguage, string>;
  /** The number as it is shown. */
  shown: () => Read | Promise<Read>;
  /** The same number read again from its source in another way. */
  source: () => Read | Promise<Read>;
}

type NumberFinding = { name: NumberCheck['name'] } & (
  { kind: 'differs'; shown: number; source: number } | { kind: 'no-source' | 'not-shown'; why: string }
);

const DAY_MS = 24 * 3_600_000;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function answer(read: NumberCheck['source']): Promise<number | { why: string }> {
  try {
    const n = await read();
    return typeof n === 'number' && !Number.isNaN(n) ? n : { why: 'no number' };
  } catch (e) {
    return { why: why(e) };
  }
}

async function compare(c: NumberCheck): Promise<NumberFinding | null> {
  const source = await answer(c.source);
  if (typeof source !== 'number') return { name: c.name, kind: 'no-source', ...source };
  const shown = await answer(c.shown);
  if (typeof shown !== 'number') return { name: c.name, kind: 'not-shown', ...shown };
  return shown === source ? null : { name: c.name, kind: 'differs', shown, source };
}

export async function checkNumbers(checks: readonly NumberCheck[]): Promise<NumberFinding[]> {
  const found: NumberFinding[] = [];
  for (const c of checks) {
    // The two are not read in one moment: a number that changed in between agrees when both are read again.
    const finding = (await compare(c)) && (await compare(c));
    if (finding) found.push(finding);
  }
  return found;
}

export function sayFinding(f: NumberFinding, language: DateLanguage): string {
  const name = f.name[language];
  const it = language === 'it';
  if (f.kind === 'differs')
    return it
      ? `Il numero "${name}" mostra ${f.shown}, la sua fonte dice ${f.source}.`
      : `The number "${name}" shows ${f.shown}, its source says ${f.source}.`;
  if (f.kind === 'no-source')
    return it
      ? `Il numero "${name}" non si è potuto controllare, la sua fonte non risponde: ${f.why}.`
      : `The number "${name}" could not be checked, its source does not answer: ${f.why}.`;
  return it
    ? `Il numero "${name}" non si è potuto controllare, perché non si legge: ${f.why}.`
    : `The number "${name}" could not be checked, because it cannot be read: ${f.why}.`;
}

export interface NumberRound {
  home: string;
  checks: readonly NumberCheck[];
  language: () => DateLanguage;
  say: (line: string) => Promise<void>;
}

/** Compares the numbers when the last round is a day old; its time is kept, so a restart says nothing again. */
export async function numberRound(o: NumberRound, now = new Date()): Promise<void> {
  const file = join(o.home, 'number-check.json');
  let last = NaN;
  try {
    last = Date.parse((JSON.parse(readFileSync(file, 'utf8')) as { at: string }).at);
  } catch {
    /* no round yet */
  }
  if (now.getTime() - last < DAY_MS) return;
  for (const f of await checkNumbers(o.checks)) await o.say(sayFinding(f, o.language()));
  writeFileSync(file, JSON.stringify({ at: now.toISOString() }), { mode: 0o600 });
}

/** Asks for the round at the start and every hour. */
export function startNumberCheck(o: NumberRound): void {
  const run = () => void numberRound(o).catch((e) => console.error(`The numbers could not be checked: ${why(e)}`));
  run();
  setInterval(run, 3_600_000).unref();
}

/** The running jobs that the jobs list counts from its history, against the receipts each job takes before it runs. */
export function runningJobs(path: string, shown: NumberCheck['shown']): NumberCheck {
  return {
    name: { en: 'running jobs', it: 'lavori in corso' },
    shown,
    source: () => {
      const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
      try {
        // Without the table of the receipts this throws, and the source has no answer.
        return db.prepare("SELECT id FROM eva_jobs WHERE state = 'running' AND lock_key LIKE 'coding:%'").all().length;
      } finally {
        db.close();
      }
    },
  };
}
