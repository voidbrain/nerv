/**
 * F-256-T18: the nights an update of NERV gave up, counted in the data folder: the schedule in the service and the
 * updater outside it both write here. On the third night in a row the owner hears it once; an update that works ends
 * the count, and so does a night on which none gave up. Plain TypeScript.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inLanguage } from './notice-italian.ts';
import { localParts } from './update-scheduler.ts';

const FILE = 'update-nights.json';
const NIGHTS = 3;

interface Nights {
  days: string[];
  told: boolean;
}

/** Counts this result, and returns what to tell the owner now, or null. A file that cannot be read starts again. */
export function nightsWithout(
  home: string,
  night: { outcome: string; reasons: readonly string[]; now: Date; timeZone: string; language: 'en' | 'it' },
): string | null {
  const path = join(home, FILE);
  if (night.outcome === 'completed') rmSync(path, { force: true });
  if (night.outcome !== 'refused') return null;
  let kept: Nights = { days: [], told: false };
  try {
    if (existsSync(path)) {
      const read = JSON.parse(readFileSync(path, 'utf8')) as Partial<Nights>;
      if (Array.isArray(read.days)) kept = { days: read.days.map(String), told: read.told === true };
    }
  } catch {
    /* counted from now */
  }
  const { day } = localParts(night.now, night.timeZone);
  const before = new Date(Date.parse(day) - 24 * 60 * 60_000).toISOString().slice(0, 10);
  if (kept.days.length && !kept.days.includes(day) && kept.days.at(-1) !== before) kept = { days: [], told: false };
  const days = [...new Set([...kept.days, day])].slice(-60);
  const tell = days.length >= NIGHTS && !kept.told;
  writeFileSync(`${path}.tmp`, JSON.stringify({ days, told: kept.told || tell }) + '\n', { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  if (!tell) return null;
  const why = inLanguage(night.reasons.join(' '), night.language);
  return night.language === 'it'
    ? `NERV non si aggiorna da ${days.length} notti: ${why} Se vuoi, aggiornalo tu con: nerv update.`
    : `NERV has not been updated for ${days.length} nights: ${why} You can update it yourself with: nerv update.`;
}
