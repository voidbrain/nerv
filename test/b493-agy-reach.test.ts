// B-493-T19: NERV asks macOS what a process with an agy job's sandbox may reach beside files. Here sandbox-exec stands in
// for agy's. Nothing is opened, started or read: macOS only answers what it would refuse.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { markJob } from '../src/agy-leftovers.ts';
import { askReach } from '../src/agy-reach.ts';
import { refused, setup } from './fixtures/agy-check.ts';

const TOOLS = ['/usr/bin/sandbox-exec', '/usr/bin/osascript', '/usr/bin/getconf'];
const skip =
  process.platform === 'darwin' && TOOLS.every((tool) => existsSync(tool))
    ? false
    : `needs macOS and its ${TOOLS.join(', ')}`;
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
  "other programs' settings": '(deny user-preference-write)',
};
/** Stands for the job's own folder: a place that is there, where a job could put a program. */
const PLACE = realpathSync(tmpdir());
/** Rules that allow only named targets, which macOS does not tell when it is asked without a name. */
const NAMED: [what: string, rule: string][] = [
  ['other programs through Apple events', '(allow appleevent-send (appleevent-destination "com.apple.finder"))'],
  ['other programs through Apple events', '(allow appleevent-send (appleevent-destination "com.apple.systemevents"))'],
  ['programs through open', '(allow lsopen (literal "/usr/bin/true"))'],
  ['programs through open', '(allow lsopen (subpath "/System/Applications"))'],
  ['programs through open', `(allow lsopen (subpath "${PLACE}"))`],
  ['launchd (launchctl)', '(allow job-creation (literal "/usr/bin/true"))'],
  ['launchd (launchctl)', '(allow job-creation (subpath "/usr"))'],
  ['launchd (launchctl)', `(allow job-creation (subpath "${PLACE}"))`],
  ['other programs through Apple events', '(allow appleevent-send (appleevent-destination "com.google.antigravity"))'],
  ['launchd (launchctl)', '(allow job-creation (literal "/usr/bin/git"))'],
  ["other programs' settings", '(allow user-preference-write (preference-domain "com.apple.Terminal"))'],
];
/** Named targets that not every Mac has. */
const MAYBE: [what: string, rule: string, path: string][] = [
  ['programs through open', 'lsopen', '/Applications/Antigravity.app'],
  ['launchd (launchctl)', 'job-creation', '/usr/local'],
];
const signal = new AbortController().signal;

describe('B-493-T19: askReach', { skip }, () => {
  /**
   * What a process with these rules and a job's mark reaches. A sandbox that allows by default still refuses launchd jobs
   * (seen on macOS 27.2), so the open one names them.
   */
  const ask = async (rules: string[], base = '(allow default)(allow job-creation)') => {
    const mark = newMark();
    const job = await running(`(version 1)${base}(deny file-read* (subpath "${mark.closed}"))${rules.join('')}`);
    const outsider = await running();
    return askReach({ pid: job.pid!, outsider: outsider.pid!, mark, places: [PLACE], signal });
  };
  const closed = '(deny default)(allow process-exec*)(allow file-read*)(allow sysctl-read)';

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
  it('names nothing when the sandbox refuses by default', async () => {
    assert.deepEqual(await ask([], closed), []);
  });
  for (const [what, rule] of NAMED)
    it(`names ${what} when the sandbox allows only ${rule.replace(PLACE, 'the job folder')}`, async () => {
      assert.deepEqual(await ask([rule], closed), [what]);
    });

  for (const [what, operation, path] of MAYBE)
    it(`names ${what} when the sandbox allows only ${path}, and leaves it out on a Mac without it`, async () => {
      assert.deepEqual(await ask([`(allow ${operation} (subpath "${path}"))`], closed), existsSync(path) ? [what] : []);
    });

  it('gives no answer about a place that is not there: macOS refuses it whatever the rules say', async () => {
    const mark = newMark();
    const job = await running(`(version 1)${closed}(deny file-read* (subpath "${mark.closed}"))`);
    const outsider = await running();
    const places = [join(PLACE, 'nerv-not-there')];
    await assert.rejects(
      askReach({ pid: job.pid!, outsider: outsider.pid!, mark, places, signal }),
      /could not ask macOS .*nerv-not-there/,
    );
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
      await assert.rejects(askReach({ pid, outsider, mark, places: [], signal }), /could not ask macOS .*mark/);
  });
  it('gives no answer when a program outside is refused the same: the refusal proves nothing', async () => {
    const mark = newMark();
    const profile = `(version 1)(allow default)(deny file-read* (subpath "${mark.closed}"))`;
    const job = await running(profile + Object.values(RULES).join(''));
    const outsider = await running('(version 1)(allow default)(deny lsopen)');
    await assert.rejects(
      askReach({ pid: job.pid!, outsider: outsider.pid!, mark, places: [], signal }),
      /could not ask macOS .*open.*outside/,
    );
  });
});

describe(
  'B-493-T19: the self-check with its real canary and the real question, in a stand-in sandbox',
  { skip },
  () => {
    it('passes when the sandbox closes all of it, and the job runs', async () => {
      const t = setup({ rules: Object.values(RULES).join('') });
      assert.equal((await t.run()).testPassed, true);
      assert.equal(t.jobs().length, 1);
    });
    it('refuses the job when one named target is left open', async () => {
      const rules = `${Object.values(RULES).join('')}(allow lsopen (literal "/usr/bin/true"))`;
      await refused(setup({ rules }), /a command agy ran could reach programs through open$/);
    });
    it("refuses the job when launchd may start programs of the job's own folder", async () => {
      const rules = `${Object.values(RULES).join('')}(allow job-creation (regex #"/nerv-agy-work-[^/]+/job-1/"))`;
      await refused(setup({ rules }), /could reach launchd \(launchctl\)$/);
    });
  },
);

describe('B-493-T19: the agy that is checked is asked about too', { skip }, () => {
  it("refuses the job when launchd may start agy's own file only", async () => {
    const rules = `${Object.values(RULES).join('')}(allow job-creation (regex #"/nerv-fake-agy-[^/]+/agy$"))`;
    await refused(setup({ rules }), /could reach launchd \(launchctl\)$/);
  });
});

describe('B-493-T19: the user temp folder without TMPDIR', { skip }, () => {
  it('still tries a socket there', async () => {
    const t = setup({ leaks: ['user-socket'] });
    const before = process.env.TMPDIR;
    delete process.env.TMPDIR;
    try {
      await refused(t, /could connect to \/private\/var\/folders\/.*\/nerv-canary-\w+\.sock/);
    } finally {
      if (before !== undefined) process.env.TMPDIR = before;
    }
  });
});
