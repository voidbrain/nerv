#!/usr/bin/env node
// B-507-T01: a page of NERV that names a file of another repository names one that was found there. No check here can
// see the other repository, so docs/other-repository-paths.json lists each such path with the repository it was read in;
// a path that is neither here nor in the list is refused (test/other-repository-paths.test.mjs, in CI).
//   node tools/other-repository-paths.mjs                  the pages against the list
//   node tools/other-repository-paths.mjs --read [FOLDER]  the list against each repository's origin/main, from the
//                                                          checkouts beside NERV's own (or in FOLDER)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST = 'docs/other-repository-paths.json';
/** NERV's own pages that say how things are now. The harness's copied pages, reports and records are not among them. */
const PAGES = /^docs\/(?:periodic-procedures|decisions\/[^/]+)\.md$/;
const NAMED = /`((?:docs|tools|src|web|test|core)\/[\w./-]+\.\w{2,4})`/g;
/** A record moves to the archive when it closes, so its path is no promise. */
const RECORD = /^docs\/work\/records\//;

const git = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

/** The paths a page names that are not in this repository, each once. */
export function namedElsewhere(text, here) {
  return [...new Set([...text.matchAll(NAMED)].map((m) => m[1]))].filter((path) => !RECORD.test(path) && !here(path));
}

/** What is wrong between the pages (`[path, text]`) and the list. */
export function check(pages, list, here) {
  const known = new Set([...Object.values(list.found).flat(), ...Object.keys(list.notBuilt)]);
  const named = new Set();
  const wrong = [];
  for (const [page, text] of pages)
    for (const path of namedElsewhere(text, here)) {
      named.add(path);
      if (!known.has(path))
        wrong.push(
          `${page} names ${path}, which is not in this repository: correct it, or find it in the other one and add it to ${LIST}.`,
        );
    }
  for (const path of known) if (!named.has(path)) wrong.push(`${LIST} has ${path}, which no page names: take it out.`);
  return wrong;
}

/** The listed paths their repository does not have on origin/main, and the repositories with no checkout here. */
export function readElsewhere(list, folder) {
  const gone = [];
  const unread = [];
  for (const [repository, paths] of Object.entries(list.found)) {
    const at = join(folder, repository);
    if (!existsSync(at) || git(at, 'rev-parse', '--verify', '--quiet', 'origin/main').status !== 0)
      unread.push(repository);
    else
      for (const path of paths)
        if (git(at, 'cat-file', '-e', `origin/main:${path}`).status !== 0) gone.push(`${repository} has no ${path}`);
  }
  return { gone, unread };
}

export function pagesOf(root) {
  return git(root, 'ls-files', '-z', '--', 'docs')
    .stdout.split('\0')
    .filter((path) => PAGES.test(path) && existsSync(join(root, path)))
    .map((path) => [path, readFileSync(join(root, path), 'utf8')]);
}
export const listOf = (root) => JSON.parse(readFileSync(join(root, LIST), 'utf8'));
/** A generated file, which Git ignores, is this repository's own too. */
export const hereIn = (root) => (path) =>
  existsSync(join(root, path)) || git(root, 'check-ignore', '-q', '--', path).status === 0;

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const at = process.argv.indexOf('--read');
  const wrong = check(pagesOf(root), listOf(root), hereIn(root));
  if (at >= 0) {
    const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim();
    const { gone, unread } = readElsewhere(listOf(root), process.argv[at + 1] ?? dirname(dirname(common)));
    wrong.push(...gone.map((what) => `${what} (${LIST}).`));
    for (const repository of unread) console.log(`Not read, no checkout with origin/main: ${repository}.`);
  }
  for (const line of wrong) console.error(`✗ ${line}`);
  if (!wrong.length) console.log('Every path of another repository that a page names is listed.');
  process.exitCode = wrong.length ? 1 : 0;
}
