// @ts-check
// F-174-T13: preloaded into the process that lists a folder. At the very moment a folder is opened to be listed `folder`
// is a link to `to`, and right after it is the folder again. Both come with this file's address.
import { renameSync, rmSync, symlinkSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const asked = new URL(import.meta.url).searchParams;
const folder = String(asked.get('folder'));
const { opendir } = fsp;
fsp.opendir = async (path, options) => {
  renameSync(folder, `${folder}-aside`);
  symlinkSync(String(asked.get('to')), folder);
  try {
    return await opendir(path, options);
  } finally {
    rmSync(folder);
    renameSync(`${folder}-aside`, folder);
  }
};
syncBuiltinESMExports();
