// @ts-check
// F-216-T04: the service worker fetches the whole workspace ahead of time; the code editor (Monaco, about 5 MB) it
// fetches only when a page asks for it. Angular names the files of a build by their hash, so which ones are the
// editor's is read from the build's own statistics, which are removed: they are not part of the workspace.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** @typedef {{ outputs: Record<string, { inputs: Record<string, unknown> }> }} Stats */

/**
 * The worker's list with the editor's files in a group of their own, fetched on use: the files that hold nothing else.
 * @template {{ assetGroups: { name: string, urls: string[] }[] }} T
 * @param {T} worker
 * @param {Stats} stats
 * @returns {T}
 */
export function editorOnUse(worker, stats) {
  const holding = Object.entries(stats.outputs)
    .map(([file, { inputs }]) => ({ url: '/' + file, from: Object.keys(inputs).filter((i) => !i.startsWith('angular:')) }))
    .filter(({ from }) => from.some((path) => path.includes('node_modules/monaco-editor/')));
  const editor = holding.filter(({ from }) => from.every((path) => path.includes('node_modules/'))).map(({ url }) => url);
  const [shell, ...others] = worker.assetGroups;
  const urls = shell.urls.filter((url) => editor.includes(url));
  if (!urls.length) throw new Error('The build has no file of the code editor: is it still loaded on its own?');
  const mixed = holding.map(({ url }) => url).filter((url) => shell.urls.includes(url) && !editor.includes(url));
  if (mixed.length) throw new Error(`A part of the code editor is in a file every page fetches: ${mixed.join(', ')}.`);
  const kept = { ...shell, urls: shell.urls.filter((url) => !editor.includes(url)) };
  const onUse = { ...shell, name: 'editor', installMode: 'lazy', updateMode: 'lazy', urls };
  return { ...worker, assetGroups: [kept, onUse, ...others] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [, , web = 'dist/web'] = process.argv;
  const read = (/** @type {string} */ path) => JSON.parse(readFileSync(path, 'utf8'));
  const list = `${web}/browser/ngsw.json`;
  writeFileSync(list, JSON.stringify(editorOnUse(read(list), read(`${web}/browser-stats.json`)), null, 2));
  rmSync(`${web}/browser-stats.json`);
}
