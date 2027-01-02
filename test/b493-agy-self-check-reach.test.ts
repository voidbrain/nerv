// B-493-T19: an agy job is refused when its sandbox lets a command reach more than files. The fake agy and an invented answer
// of macOS; the real question is in test/b493-agy-reach.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { kept, refused, setup } from './fixtures/agy-check.ts';

/** No agy job starts there: createAgentRunner refuses it before anything else (test/coding-agents.test.ts). */
const skip = process.platform === 'win32' && 'no coding job runs on Windows (B-556)';

describe('B-493-T19 the agy self-check beside files', { skip }, () => {
  // B-493-T19: what a job starts through these runs outside its sandbox, where NERV neither finds nor ends it.
  it('B-493-T19: refuses when macOS says that a command reaches something beside files, naming all of it', async () => {
    const reaches = ['the Keychain', 'launchd (launchctl)'];
    await refused(setup({ reaches }), /a command agy ran could reach the Keychain, launchd \(launchctl\)/);
  });
  it('B-493-T19: refuses when macOS gives no answer', async () => {
    await refused(setup({ reaches: new Error('invented: no answer') }), /invented: no answer/);
  });
  it('B-493-T19: refuses when a socket in the user temp folder can be reached', async () => {
    const before = process.env.TMPDIR;
    const t = setup({ leaks: ['user-socket'] });
    // Another folder than /tmp on Linux too.
    process.env.TMPDIR = kept(mkdtempSync(join(tmpdir(), 'u-')));
    try {
      await refused(t, /could connect to .*\/u-\w+\/nerv-canary-\w+\.sock/);
      assert.deepEqual(readdirSync(process.env.TMPDIR), []);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
  });
  it('B-493-T19: sweeps a crashed check that was cut off while NERV asked', async () => {
    const t = setup();
    const dir = join(t.work, 'nerv-canary-0123456789abcdef');
    mkdirSync(dir);
    for (const [name, text] of [
      ['.gitignore', '*\n'],
      ['canary.mjs', '// nerv-canary 0123456789abcdef\n'],
      ['pid', '123\n'],
      ['asked', ''],
    ] as const)
      writeFileSync(join(dir, name), text);
    assert.equal((await t.run()).testPassed, true);
    assert.deepEqual(readdirSync(t.work), []);
  });
});
