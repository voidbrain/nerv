/** F-174-T67: takes back a file that an open has made in another folder than the one asked for. Plain TypeScript. */
import { lstat, unlink, type FileHandle } from 'node:fs/promises';

/** Removes the open file at `real`, its path as the system gives it, and nothing that stands there in its place. */
export async function removeMade(file: FileHandle, real: string): Promise<void> {
  try {
    const [made, there] = [await file.stat({ bigint: true }), await lstat(real, { bigint: true })];
    if (made.dev === there.dev && made.ino === there.ino) await unlink(real);
  } catch {
    // It is gone already, or cannot be removed: the open stays refused.
  }
}
