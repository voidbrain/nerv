// B-516-T16: src/github-limit.ts is in a circle of imports, so which of its modules loads first is up to the caller. Each
// of them is loaded first here, in a process of its own: a value read before its module has set it throws at once.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';

const src = join(import.meta.dirname, '..', 'src');
const imports = new Map(
  readdirSync(src)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => [
      f,
      [...readFileSync(join(src, f), 'utf8').matchAll(/^(?:import|export) (?!type )[^;]*?'\.\/([^']+)';/gms)].map(
        (m) => m[1]!,
      ),
    ]),
);
const reached = (start: string): Set<string> => {
  const seen = new Set([start]);
  for (const f of seen) for (const next of imports.get(f) ?? []) seen.add(next);
  return seen;
};

it('every module in the circle of github-limit.ts can be the first to load', () => {
  const circle = [...reached('github-limit.ts')].filter((f) => reached(f).has('github-limit.ts'));
  assert.ok(circle.includes('github-limit.ts'));
  for (const f of circle) {
    const load = `await import(${JSON.stringify(pathToFileURL(join(src, f)).href)})`;
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ['--input-type=module', '-e', load], { encoding: 'utf8', stdio: 'pipe' }),
      f,
    );
  }
});
