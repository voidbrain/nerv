// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { filesOverCeiling, findLongSourceFiles, recordedCeilings } from '../tools/check-source-sizes.mjs';

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe('F-095-T02 source file size warning', () => {
  it('lists files over 600 lines with line and byte counts and skips shorter files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-sizes-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'web', 'src'), { recursive: true });

    writeFileSync(join(dir, 'src', 'short.ts'), 'export const ok = 1;\n'.repeat(100), 'utf8');
    writeFileSync(join(dir, 'web', 'src', 'long.ts'), 'export const big = 1;\n'.repeat(650), 'utf8');

    const found = findLongSourceFiles([join(dir, 'src'), join(dir, 'web', 'src')], {
      maxLines: 600,
      cwd: dir,
    });
    assert.equal(found.length, 1);
    assert.equal(found[0].path, 'web/src/long.ts');
    assert.ok(found[0].lines > 600);
    assert.ok(found[0].bytes > 0);
  });

  it('F-203-T03: fails a file past its recorded ceiling, or past 600 with none, and passes one at it', () => {
    const files = [
      { path: 'src/big.ts', lines: 2000, bytes: 1 },
      { path: 'src/grown.ts', lines: 1001, bytes: 1 },
      { path: 'src/new.ts', lines: 601, bytes: 1 },
      { path: 'src/same.ts', lines: 700, bytes: 1 },
    ];
    const ceilings = { 'src/big.ts': 2500, 'src/grown.ts': 1000, 'src/same.ts': 700 };
    assert.deepEqual(
      filesOverCeiling(files, ceilings).map((f) => [f.path, f.ceiling]),
      [
        ['src/grown.ts', 1000],
        ['src/new.ts', 600],
      ],
    );
  });

  it('F-203-T03: recording only lowers a ceiling', () => {
    const files = [
      { path: 'src/a.ts', lines: 800, bytes: 1 },
      { path: 'src/b.ts', lines: 900, bytes: 1 },
      { path: 'src/c.ts', lines: 650, bytes: 1 },
    ];
    assert.deepEqual(recordedCeilings(files, { 'src/a.ts': 1000, 'src/b.ts': 850 }), {
      'src/a.ts': 800,
      'src/b.ts': 850,
      'src/c.ts': 650,
    });
  });

  it('runs check-source-sizes.mjs within the recorded ceilings (exit 0)', () => {
    const out = execFileSync(process.execPath, ['tools/check-source-sizes.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.match(out, /source file\(s\) over 600 lines|All source files/);
  });
});
