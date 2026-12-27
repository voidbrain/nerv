import { realpath } from 'node:fs/promises';
import { sep } from 'node:path';
import type { DatabaseRoots } from './database.ts';

/** Whether the innermost project around a real path is a main checkout, by whatever place it was reached. */
export async function inPrimary(roots: DatabaseRoots, at: string): Promise<boolean> {
  let inner: { path: string; readOnly: boolean } | undefined;
  const installs = (roots.installs ?? []).map((path) => ({ path, readOnly: true }));
  for (const { path, readOnly } of [...roots.projects, ...installs]) {
    const real = await realpath(path).catch(() => path);
    if (at.startsWith(real + sep) && real.length >= (inner?.path.length ?? 0))
      inner = { path: real, readOnly: !!readOnly };
  }
  return inner?.readOnly === true;
}
