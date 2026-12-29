/**
 * F-174-T39: no file of the page imports itself through others. In such a circle a component can be undefined when the
 * one that shows it is made, and it then draws nothing and says no error: the Git window's History stayed empty.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const IMPORT = /^import (?!type )(?:([^;]*?) from )?'(\.[^']+)';/gms;
/** `{ type A, type B }`: nothing is loaded for it. */
const onlyTypes = (names: string | undefined) =>
  !!names?.startsWith('{') &&
  names
    .slice(1, -1)
    .split(',')
    .map((name) => name.trim())
    .every((name) => !name || name.startsWith('type '));

/** The first circle through `from`, as the files on the way. */
function circle(from: string, imports: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const ways = [[from]];
  const seen = new Set<string>();
  for (const way of ways)
    for (const next of imports.get(way.at(-1)!) ?? []) {
      if (next === from) return [...way, next];
      if (!seen.has(next)) ways.push([...way, next]);
      seen.add(next);
    }
  return undefined;
}

test('no file of the page imports itself through others', () => {
  const files = readdirSync('web/src', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join('web/src', f));
  const imports = new Map(
    files.map((file) => [
      file,
      [...readFileSync(file, 'utf8').matchAll(IMPORT)]
        .filter(([, names]) => !onlyTypes(names))
        .map(([, , path]) => join(dirname(file), path!)),
    ]),
  );
  assert.ok([...imports.values()].flat().length > files.length, 'the imports are read');
  assert.deepEqual(
    files.flatMap((f) => circle(f, imports)?.join(' > ') ?? []),
    [],
  );
});
