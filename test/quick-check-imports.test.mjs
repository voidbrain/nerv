// @ts-check
// B-444-T17: the parts of check:fast (check:test-lists, check:gauntlet-ledger) never import the tools that start test
// suites (tools/evaluate.mjs, tools/macos-node-tests.mjs), directly or through another module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const FORBIDDEN = ['tools/evaluate.mjs', 'tools/macos-node-tests.mjs'];
const STATIC_RELATIVE = /^\s*(?:import\s+|(?:import|export)\s+[\w$*,{}\s]+?\s+from\s+)['"](\.[^'"]+)['"]/gm;
const DYNAMIC_RELATIVE = /(?<![.\w$])import\s*\(\s*['"](\.[^'"]+)['"]\s*(?:,|\))/g;
const EXTENSIONS = ['.ts', '.mjs', '.js', '/index.ts', '/index.mjs', '/index.js'];

/**
 * Files a `node` package.json script starts directly.
 * @param {string} script
 * @returns {string[]}
 */
function startedFiles(script) {
  return script
    .split(/\s+/)
    .map((word) => word.replace(/^['"]|['"]$/g, '').replace(/^\.\//, ''))
    .filter((word) => !word.startsWith('-') && /\.[cm]?[jt]s$/.test(word));
}

/**
 * Static and dynamic relative import and re-export specifiers of a module's source.
 * @param {string} source
 * @returns {string[]}
 */
function relativeSpecifiers(source) {
  return [STATIC_RELATIVE, DYNAMIC_RELATIVE].flatMap((re) => [...source.matchAll(re)].map((match) => match[1]));
}

/**
 * Resolves a relative specifier from `fromFile` (repo-relative posix path) using `has`.
 * @param {string} fromFile
 * @param {string} specifier
 * @param {(file: string) => boolean} has
 * @returns {string | null}
 */
function resolveRelative(fromFile, specifier, has) {
  const raw = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = [raw];
  if (/\.js$/.test(raw)) candidates.push(raw.replace(/\.js$/, '.ts'));
  else if (!/\.[cm]?[jt]s$/.test(raw)) candidates.push(...EXTENSIONS.map((ext) => `${raw}${ext}`));
  return candidates.find((candidate) => has(candidate)) ?? null;
}

/**
 * Follows every relative import (static or dynamic) from `entries`, returning all reachable repo-relative posix paths.
 * @param {string[]} entries
 * @param {(file: string) => string} read
 * @param {(file: string) => boolean} has
 * @returns {Set<string>}
 */
function reachableImports(entries, read, has) {
  const seen = new Set(entries.map((entry) => entry.replaceAll('\\', '/')));
  for (const file of seen) {
    for (const specifier of relativeSpecifiers(read(file))) {
      const target = resolveRelative(file, specifier, has);
      if (target) seen.add(target);
    }
  }
  return seen;
}

const diskRead = (/** @type {string} */ file) => readFileSync(resolve(root, file), 'utf8');
const diskHas = (/** @type {string} */ file) => existsSync(resolve(root, file));
const forbiddenReached = (/** @type {Set<string>} */ reached) => FORBIDDEN.filter((file) => reached.has(file));

test('B-444-T17: check:test-lists and check:gauntlet-ledger never import suite-starting tools', () => {
  const scripts = JSON.parse(diskRead('package.json')).scripts;
  /** @type {Record<string, Set<string>>} */
  const byScript = {};
  for (const name of ['check:test-lists', 'check:gauntlet-ledger']) {
    const entries = startedFiles(scripts[name]);
    assert.ok(entries.length > 0, `${name} starts at least one file`);
    const reached = reachableImports(entries, diskRead, diskHas);
    byScript[name] = reached;
    const forbidden = forbiddenReached(reached);
    assert.deepEqual(forbidden, [], `${name} reaches suite-starting tool(s): ${forbidden.join(', ')}`);
  }
  assert.ok(byScript['check:test-lists'].has('tools/macos-node-list.mjs'));
  assert.ok(byScript['check:gauntlet-ledger'].has('tools/gauntlet-packs.mjs'));
});

test('B-444-T17: the import walker catches direct, transitive and dynamic imports of either starting tool', () => {
  /** @type {Record<string, string>} */
  const files = {
    'test/a.test.mjs': "import { x } from '../tools/helper.mjs';\n",
    'tools/helper.mjs': "export { readSuite } from './evaluate.mjs';\n",
    'tools/evaluate.mjs': "import { x } from './helper.mjs';\n",
    'test/b.test.mjs': "import { MACOS_NODE_TESTS } from '../tools/macos-node-tests.mjs';\n",
    'tools/macos-node-tests.mjs': '',
    'tools/dynamic.mjs': "export async function load() { return await import('./evaluate.mjs'); }\n",
  };
  const read = (/** @type {string} */ file) => files[file];
  const has = (/** @type {string} */ file) => Object.hasOwn(files, file);

  const fromA = reachableImports(['test/a.test.mjs'], read, has);
  assert.deepEqual(forbiddenReached(fromA), ['tools/evaluate.mjs']);

  const fromB = reachableImports(['test/b.test.mjs'], read, has);
  assert.deepEqual(forbiddenReached(fromB), ['tools/macos-node-tests.mjs']);

  const fromDynamic = reachableImports(['tools/dynamic.mjs'], read, has);
  assert.deepEqual(forbiddenReached(fromDynamic), ['tools/evaluate.mjs']);
});
