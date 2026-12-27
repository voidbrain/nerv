// B-596: gives a test file's process, and every process it starts, one temporary folder of its own, removed when the
// process exits. A folder a test forgets, or cannot remove because it was cancelled, goes with it: on 2026-12-23 the
// owner's Mac held about 148,000 of them. exit-guard.ts brings it to every `npm test`, browser.mjs and evaluate.mjs to the
// browser tests. A file that is killed still leaves its one folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Set for the processes a test starts: they share its folder.
if (!process.env.NERV_TEST_TEMP) {
  // A short name: a Unix socket's whole path has 104 characters on a Mac.
  const folder = mkdtempSync(join(tmpdir(), 'nt-'));
  Object.assign(process.env, { TMPDIR: folder, TEMP: folder, TMP: folder, NERV_TEST_TEMP: folder });
  process.once('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // Windows keeps a file that is still open.
    }
  });
}
