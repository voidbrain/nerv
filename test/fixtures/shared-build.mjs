// @ts-check
import { existsSync, statSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

/** The folder's identity, or null when it is missing. @param {string} path */
const identity = (path) => (existsSync(path) ? statSync(path, { bigint: true }).ino : null);

/**
 * B-127: watches the shared browser build (dist/web/browser), which browser tests in the same `node --test` serve. The
 * returned check fails when it was renamed, created or removed since: `t.after(watchSharedBuild())`.
 * @param {string} [root] the checkout
 * @param {(dir: string, report: (event: string, file: string | null) => void) => { close(): void }} [follow]
 */
export function watchSharedBuild(root = resolve('.'), follow = watch) {
  const levels = [
    { dir: root, name: 'dist' },
    { dir: join(root, 'dist'), name: 'web' },
    { dir: join(root, 'dist/web'), name: 'browser' },
  ].map((level) => ({ ...level, path: join(level.dir, level.name), before: identity(join(level.dir, level.name)) }));
  /** @type {Set<string>} */
  const touched = new Set();
  const watchers = levels
    .filter(({ dir }) => existsSync(dir))
    .map(({ dir, name, path }) =>
      follow(dir, (event, file) => {
        // 'rename' is also what a new or a removed folder reports; 'change' is only its date or attributes.
        if (event === 'rename' && file === name) touched.add(path);
      }),
    );
  return async () => {
    // The system reports a change a moment later, and a folder that was moved and put back shows only there.
    await delay(300);
    for (const watcher of watchers) watcher.close();
    for (const { path, before } of levels) if (identity(path) !== before) touched.add(path);
    assert.deepEqual([...touched], [], 'nothing renamed, created or removed the shared build folder');
  };
}
