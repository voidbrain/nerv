// @ts-check
// F-216-T04: the service worker fetches the code editor's files only when a page asks for one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editorOnUse } from '../tools/lazy-editor.mjs';

const file = (/** @type {string[]} */ ...inputs) => ({ inputs: Object.fromEntries(inputs.map((i) => [i, {}])) });
const stats = {
  outputs: {
    'main.js': file('web/src/main.ts', 'node_modules/@angular/core/core.mjs'),
    'chunk-a.js': file('node_modules/monaco-editor/esm/a.js'),
    'chunk-b.js': file('node_modules/monaco-editor/esm/b.js', 'node_modules/@voidbrain/bricks/code-view.mjs'),
    'chunk-c.js': file('node_modules/monaco-editor/esm/c.js', 'web/src/job-changes.ts'),
    'chunk-d.js': file('node_modules/@voidbrain/bricks/components.mjs'),
    'chunk-e.js': file(),
    'monaco-editor.css': file('angular:styles/global:monaco-editor', 'node_modules/monaco-editor/min/editor.main.css'),
  },
};

test('the worker fetches them on use and everything else as before', () => {
  const shell = {
    name: 'shell',
    installMode: 'prefetch',
    updateMode: 'prefetch',
    patterns: [],
    urls: ['/main.js', '/chunk-a.js', '/chunk-b.js', '/chunk-d.js', '/monaco-editor.css'],
  };
  const worker = editorOnUse({ index: '/index.html', assetGroups: [shell] }, stats);
  assert.deepEqual(worker, {
    index: '/index.html',
    assetGroups: [
      { ...shell, urls: ['/main.js', '/chunk-d.js'] },
      {
        ...shell,
        name: 'editor',
        installMode: 'lazy',
        updateMode: 'lazy',
        urls: ['/chunk-a.js', '/chunk-b.js', '/monaco-editor.css'],
      },
    ],
  });
});

test('a build with no file of its own for the editor stops', () => {
  assert.throws(
    () => editorOnUse({ assetGroups: [{ name: 'shell', urls: ['/main.js'] }] }, stats),
    /no file of the code editor/,
  );
});

test('a file with a part of the editor beside the workspace stops the build: every page would fetch it', () => {
  const urls = ['/main.js', '/chunk-a.js', '/chunk-c.js'];
  assert.throws(() => editorOnUse({ assetGroups: [{ name: 'shell', urls }] }, stats), /chunk-c\.js/);
});

test('the build runs it', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.match(scripts.build, /^ng build --stats-json && node tools\/lazy-editor\.mjs dist\/web && /);
});
