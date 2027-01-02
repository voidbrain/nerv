/**
 * F-256-T30: the last look from outside NERV (src/silent-look.ts), in a file beside NERV's base. NERV itself reads it for
 * the roles table, so this takes nothing of the look or of the service.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { silentRun, type SilentRun } from './silence.ts';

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

export function keepSilentRun(home: string, look: SilentRun): void {
  writeFileSync(`${fileOf(home)}.new`, JSON.stringify(look) + '\n', { mode: 0o600 });
  renameSync(`${fileOf(home)}.new`, fileOf(home));
}
