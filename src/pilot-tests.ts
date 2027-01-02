/**
 * F-193-T19: what a pilot runs with the right to run tests. A test is code, so the right covers the tests and the test
 * scripts as they were at the commit the job began at, never what the pilot wrote or changed since. That commit and its
 * files are read from the repository's own Git folder, which no job writes; what cannot be read is refused.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { jobBase, jobGitDirs, repositoryGitEnv } from './coding-job-git-env.ts';

/** The tests, and the install they need first. */
const TESTS_ONLY = /^(npm test|npm run test(:[\w:-]+)?|node --test( [\w./-]+)*|npm ci --offline --ignore-scripts)$/;
const TEST_NAME = /\.(test|spec|browser|integration|e2e)\.[cm]?[jt]sx?$/;
/** Node's own search takes more names than those, and every file of a test folder. */
const FOUND_AS_TEST = /(^|\/)(tests?|__tests__)\/|(^|\/)test(-[^/]*)?\.[cm]?[jt]s$|[._-]test\.[cm]?[jt]s$/;
/** What npm and the test programs read by themselves, in any folder. */
const SETTINGS = /(^|\/)(package\.json|\.npmrc|[^/]*\.config\.[^/]+)$/;
/** In the root every file may be read by a program, but these, which the tests write or nobody runs. */
const PLAIN = /\.(md|txt|log|tsbuildinfo)$|^\.git$|^\.DS_Store$/;

/** Each file of the commit the job began at, with its Git hash. */
function filesAtStart(worktree: string): Map<string, string> {
  const { repoPath, common, branch } = jobGitDirs(worktree);
  // The first line of the branch's log is its making: from no commit to the one the job began at.
  const made = /^(0{40}|0{64}) ([0-9a-f]{40}|[0-9a-f]{64}) /.exec(
    readFileSync(join(common, 'logs', 'refs', 'heads', branch), 'utf8'),
  );
  if (!made) throw new Error('the log of its branch does not begin with its making');
  const listed = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', made[2]!], {
    cwd: repoPath,
    env: { ...repositoryGitEnv(repoPath, jobBase()), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 1 << 28,
  });
  const files = new Map<string, string>();
  for (const line of listed.split('\0')) {
    const [, hash, path] = /^100\d{3} blob ([0-9a-f]+)\t([^]+)$/.exec(line) ?? [];
    if (hash && path) files.set(path, hash);
  }
  return files;
}

/** Every file of the worktree but its packages and its Git folder, by its path from the root. */
function* filesNow(root: string, folder = ''): Generator<string> {
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = posix.join(folder, entry.name);
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    if (entry.isDirectory()) yield* filesNow(root, path);
    else yield path;
  }
}

/** The folders of the files that a script names, with those of the scripts it starts; '' is the root. */
function foldersOf(name: string, scripts: Record<string, unknown>, files: ReadonlyMap<string, string>): Set<string> {
  const folders = new Set<string>();
  const seen = new Set<string>();
  const follow = (script: string) => {
    if (seen.has(script)) return;
    seen.add(script);
    for (const part of [`pre${script}`, script, `post${script}`]) {
      const text = Object.hasOwn(scripts, part) ? String(scripts[part]) : '';
      for (const [word] of text.matchAll(/[\w@./:-]+/g)) {
        const path = posix.normalize(word);
        if (files.has(path)) folders.add(posix.dirname(path));
        if (Object.hasOwn(scripts, word)) follow(word);
      }
    }
  };
  follow(name);
  return folders;
}

/** Why a pilot with only the right to run tests may not run this command; undefined when it may. */
export function testsOnlyRefusal(command: string, worktree: string): string | undefined {
  if (!TESTS_ONLY.test(command)) return 'may run tests only';
  if (command.startsWith('npm ci ')) return undefined;
  try {
    const root = realpathSync(worktree);
    const start = filesAtStart(worktree);
    const asItWas = (path: string): boolean => {
      const hash = start.get(path);
      const file = join(root, path);
      if (!hash || !lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== file) return false;
      const bytes = readFileSync(file);
      const kind = hash.length === 64 ? 'sha256' : 'sha1';
      return createHash(kind).update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === hash;
    };
    const words = command.split(' ');
    const named = words[0] === 'node' ? words.slice(2).map((word) => posix.normalize(word)) : [];
    if (named.length) {
      const not = named.find((path) => !TEST_NAME.test(path) || !asItWas(path));
      return not && `may run only tests, and only as they were when its job began: ${not} is not one`;
    }
    let folders = new Set<string>();
    if (words[0] === 'npm') {
      if (!asItWas('package.json')) return 'may run no script after package.json changed in its job';
      const { scripts = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        scripts?: Record<string, unknown>;
      };
      const script = words[1] === 'test' ? 'test' : words[2]!;
      if (!Object.hasOwn(scripts, script)) return `may run only the project's test scripts: it has no ${script}`;
      folders = foldersOf(script, scripts, start);
    }
    for (const path of filesNow(root)) {
      const folder = posix.dirname(path);
      const counts =
        TEST_NAME.test(path) ||
        FOUND_AS_TEST.test(path) ||
        SETTINGS.test(path) ||
        folders.has(folder) ||
        (folder === '.' && !PLAIN.test(path));
      if (counts && !asItWas(path))
        return `may run all tests only as they were when its job began, and ${path} is not: name the tests to run`;
    }
    return undefined;
  } catch (e) {
    return `may run only tests its job began with, and NERV cannot tell which those are: ${(e as Error).message}`;
  }
}
