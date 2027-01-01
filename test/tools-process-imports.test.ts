// B-660: the tools process runs in EVA-03, which may read src/ and node_modules/ and nothing else of the checkout. A file
// it loads that imports from another folder, such as tools/, keeps it from starting. The start itself is tested on a
// Mac only, after a merge (test/eva-runner.test.ts); this holds on every machine, before it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

/** The files loaded at the start by an import or an export of a value; a type is gone by then. */
const LOADS = /^(?:import|export)\s(?!type\s)[^;]*?\sfrom\s+'(\.[^']+)'|^import\s+'(\.[^']+)'/gm;

test('B-660: whatever the tools process loads of NERV is in src/', () => {
  const src = resolve('src');
  const from = new Map<string, string | null>([[resolve(src, 'tools-process.ts'), null]]);
  for (const file of from.keys()) {
    const path: string[] = [];
    for (let f: string | null | undefined = file; f; f = from.get(f)) path.unshift(relative(resolve('.'), f));
    assert.ok(file.startsWith(src + sep), path.join(' -> '));
    for (const m of readFileSync(file, 'utf8').matchAll(LOADS)) {
      const next = resolve(dirname(file), (m[1] ?? m[2])!);
      if (!from.has(next)) from.set(next, file);
    }
  }
  assert.ok(from.size > 20, `only ${from.size} files were followed`);
});
