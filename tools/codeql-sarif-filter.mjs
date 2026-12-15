// @ts-check
// B-305 (owner, 2026-12-14: "skip that 'unsanitized' rule"): drop js/bad-code-sanitization results under test/ from
// CodeQL's SARIF before upload. Tests build code strings from JSON.stringify of their own constants for page.evaluate
// or a child process; every such alert was dismissed as "used in tests". The rule stays active in src/, tools/ and
// web/, and every other rule stays active in test/. CodeQL's paths-ignore would drop every rule for test/ and
// query-filters this rule everywhere, so neither fits.
// Usage: node tools/codeql-sarif-filter.mjs <directory of .sarif files>
import { readdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULE = 'js/bad-code-sanitization';
const PREFIX = 'test/';

/** @param {any} result */
function skipped(result) {
  const rule = result.ruleId ?? result.rule?.id;
  const uris = (result.locations ?? []).map(
    (/** @type {any} */ location) => location.physicalLocation?.artifactLocation?.uri,
  );
  return rule === RULE && uris.length > 0 && uris.every((/** @type {unknown} */ uri) => typeof uri === 'string' && uri.startsWith(PREFIX));
}

/**
 * Removes the skipped results from a SARIF log in place.
 * @param {any} sarif
 * @returns {number} how many results it removed
 */
export function filterSarif(sarif) {
  let removed = 0;
  for (const run of sarif.runs ?? []) {
    const results = run.results ?? [];
    run.results = results.filter((/** @type {any} */ result) => !skipped(result));
    removed += results.length - run.results.length;
  }
  return removed;
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const dir = process.argv[2];
  if (!dir) throw new Error('usage: node tools/codeql-sarif-filter.mjs <directory of .sarif files>');
  const files = readdirSync(dir).filter((name) => name.endsWith('.sarif'));
  if (files.length === 0) throw new Error('no .sarif file in ' + dir);
  for (const name of files) {
    const file = join(dir, name);
    const sarif = JSON.parse(readFileSync(file, 'utf8'));
    const removed = filterSarif(sarif);
    writeFileSync(file, JSON.stringify(sarif));
    console.log(name + ': removed ' + removed + ' ' + RULE + ' result(s) under ' + PREFIX);
  }
}
