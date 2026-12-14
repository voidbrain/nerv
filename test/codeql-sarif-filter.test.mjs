// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterSarif } from '../tools/codeql-sarif-filter.mjs';

/** @param {string} ruleId @param {...string} uris */
const result = (ruleId, ...uris) => ({
  ruleId,
  locations: uris.map((uri) => ({ physicalLocation: { artifactLocation: { uri } } })),
});

// B-305 (owner, 2026-12-14: "skip that 'unsanitized' rule").
test('the SARIF filter drops only js/bad-code-sanitization results under test/', () => {
  const kept = [
    result('js/bad-code-sanitization', 'src/browser-cdp-driver.ts'),
    result('js/bad-code-sanitization', 'tools/evaluate.mjs'),
    result('js/bad-code-sanitization', 'web/src/main.ts'),
    result('js/bad-code-sanitization', 'test/a.test.ts', 'src/b.ts'),
    result('js/bad-code-sanitization', 'src/test/a.ts'),
    result('js/bad-code-sanitization'),
    result('js/shell-command-injection-from-environment', 'test/a.test.ts'),
    result('js/stack-trace-exposure', 'src/server.ts'),
  ];
  const sarif = {
    runs: [
      {
        results: [
          result('js/bad-code-sanitization', 'test/a.browser.mjs'),
          ...kept,
          { rule: { id: 'js/bad-code-sanitization' }, locations: result('', 'test/fixtures/x.ts').locations },
        ],
      },
    ],
  };
  assert.equal(filterSarif(sarif), 2);
  assert.deepEqual(sarif.runs[0]?.results, kept);
});

test('CodeQL uploads the filtered SARIF, not the analyze step output (B-305)', () => {
  const workflow = readFileSync('.github/workflows/codeql.yml', 'utf8');
  const job = workflow.split(/^ {2}analyze:$/m)[1]?.split(/^ {2}\S/m)[0] ?? '';
  const analyze = job.indexOf('github/codeql-action/analyze@');
  const filter = job.indexOf('run: node tools/codeql-sarif-filter.mjs sarif-results');
  const upload = job.indexOf('github/codeql-action/upload-sarif@');
  assert.ok(analyze > 0 && analyze < filter && filter < upload, 'analyze, then filter, then upload');
  assert.match(job.slice(analyze, filter), /^ {10}upload: failure-only$/m);
  assert.match(job.slice(analyze, filter), /^ {10}output: sarif-results$/m);
  assert.match(job.slice(upload), /^ {10}sarif_file: sarif-results$/m);
  assert.match(job.slice(upload), /^ {10}category: \/language:\$\{\{ matrix\.language \}\}$/m);
});
