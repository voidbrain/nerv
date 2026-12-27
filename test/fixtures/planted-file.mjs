// @ts-check
// F-174-T67: preloaded into the upload child process to plant a file, link or edit right before the atomic move.
import { renameSync, symlinkSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname } from 'node:path';

const asked = new URL(import.meta.url).searchParams;
const mode = asked.get('mode');
const target = String(asked.get('target'));
const payload = asked.get('payload') ?? 'raced\n';
const linkTo = asked.get('linkTo') ?? '';

if (mode === 'link-file' || mode === 'link-symlink') {
  const { link } = fsp;
  fsp.link = async (existingPath, newPath) => {
    if (String(newPath) === target) {
      if (mode === 'link-symlink') symlinkSync(linkTo, target);
      else writeFileSync(target, payload);
    }
    return link(existingPath, newPath);
  };
} else if (mode === 'rename-change') {
  const { lstat } = fsp;
  let calls = 0;
  const planting = async (/** @type {import('node:fs').PathLike} */ p) => {
    if (String(p) === target && ++calls === 2) writeFileSync(target, payload);
    return lstat(p);
  };
  fsp.lstat = /** @type {any} */ (planting);
} else if (mode === 'swap-before' || mode === 'swap-after' || mode === 'killed') {
  // The folder becomes a link to another one just before or after the temporary file is made; or the process dies then.
  const { open } = fsp;
  const swap = () => {
    renameSync(dirname(target), `${dirname(target)}-moved`);
    symlinkSync(linkTo, dirname(target));
  };
  fsp.open = async (path, flags, access) => {
    const making = String(path).includes('.nerv-upload-');
    if (making && mode === 'swap-before') swap();
    const file = await open(path, flags, access);
    if (making && mode === 'swap-after') swap();
    if (making && mode === 'killed') process.kill(process.pid, 'SIGKILL');
    return file;
  };
}
syncBuiltinESMExports();
