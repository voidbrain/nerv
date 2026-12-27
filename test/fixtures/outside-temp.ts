import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

/** B-493-T10: a new folder of a test, outside the temp folders: an agy job in one of those is refused. Git ignores it. */
export function folderOutsideTemp(name: string): string {
  const parent = join(import.meta.dirname, '..', '..', 'node_modules', '.cache', 'nerv-test');
  mkdirSync(parent, { recursive: true });
  return realpathSync(mkdtempSync(join(parent, `${name}-`)));
}
