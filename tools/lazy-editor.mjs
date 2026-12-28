// @ts-check
// F-216-T04: the service worker fetches the whole workspace ahead of time; the code editor (Monaco, about 5 MB) it
// fetches only when a page asks for it. Angular names the files of a build by their hash, so which ones are the
// editor's is read from the build's own statistics, which are removed: they are not part of the workspace.
// F-121-T13: three.js, which only the Print window's preview loads, is fetched on use the same way.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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
    .filter(({ from }) => from.some((path) => /node_modules\/(?:monaco-editor|three)\//.test(path)));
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

const CSS = '/monaco-editor.css';
const FONT = '/monaco-editor.ttf';

/**
 * Monaco's stylesheet holds its icon font as `data:`, which the page's rules (`Content-Security-Policy`) refuse: the
 * font as a file beside it, and the worker's list with that file and the stylesheet as it is now.
 * @template {{ assetGroups: { urls: string[] }[], hashTable: Record<string, string> }} T
 * @param {string} text
 * @param {T} worker
 */
export function fontInFile(text, worker) {
  const data = /data:font\/ttf;base64,([A-Za-z0-9+/=]+)/.exec(text);
  if (!data) throw new Error("The code editor's stylesheet has no icon font in it: look how it comes now.");
  const css = text.replace(data[0], () => FONT.slice(1));
  const font = Buffer.from(data[1], 'base64');
  const sha1 = (/** @type {string | Buffer} */ of) => createHash('sha1').update(of).digest('hex');
  const assetGroups = worker.assetGroups.map((group) =>
    group.urls.includes(CSS) ? { ...group, urls: [...group.urls, FONT] } : group,
  );
  const hashTable = { ...worker.hashTable, [CSS]: sha1(css), [FONT]: sha1(font) };
  return { css, font, worker: { ...worker, assetGroups, hashTable } };
}

// Started as a script, not imported: both sides resolved, so a link to the checkout still runs it (B-411).
const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  const [, , web = 'dist/web'] = process.argv;
  const read = (/** @type {string} */ path) => JSON.parse(readFileSync(path, 'utf8'));
  const list = `${web}/browser/ngsw.json`;
  const css = `${web}/browser${CSS}`;
  const onUse = editorOnUse(read(list), read(`${web}/browser-stats.json`));
  const out = fontInFile(readFileSync(css, 'utf8'), onUse);
  writeFileSync(css, out.css);
  writeFileSync(`${web}/browser${FONT}`, out.font);
  writeFileSync(list, JSON.stringify(out.worker, null, 2));
  rmSync(`${web}/browser-stats.json`);
}
