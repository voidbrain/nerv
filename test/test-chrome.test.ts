// B-631: on a Mac a hidden test that runs from Google Chrome.app makes macOS take Chrome to be open already, and the
// owner cannot open theirs. The tests take Playwright's headless shell when there is one. Invented folders only.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
// @ts-expect-error a plain ES module tool without types
import { testChrome } from '../tools/test-chrome.mjs';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function mac(shells: string[], { installed = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-test-chrome-'));
  dirs.push(home);
  const make = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    return path;
  };
  const app = join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  if (installed) make(app);
  const at = (shell: string) => join(home, 'Library/Caches/ms-playwright', shell);
  for (const shell of shells) make(at(shell));
  const said: string[] = [];
  const choose = (env: Record<string, string> = {}, platform = 'darwin') =>
    testChrome({ env, platform, home, installed: [app], say: (line: string) => said.push(line) });
  return { app, at, said, choose };
}
const shell = (n: number) => `chromium_headless_shell-${n}/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

test('B-631: CHROME_BIN comes first', () => {
  const m = mac([shell(1255)]);
  assert.equal(m.choose({ CHROME_BIN: '/elsewhere/chrome' }), '/elsewhere/chrome');
  assert.deepEqual(m.said, []);
});

test("B-631: on a Mac the newest headless shell comes before the owner's Chrome", () => {
  // By number, not by letters; a download that was not finished has no program in it.
  const m = mac([shell(999), shell(1243), 'chromium_headless_shell-1300/INSTALLING', 'chromium-1400/chrome/chrome']);
  assert.equal(m.choose(), m.at(shell(1243)));
  assert.deepEqual(m.said, []);
});

test("B-631: with no headless shell it is the owner's Chrome, and one line says what that does", () => {
  const m = mac([]);
  assert.equal(m.choose(), m.app);
  assert.equal(m.said.length, 1);
  assert.match(m.said[0]!, /Google Chrome cannot be opened/);
  assert.match(m.said[0]!, /CHROME_BIN/);
});

test('B-631: elsewhere the installed browser is taken as before, and with none there is none', () => {
  const m = mac([shell(1255)]);
  assert.equal(m.choose({}, 'linux'), m.app);
  assert.deepEqual(m.said, []);
  assert.equal(mac([], { installed: false }).choose(), undefined);
});

test('B-631: the choice is made in one place', () => {
  const files = ['test', 'test/fixtures', 'tools'].flatMap((dir) =>
    readdirSync(dir)
      .filter((f) => /\.(mjs|ts|js)$/.test(f))
      .map((f) => join(dir, f)),
  );
  const named = files.filter((f) =>
    readFileSync(f, 'utf8').includes(['', 'Applications', 'Google Chrome.app'].join('/')),
  );
  assert.deepEqual(named, [join('tools', 'test-chrome.mjs')]);
});
