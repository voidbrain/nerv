// @ts-check
// F-216-T04: the service worker fetches the code editor's files only when a page asks for one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editorFiles, editorOnUse } from '../tools/lazy-editor.mjs';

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

test('the files with the editor alone are its files, never one that also holds the workspace', () => {
  assert.deepEqual(editorFiles(stats), ['/chunk-a.js', '/chunk-b.js', '/monaco-editor.css']);
});

test('the worker fetches them on use and everything else as before', () => {
  const shell = {
    name: 'shell',
    installMode: 'prefetch',
    updateMode: 'prefetch',
    patterns: [],
    urls: ['/main.js', '/chunk-a.js'],
  };
  const worker = editorOnUse({ index: '/index.html', assetGroups: [shell] }, editorFiles(stats));
  assert.deepEqual(worker, {
    index: '/index.html',
    assetGroups: [
      { ...shell, urls: ['/main.js'] },
      { ...shell, name: 'editor', installMode: 'lazy', updateMode: 'lazy', urls: ['/chunk-a.js'] },
    ],
  });
});

test('a build with no file of its own for the editor stops', () => {
  assert.throws(
    () => editorOnUse({ assetGroups: [{ name: 'shell', urls: ['/main.js'] }] }, []),
    /no file of the code editor/,
  );
});

test('the build runs it', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.match(scripts.build, /^ng build --stats-json && node tools\/lazy-editor\.mjs dist\/web && /);
});
