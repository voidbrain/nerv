// B-631: the browser the tests and tools start, chosen in one place. While a hidden test runs from Google Chrome.app,
// macOS takes Chrome to be open already and the owner cannot open theirs, so on a Mac Playwright's headless shell comes
// first when it is there. Nothing is downloaded.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const INSTALLED = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

let told = false;
/** @param {string} line */
const tellOnce = (line) => {
  if (!told) process.stderr.write(`${line}\n`);
  told = true;
};

/** @param {string} path */
const names = (path) => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};

/**
 * The newest browser of a kind that Playwright keeps on this Mac.
 * @param {string} home
 * @param {string} kind
 * @param {string} program
 */
function kept(home, kind, program) {
  const all = join(home, 'Library/Caches/ms-playwright');
  const number = (/** @type {string} */ name) =>
    name.startsWith(`${kind}-`) ? Number(name.slice(kind.length + 1)) || 0 : 0;
  return names(all)
    .filter(number)
    .sort((a, b) => number(b) - number(a))
    .flatMap((version) => names(join(all, version)).map((folder) => join(all, version, folder, program)))
    .find((path) => existsSync(path));
}
/** @param {string} home */
const headlessShell = (home) => kept(home, 'chromium_headless_shell', 'chrome-headless-shell');

/**
 * B-647-T06: a whole Chrome, for what the headless shell leaves out: on a Mac the one for tests that Playwright keeps,
 * never the owner's. Undefined with none.
 * @param {{ platform?: string, home?: string, installed?: string[] }} [from]
 * @returns {string | undefined}
 */
export const wholeChrome = ({ platform = process.platform, home = homedir(), installed = INSTALLED } = {}) =>
  platform === 'darwin'
    ? kept(home, 'chromium', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    : installed.find((path) => existsSync(path));

/**
 * CHROME_BIN, then on a Mac the headless shell, then the installed browser; undefined with none.
 * @param {{ env?: Record<string, string | undefined>, platform?: string, home?: string, installed?: string[], say?: (line: string) => void }} [from]
 * @returns {string | undefined}
 */
export function testChrome({
  env = process.env,
  platform = process.platform,
  home = homedir(),
  installed = INSTALLED,
  say = tellOnce,
} = {}) {
  if (env.CHROME_BIN) return env.CHROME_BIN;
  const mac = platform === 'darwin';
  const shell = mac ? headlessShell(home) : undefined;
  if (shell) return shell;
  const chrome = installed.find((path) => existsSync(path));
  if (mac && chrome)
    say(
      'B-631: this starts Google Chrome, hidden: until it ends, Google Chrome cannot be opened on this Mac. Set CHROME_BIN to another browser to avoid it.',
    );
  return chrome;
}
