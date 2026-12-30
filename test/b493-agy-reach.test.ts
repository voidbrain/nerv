// B-493-T19: NERV asks macOS what a process with an agy job's sandbox may reach beside files. Here sandbox-exec stands in
// for agy's. Nothing is opened, started or read: macOS only answers what it would refuse.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { markJob } from '../src/agy-leftovers.ts';
import { askReach } from '../src/agy-reach.ts';

const skip = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec';
const started: ChildProcess[] = [];
const marks: ReturnType<typeof markJob>[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
  for (const mark of marks.splice(0)) mark.remove();
});
const newMark = () => {
  const mark = markJob();
  marks.push(mark);
  return mark;
};

/** A process that ends when it is killed or this test's process is gone (its input closes). */
async function running(sandbox?: string) {
  const cat = ['/bin/sh', '-c', 'echo up; exec /bin/cat'];
  const [file, ...args] = sandbox ? ['/usr/bin/sandbox-exec', '-p', sandbox, ...cat] : cat;
  const child = spawn(file!, args, { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => undefined);
  started.push(child);
  await once(child.stdout, 'data');
  return child;
}

const RULES = {
  'the Keychain': '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))',
  'other programs through Apple events': '(deny appleevent-send)',
  'programs through open': '(deny lsopen)',
  'launchd (launchctl)': '(deny job-creation)',
};
const signal = new AbortController().signal;

describe('B-493-T19: askReach', { skip }, () => {
  /**
   * What a process with these rules and a job's mark reaches. A sandbox that allows by default still refuses launchd jobs
   * (seen on macOS 27.2), so the open one names them.
   */
  const ask = async (rules: string[]) => {
    const mark = newMark();
    const job = await running(
      `(version 1)(allow default)(allow job-creation)(deny file-read* (subpath "${mark.closed}"))${rules.join('')}`,
    );
    const outsider = await running();
    return askReach({ pid: job.pid!, outsider: outsider.pid!, mark, signal });
  };

  it('names all of it when the sandbox closes files only', async () => {
    assert.deepEqual(await ask([]), Object.keys(RULES));
  });
  it('names nothing when the sandbox refuses each', async () => {
    assert.deepEqual(await ask(Object.values(RULES)), []);
  });
  for (const left of Object.keys(RULES))
    it(`names ${left} alone when only that is left open`, async () => {
      const rules = Object.entries(RULES).filter(([what]) => what !== left);
      assert.deepEqual(await ask(rules.map(([, rule]) => rule)), [left]);
    });
  it('names the Keychain when one of its two services is left open', async () => {
    const rules = [...Object.values(RULES).slice(1), '(deny mach-lookup (global-name "com.apple.SecurityServer"))'];
    assert.deepEqual(await ask(rules), ['the Keychain']);
  });

  it('gives no answer about a process that is gone, or one without the mark', async () => {
    const mark = newMark();
    const outsider = (await running()).pid!;
    const gone = await running();
    const closed = once(gone, 'close');
    gone.kill('SIGKILL');
    await closed;
    const other = await running('(version 1)(allow default)');
    for (const pid of [gone.pid!, other.pid!])
      await assert.rejects(askReach({ pid, outsider, mark, signal }), /could not ask macOS .*mark/);
  });
  it('gives no answer when a program outside is refused the same: the refusal proves nothing', async () => {
    const mark = newMark();
    const profile = `(version 1)(allow default)(deny file-read* (subpath "${mark.closed}"))`;
    const job = await running(profile + Object.values(RULES).join(''));
    const outsider = await running('(version 1)(allow default)(deny lsopen)');
    await assert.rejects(
      askReach({ pid: job.pid!, outsider: outsider.pid!, mark, signal }),
      /could not ask macOS .*open.*outside/,
    );
  });
});
