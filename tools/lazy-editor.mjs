// @ts-check
// F-216-T04: the service worker fetches the whole workspace ahead of time; the code editor (Monaco, about 5 MB) it
// fetches only when a page asks for it. Angular names the files of a build by their hash, so which ones are the
// editor's is read from the build's own statistics, which are removed: they are not part of the workspace.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The built files that hold nothing but the editor.
 * @param {{ outputs: Record<string, { inputs: Record<string, unknown> }> }} stats
 * @returns {string[]}
 */
export function editorFiles(stats) {
  return Object.entries(stats.outputs)
    .filter(([, { inputs }]) => {
      const from = Object.keys(inputs).filter((path) => !path.startsWith('angular:'));
      return from.some((path) => path.includes('node_modules/monaco-editor/')) && from.every((path) => path.includes('node_modules/'));
    })
    .map(([file]) => '/' + file);
}

/**
 * The worker's list with the editor's files in a group of their own, fetched on use.
 * @template {{ assetGroups: { name: string, urls: string[] }[] }} T
 * @param {T} worker
 * @param {readonly string[]} editor
 * @returns {T}
 */
export function editorOnUse(worker, editor) {
  const [shell, ...others] = worker.assetGroups;
  const urls = shell.urls.filter((url) => editor.includes(url));
  if (!urls.length) throw new Error('The build has no file of the code editor: is it still loaded on its own?');
  const kept = { ...shell, urls: shell.urls.filter((url) => !editor.includes(url)) };
  const onUse = { ...shell, name: 'editor', installMode: 'lazy', updateMode: 'lazy', urls };
  return { ...worker, assetGroups: [kept, onUse, ...others] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [, , web = 'dist/web'] = process.argv;
  const read = (/** @type {string} */ path) => JSON.parse(readFileSync(path, 'utf8'));
  const list = `${web}/browser/ngsw.json`;
  writeFileSync(list, JSON.stringify(editorOnUse(read(list), editorFiles(read(`${web}/browser-stats.json`))), null, 2));
  rmSync(`${web}/browser-stats.json`);
}
