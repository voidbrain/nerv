// F-130-T59: `nerv open` opens the default browser, `nerv open chrome` that one, and says plainly when it is not
// installed. The program that would open it is a stand-in: no browser of this computer is started.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openTarget, openUrl } from '../src/open-browser.ts';

const URL = 'http://127.0.0.1:4317/#code=' + '0'.repeat(32);
function stand(status: number | null, stderr = '') {
  const ran: string[][] = [];
  const run = (command: string, args: string[]) => {
    ran.push([command, ...args]);
    return { status, stderr };
  };
  return { ran, run };
}

test('the words after open are a page, a browser or both, in any order; another word is refused', () => {
  assert.deepEqual(openTarget([]), { page: '/', browser: undefined, print: false });
  assert.deepEqual(openTarget(['full', '--print']), { page: '/full', browser: undefined, print: true });
  assert.deepEqual(openTarget(['Firefox']), { page: '/', browser: 'firefox', print: false });
  assert.deepEqual(openTarget(['edge', 'dashboard']), { page: '/dashboard/', browser: 'edge', print: false });
  for (const wrong of [['chrmoe'], ['chrome', 'safari'], ['full', 'dashboard'], ['constructor'], ['--prnt']])
    assert.throws(() => openTarget(wrong), /^Error: Usage: open \[full \| dashboard\] \[chrome \| firefox/);
});

test('without a name the default browser of the computer opens, and the address is printed when none can', () => {
  for (const [platform, command] of [
    ['darwin', ['open', URL]],
    ['linux', ['xdg-open', URL]],
    ['win32', ['cmd', '/c', 'start', '', URL]],
  ] as const) {
    const { ran, run } = stand(0);
    assert.equal(openUrl(URL, undefined, platform, run), undefined);
    assert.deepEqual(ran, [command]);
  }
  assert.equal(openUrl(URL, undefined, 'darwin', stand(1).run), URL);
  assert.equal(openUrl(URL, undefined, 'freebsd', stand(0).run), URL);
});

test('a browser by its name opens on a Mac; not installed is said in a plain sentence without the address', () => {
  for (const [name, app] of [
    ['chrome', 'Google Chrome'],
    ['firefox', 'Firefox'],
    ['safari', 'Safari'],
    ['edge', 'Microsoft Edge'],
  ] as const) {
    const { ran, run } = stand(0);
    assert.equal(openUrl(URL, name, 'darwin', run), undefined);
    assert.deepEqual(ran, [['open', '-a', app, URL]]);
  }
  const missing = stand(1, "Unable to find application named 'Firefox'");
  assert.throws(() => openUrl(URL, 'firefox', 'darwin', missing.run), {
    message: 'Firefox is not installed on this Mac.',
  });
  assert.throws(() => openUrl(URL, 'chrome', 'darwin', stand(1, `failed for ${URL}`).run), {
    message: 'Google Chrome did not open.',
  });
  const linux = stand(0);
  assert.throws(() => openUrl(URL, 'chrome', 'linux', linux.run), /on a Mac only/);
  assert.deepEqual(linux.ran, []);
});
