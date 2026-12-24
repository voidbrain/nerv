// @ts-check
// F-174-T04: preloaded into the drop search's own process. A folder with "<folder>.no-path" beside it never answers for
// its real path, one with "<folder>.no-list" never lists. The mark is a pipe nobody writes to, so opening it holds a
// thread as a dead disk does.
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const { opendir, realpath, open } = fsp;
const never = async (/** @type {string} */ mark) => {
  await open(mark, 'r');
  await new Promise(() => {});
};
fsp.realpath = /** @type {typeof realpath} */ (
  async (/** @type {string} */ path) => {
    if (existsSync(`${path}.no-path`)) await never(`${path}.no-path`);
    return realpath(path);
  }
);
// A folder may be opened first and listed through that.
fsp.open = async (path, ...how) => {
  if (existsSync(`${path}.no-list`)) await never(`${path}.no-list`);
  return open(path, ...how);
};
fsp.opendir = async (path, options) => {
  if (existsSync(`${path}.no-list`)) await never(`${path}.no-list`);
  return opendir(path, options);
};
syncBuiltinESMExports();
