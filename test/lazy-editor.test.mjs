// @ts-check
// F-216-T04: the service worker fetches the code editor's files only when a page asks for one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { editorOnUse, fontInFile } from '../tools/lazy-editor.mjs';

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

test("the editor's icon font is a file of NERV's own, so the page's rules allow no font from elsewhere", () => {
  const css = 'a{b:c}@font-face{font-family:codicon;src:url(data:font/ttf;base64,AAEC) format("truetype")}d{e:f}';
  const worker = {
    assetGroups: [{ name: 'editor', urls: ['/chunk-a.js', '/monaco-editor.css'] }],
    hashTable: { '/main.js': 'x', '/monaco-editor.css': 'old' },
  };
  const out = fontInFile(css, worker);
  assert.deepEqual([...out.font], [0, 1, 2]);
  assert.equal(out.css, 'a{b:c}@font-face{font-family:codicon;src:url(monaco-editor.ttf) format("truetype")}d{e:f}');
  const sha1 = (/** @type {string | Buffer} */ of) => createHash('sha1').update(of).digest('hex');
  assert.deepEqual(out.worker, {
    assetGroups: [{ name: 'editor', urls: ['/chunk-a.js', '/monaco-editor.css', '/monaco-editor.ttf'] }],
    hashTable: { '/main.js': 'x', '/monaco-editor.css': sha1(out.css), '/monaco-editor.ttf': sha1(out.font) },
  });
  assert.throws(() => fontInFile('a{b:c}', worker), /icon font/);
});

test('the build runs it', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.match(scripts.build, /&& ng build --stats-json && .*&& node tools\/lazy-editor\.mjs dist\/web && /);
  // F-216-T14: the editor's inner copy of its library is replaced before the build, and the build is read after it.
  const inner = 'node node_modules/@voidbrain/bricks/tools/editor-library.mjs';
  for (const name of ['build', 'dev']) assert.ok(scripts[name].startsWith(`${inner} && ng `), name);
  assert.ok(scripts.build.includes(`&& ${inner} --check dist/web && `));
});
