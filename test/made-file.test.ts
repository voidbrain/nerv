// F-174-T67: a file made in another folder than the one asked for is taken back, and only that file.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { removeMade } from '../src/made-file.ts';

test(
  'the file that was made goes, and another one in its place stays',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-made-file-'));
    try {
      const path = join(dir, 'new');
      const first = await open(path, 'wx');
      await removeMade(first, path);
      await removeMade(first, path); // it is gone already
      await first.close();
      assert.deepEqual(readdirSync(dir), []);
      const second = await open(path, 'wx');
      renameSync(path, join(dir, 'moved'));
      writeFileSync(path, 'another');
      await removeMade(second, path);
      await second.close();
      assert.equal(readFileSync(path, 'utf8'), 'another');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
