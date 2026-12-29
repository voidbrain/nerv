// @ts-check
// src/ is plain TypeScript: check:conventions refuses an Angular import there (.harness.json conventions.pureDirs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';

it('an Angular import in src/ is refused, and one in web/src/ is not', (t) => {
  const stamp = JSON.parse(readFileSync('.harness.json', 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'nerv-pure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of ['src', 'web/src']) mkdirSync(join(dir, f), { recursive: true });
  // the whole folder: a template update may give the check a new helper
  cpSync('tools', join(dir, 'tools'), { recursive: true });
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'junction');
  const { pureDirs, sourceDirs } = stamp.conventions;
  writeFileSync(join(dir, '.harness.json'), JSON.stringify({ conventions: { pureDirs, sourceDirs } }));
  writeFileSync(join(dir, 'package.json'), '{}');
  const code = "import { signal } from '@angular/core';\nconsole.log(signal(1)());\n";
  const run = () => {
    const r = spawnSync(process.execPath, ['tools/check-conventions.mjs'], { cwd: dir, encoding: 'utf8' });
    return `${r.stdout}${r.stderr}`;
  };
  writeFileSync(join(dir, 'web/src/page.ts'), code);
  writeFileSync(join(dir, 'src/plain.ts'), 'console.log(1);\n');
  assert.doesNotMatch(run(), /stays plain TypeScript/);
  writeFileSync(join(dir, 'src/plain.ts'), code);
  // the check names the file as the system writes it: src\plain.ts on Windows
  assert.match(run(), /src[\\/]plain\.ts:1: src\/ stays plain TypeScript/);
});
