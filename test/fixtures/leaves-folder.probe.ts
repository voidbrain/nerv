// B-596: a test file that never removes its temporary folder. Not part of the suite; test/temp-folder.test.ts runs it.
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('leaves a folder', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nerv-left-'));
  writeFileSync(join(folder, 'file.txt'), 'invented');
  console.log(`made ${folder}`);
});
