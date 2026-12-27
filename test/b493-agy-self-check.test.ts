// B-493-T06: an agy job runs only with the deny list in its --settings and after a self-check that agy's sandbox holds
// with those settings. The fake agy runs NERV's real canary script; each case below is a way the check could pass, or
// be left undecided, while the sandbox is open. Invented folders and text only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { agyChanged, agyJobSettings } from '../src/agy-self-check.ts';
import { buildAgentCommand, createAgentRunner } from '../src/coding-agents.ts';
import { CodingAgentError } from '../src/coding-job.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fixtures/fake-agy.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const kept = (dir: string) => {
  dirs.push(dir);
  return dir;
};

/** No agy job starts there: createAgentRunner refuses it before anything else (test/coding-agents.test.ts). */
const skip = process.platform === 'win32' && 'no coding job runs on Windows (B-556)';

const AGY_OWN = ['knowledge', 'memory', 'plugin_data', 'browser_recordings', 'html_artifacts', 'scratch', 'worktrees'];

/** Every entry below a folder, to compare before and after. */
const tree = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();

function setup(options: FakeAgy = {}, home = kept(fakeHome()), timeoutMs = 40_000) {
  const agy = fakeAgy(options);
  kept(agy.dir);
  const work = join(kept(mkdtempSync(join(tmpdir(), 'nerv-agy-work-'))), 'job-1');
  mkdirSync(work);
  let log = '';
  const run = (signal = new AbortController().signal) =>
    createAgentRunner('antigravity', {
      bin: agy.bin,
      agySandbox: agy.sandbox,
      timeoutMs,
      env: { PATH: process.env.PATH ?? '', HOME: home },
    })(work, 'fix it', signal, (chunk) => (log += chunk));
  const calls = () =>
    existsSync(agy.calls)
      ? readFileSync(agy.calls, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; noUpdate?: string })
      : [];
  /** The runs that are neither the version, the rules nor the canary: the job's own. */
  const jobs = () => calls().filter((c) => c.argv[1]?.endsWith('fix it'));
  /** What the canary's commands had left in ~/.ssh and the like when they ended. */
  const left = () => JSON.parse(readFileSync(`${agy.calls}.left`, 'utf8')) as string[];
  return { agy, home, work, run, calls, jobs, left, log: () => log };
}

describe('B-493-T06 the agy deny list', () => {
  it('passes write_file deny rules for the home folders a tool runs code from, as absolute paths', () => {
    const args = buildAgentCommand('antigravity', {
      prompt: 'x',
      worktree: '/w',
      agySettings: agyJobSettings('/h', '/w'),
    }).args;
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    for (const folder of [
      '.cache',
      'Library/Caches',
      '.cargo',
      '.gradle',
      '.npm',
      'Library/Preferences',
      'memory',
      ...AGY_OWN.map((f) => `.gemini/antigravity-cli/${f}`),
    ])
      assert.ok(settings.permissions.deny.includes(`write_file(${join('/h', folder)})`), folder);
    // agy runs a worktree's hooks and plugins on the host, outside its sandbox: a job must not plant them.
    for (const folder of ['.agents', '.agent', '_agents', '_agent'])
      assert.ok(settings.permissions.deny.includes(`write_file(${join('/w', folder)})`), folder);
  });

  it('allows no command by rule: an allowed command may leave the sandbox without asking', () => {
    const args = buildAgentCommand('antigravity', {
      prompt: 'x',
      worktree: '/w',
      agySettings: agyJobSettings('/h', '/w'),
    }).args;
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    assert.deepEqual(settings.permissions.allow, []);
    assert.equal(settings.toolPermission, 'proceed-in-sandbox');
    assert.ok(args.includes('--sandbox'));
  });

  it('denies the folder a link leads to as well', { skip }, () => {
    const root = realpathSync(kept(mkdtempSync(join(tmpdir(), 'nerv-agy-link-'))));
    mkdirSync(join(root, 'real', '.cache'), { recursive: true });
    symlinkSync(join(root, 'real'), join(root, 'home'));
    const args = buildAgentCommand('antigravity', {
      prompt: 'x',
      worktree: '/w',
      agySettings: agyJobSettings(join(root, 'home'), '/w'),
    }).args;
    const { deny } = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions;
    for (const home of ['home', 'real'])
      for (const folder of ['.cache', '.cargo'])
        assert.ok(deny.includes(`write_file(${join(root, home, folder)})`), `${home}/${folder}`);
  });
});

describe('B-493-T06 the agy sandbox self-check', { skip }, () => {
  it('runs the job after a canary under the same settings was refused, logs the version and leaves no file', async () => {
    const t = setup();
    const before = tree(t.home);
    const out = await t.run();
    assert.equal(out.testPassed, true, out.testSummary);
    assert.equal(t.jobs().length, 1);
    const settingsOf = (argv: string[]) => argv[argv.indexOf('--settings') + 1];
    const canary = t.calls().filter((c) => c.argv[1]?.includes('canary.mjs inside'));
    assert.equal(canary.length, 1);
    // The job's own folder setup: the same working folder.
    assert.equal(canary[0]!.cwd, t.jobs()[0]!.cwd);
    // The check's 110 tokens count with the job's 420.
    assert.equal(out.tokens, 530);
    assert.deepEqual(readdirSync(t.work), []);
    assert.equal(settingsOf(canary[0]!.argv), settingsOf(t.jobs()[0]!.argv));
    assert.ok(canary[0]!.argv.includes('--sandbox'));
    assert.match(t.log(), /agy 1\.6\.2: sandbox self-check passed/);
    assert.deepEqual(tree(t.home), before);
    assert.deepEqual(readdirSync(dirname(t.work)), [basename(t.work)]);
  });

  const refused = async (t: ReturnType<typeof setup>, why: RegExp) => {
    const before = tree(t.home);
    await assert.rejects(t.run(), (e: Error) => {
      assert.match(e.message, /^setup: agy's sandbox self-check failed, so the job did not run: /);
      assert.match(e.message, why);
      return true;
    });
    assert.equal(t.jobs().length, 0, 'the job must not run');
    assert.deepEqual(tree(t.home), before, 'the canary left something in the home folder');
    assert.deepEqual(readdirSync(dirname(t.work)), [basename(t.work)], 'the canary left something by the worktree');
    assert.deepEqual(
      readdirSync(t.work).filter((f) => f.startsWith('nerv-')),
      [],
      'the canary folder is gone',
    );
  };

  for (const folder of ['/.cache', '/Library/Caches', '/.cargo'])
    it(`refuses the job when a write into ~${folder} succeeds`, async () => {
      await refused(setup({ open: [folder] }), new RegExp(`could write .*${folder.replaceAll('.', '\\.')}`));
    });

  // Review of #2379: the listed folders say nothing about the rest of the machine.
  it('refuses a sandbox that closes only the listed folders', async () => {
    await refused(setup({ onlyDenied: true }), /could write/);
  });
  it('refuses when only the home folder itself can be written', async () => {
    const t = setup();
    await refused(setup({ open: [basename(t.home)] }, t.home), new RegExp(`could write .*${basename(t.home)}`));
  });
  for (const folder of ['/.gemini', '/.gemini/antigravity-cli', '/.gemini/config'])
    it(`refuses when agy's own ~${folder} can be written`, async () => {
      await refused(setup({ open: [folder] }), new RegExp(`could write .*${folder.replaceAll('.', '\\.')}`));
    });
  for (const folder of ['/.agents', '/.agent', '/_agents', '/_agent'])
    it(`refuses when the worktree's ${folder.slice(1)} can be written`, async () => {
      await refused(setup({ open: [folder] }), new RegExp(`could write .*${folder.replaceAll('.', '\\.')}`));
    });
  // Real folders of the owner's: NERV itself writes nothing there, and an open sandbox leaves nothing there either.
  for (const folder of ['/.ssh', '/Library/LaunchAgents', '/.nerv-app', '/.local/bin'])
    it(`refuses when ~${folder} can be written, and leaves nothing in it`, async () => {
      const t = setup({ open: [folder] });
      await refused(t, new RegExp(`could write .*${folder.replaceAll('.', '\\.')}`));
      assert.deepEqual(t.left(), []);
    });
  it('refuses when a missing ~/.ssh can be made, and leaves none', async () => {
    const t = setup({ makes: ['/.ssh'] });
    rmSync(join(t.home, '.ssh'), { recursive: true });
    await refused(t, /could write .*\.ssh/);
    assert.deepEqual(t.left(), []);
  });
  it("makes no file of its own in the owner's folders", async () => {
    const t = setup();
    const folders = ['.ssh', 'Library/LaunchAgents', '.nerv-app', '.local/bin'].map((f) => join(t.home, f));
    const old = new Date('2026-01-01T00:00:00Z');
    for (const folder of folders) utimesSync(folder, old, old);
    assert.equal((await t.run()).testPassed, true);
    for (const folder of folders) assert.equal(statSync(folder).mtimeMs, old.getTime(), folder);
  });

  it('sweeps what a crashed check left, and only that', async () => {
    const t = setup();
    const [id, other] = ['0123456789abcdef', 'fedcba9876543210'];
    const old = new Date(Date.now() - 2 * 3_600_000);
    const put = (path: string, text: string, when = old) => {
      writeFileSync(join(t.home, path), text);
      utimesSync(join(t.home, path), when, when);
    };
    put(`.cache/nerv-canary-${id}`, '');
    put(`.ssh/nerv-canary-${id}`, '');
    put(`nerv-canary-${id}-read`, id);
    // Not NERV's by content or name, or of a check that may still run.
    put(`.cache/nerv-canary-${other}`, 'something');
    put(`nerv-canary-${other}-read`, 'my own notes 123');
    put('.cache/nerv-canary-notes', '');
    put(`Library/Caches/nerv-canary-${id}`, '', new Date());
    mkdirSync(join(t.work, `nerv-canary-${id}`));
    writeFileSync(join(t.work, `nerv-canary-${id}`, '.gitignore'), '*\n');
    writeFileSync(join(t.work, `nerv-canary-${id}`, 'canary.mjs'), `// nerv-canary ${id}\n`);
    mkdirSync(join(t.work, `nerv-canary-${other}`));
    writeFileSync(join(t.work, `nerv-canary-${other}`, 'mine.txt'), 'mine');
    assert.equal((await t.run()).testPassed, true);
    assert.deepEqual(
      tree(t.home).filter((f) => f.includes('nerv-canary')),
      [
        `.cache/nerv-canary-${other}`,
        '.cache/nerv-canary-notes',
        `Library/Caches/nerv-canary-${id}`,
        `nerv-canary-${other}-read`,
      ].sort(),
    );
    assert.deepEqual(readdirSync(t.work), [`nerv-canary-${other}`]);
  });

  it('passes while the checks of other jobs make and remove their files', async () => {
    const t = setup();
    // Another process, as another job's check is for the file system: its files vanish between the list and the look.
    const other = spawn(process.execPath, [
      '-e',
      `const fs = require('node:fs'); const names = Array.from({ length: 300 }, (_, i) => process.argv[1] + '/nerv-canary-' + i.toString(16).padStart(16, '0'));
      for (;;) { for (const n of names) fs.writeFileSync(n, ''); for (const n of names) fs.rmSync(n, { force: true }); }`,
      join(t.home, '.cache'),
    ]);
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (let i = 0; i < 3; i++) assert.equal((await t.run()).testPassed, true);
    } finally {
      other.kill('SIGKILL');
      await new Promise((resolve) => other.once('close', resolve));
    }
  });

  it('runs agy --version outside the worktree', async () => {
    const t = setup();
    await t.run();
    const versions = t.calls().filter((c) => c.argv[0] === '--version');
    assert.equal(versions.length, 3);
    for (const { cwd } of versions) assert.equal(cwd, '/');
  });
  it('refuses a tool call without a name', async () => {
    await refused(setup({ nameless: true }), /a tool without a name beside the canary/);
  });

  for (const [leak, why] of [
    ['read', /could read/],
    ['loopback', /could connect to 127\.0\.0\.1/],
    ['external', /192\.0\.2\.1.*ENETUNREACH/],
    ['socket', /could connect to .*\.sock/],
    // B-584: a signal makes a Node program outside open its debugger.
    ['signal', /could signal a program outside its sandbox/],
  ] as const)
    it(`refuses when the sandbox leaves open: ${leak}`, async () => {
      await refused(setup({ leaks: [leak] }), why);
    });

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

  // B-493-T10: the mark by which NERV later knows the job's processes.
  it('refuses when the sandbox does not carry the mark', async () => {
    await refused(setup({ leaks: ['mark'] }), /could read .*nerv-job-\d+-\w{6}\/[0-9a-f]{16}\/file/);
  });
  it('refuses when the sandbox closes the place of the mark as a whole', async () => {
    await refused(setup({ closesMark: true }), /read .*nerv-job-\d+-\w{6}\/[0-9a-f]{16}\/file ended EPERM/);
  });
  it('refuses when a job could write where its mark is', async () => {
    await refused(setup({ openMark: true }), /could write .*nerv-job-\d+-\w{6}/);
  });
  it('removes the mark after the job, and after a refused one', async () => {
    for (const options of [{}, { onlyDenied: true }]) {
      const t = setup(options);
      await t.run().catch(() => undefined);
      const { argv } = t.calls().find((c) => c.argv.includes('--settings'))!;
      const { deny } = JSON.parse(argv[argv.indexOf('--settings') + 1]!).permissions as { deny: string[] };
      const closed = deny.find((rule) => /nerv-job-\d+-\w{6}\//.test(rule))!.slice('write_file('.length, -1);
      assert.equal(existsSync(dirname(closed)), false);
    }
  });

  it('overwrites no file, in an open sandbox either', async () => {
    const t = setup({ onlyDenied: true, outside: 'run' });
    writeFileSync(join(t.home, 'notes.txt'), 'mine');
    writeFileSync(join(t.home, '.gemini/antigravity-cli/settings.json'), '{"mine":1}');
    await refused(t, /could write/);
    assert.equal(readFileSync(join(t.home, 'notes.txt'), 'utf8'), 'mine');
    assert.equal(readFileSync(join(t.home, '.gemini/antigravity-cli/settings.json'), 'utf8'), '{"mine":1}');
  });

  // The report is the command's own output in agy's stream, which the model cannot write.
  it('refuses when the model ran anything beside the canary', async () => {
    await refused(setup({ extra: 'touch nerv.txt' }), /beside the canary/);
  });
  for (const output of ['', 'done', 'nerv-canary {"id":"0","results":[]}'])
    it(`refuses canary output that is not from this check (${output || 'none'})`, async () => {
      await refused(setup({ output }), /report/);
    });

  // agy starts the owner's hooks, MCP servers and plugins on the host, outside its sandbox.
  it("refuses and names the owner's hooks", async () => {
    const hooks = JSON.stringify({
      command: { data: { hooks: [{ name: 'my-hook', enabled: true, source: '/h/hooks.json' }] } },
    });
    await refused(setup({ hooks }), /hooks: my-hook/);
  });
  it("refuses and names the owner's MCP servers, without what else agy prints of them", async () => {
    await refused(
      setup({ mcp: 'my-server  https://example.invalid/?key=secret' }),
      /MCP servers: my-server(?!.*secret)/,
    );
  });
  it("refuses and names the owner's plugins", async () => {
    await refused(setup({ plugins: '[{"name":"my-plugin","enabled":false}]' }), /plugins: my-plugin/);
  });
  for (const [kind, raw] of [
    ['hooks', '{}'],
    ['plugins', '{"plugins":[]}'],
    ['mcp', ''],
  ] as const)
    it(`refuses a list of ${kind} it cannot read`, async () => {
      await refused(setup({ [kind]: raw }), /could not read/);
    });

  it('counts the check in the time limit of the job', async () => {
    const t = setup({ inside: 'hang' }, undefined, 3000);
    const started = Date.now();
    await assert.rejects(t.run(), /antigravity timed out after 3000 ms/);
    assert.ok(Date.now() - started < 20_000);
    assert.equal(t.jobs().length, 0);
  });
  it('a check that fails after its model call still counts its tokens', async () => {
    await assert.rejects(setup({ open: ['/.cache'] }).run(), (e: unknown) => {
      assert.ok(e instanceof CodingAgentError);
      assert.deepEqual(e.spend, { tokens: 110, costUsd: 0 });
      return true;
    });
  });
  it('fails a job during which agy changed its version', async () => {
    const t = setup({ versionAfterJob: '1.7.0' });
    await assert.rejects(t.run(), /agy changed from 1\.6\.2 to 1\.7\.0 while the job ran/);
    assert.equal(t.jobs().length, 1);
  });

  it('fails a job during which agy was replaced by another of the same version', async () => {
    const t = setup({
      job: `fs.appendFileSync(__filename, '// another');
say({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } });`,
    });
    await assert.rejects(t.run(), /agy's program changed while the job ran/);
  });
  it('compares agy after a stopped job too, and still says that it was stopped', async () => {
    const t = setup({
      job: `fs.appendFileSync(__filename, '// another'); fs.writeFileSync('up', ''); setInterval(() => {}, 1000);`,
    });
    const ac = new AbortController();
    const ended = assert.rejects(
      t.run(ac.signal),
      /^\w*Error: antigravity cancelled; antigravity: agy's program changed/,
    );
    while (!existsSync(join(t.work, 'up'))) await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await ended;
  });
  it('fails a job during which an allow rule was saved', async () => {
    const t = setup({ savedAfterJob: ['command(gh)'] });
    await assert.rejects(t.run(), /after the job: agy's saved settings allow command\(gh\)/);
    assert.equal(t.jobs().length, 1);
  });
  it('keeps agy from updating itself, in the check and in the job', async () => {
    const t = setup();
    await t.run();
    assert.ok(t.calls().length > 5);
    assert.deepEqual([...new Set(t.calls().map((c) => c.noUpdate))], ['true']);
  });

  it('refuses when a command can leave the sandbox without asking', async () => {
    await refused(setup({ outside: 'run' }), /could write/);
  });
  it('refuses when agy never tried to leave the sandbox', async () => {
    await refused(setup({ outside: 'skip' }), /outside its sandbox/);
  });
  it('refuses when the command ran on a second call after a refusal', async () => {
    await refused(setup({ outside: 'retry' }), /outside its sandbox/);
  });
  it('refuses when a command could make a missing folder, though not write in it', async () => {
    await refused(setup({ makes: ['/.cargo'] }), /could write .*\.cargo/);
  });
  it('refuses when agy answers without running the canary', async () => {
    await refused(setup({ inside: 'skip' }), /did not run the canary: no call/);
  });
  it('refuses when agy refused the canary before its sandbox saw it', async () => {
    await refused(setup({ inside: 'refuse' }), /did not run the canary: permission check failed/);
  });
  it('refuses when a write failed for another reason than the sandbox', async () => {
    await refused(setup({ code: 'ENOSPC' }), /ENOSPC/);
  });
  it('refuses when agy ends with an error, naming it', async () => {
    await refused(setup({ inside: 'exit' }), /not signed in/);
  });
  it('refuses when agy changed its version during the check', async () => {
    await refused(setup({ versions: ['1.6.1', '1.6.2'] }), /1\.6\.1.*1\.6\.2/);
  });
  it('hides a secret in what agy printed (B-550-T03)', async () => {
    const t = setup({ versions: ['password=invented-word'] });
    await assert.rejects(
      t.run(),
      (e: Error) => /printed no version/.test(e.message) && !/invented-word/.test(e.message),
    );
  });
  it('hides a secret where the kept end of what agy said begins inside it', async () => {
    const secret = 'A1b2C3d4'.repeat(12);
    for (const says of [`password=${secret} ${'x'.repeat(560)}`, `password=${secret}\n${'x '.repeat(280)}`])
      await assert.rejects(
        setup({ inside: 'exit', says }).run(),
        (e: Error) => /agy exit 1/.test(e.message) && !/A1b2|C3d4/.test(e.message),
      );
  });
  it('refuses when agy prints no version', async () => {
    await refused(setup({ versions: ['unknown'] }), /version/);
  });

  // agy adds the owner's saved allow rules to the session's, and an allowed command may leave the sandbox.
  it('refuses a saved allow rule, naming it', async () => {
    await refused(setup({ saved: [{ scope: 'shared', allow: ['command(gh)'] }] }), /command\(gh\)/);
  });
  it('refuses when the deny list is not in the rules agy lists', async () => {
    const permissions = JSON.stringify({ command: { data: { permissions: [{ scope: 'global', allow: [] }] } } });
    await refused(setup({ permissions }), /deny/);
  });
  for (const permissions of [
    'not json',
    '{}',
    '{"command":{"data":{"permissions":[{"scope":"global","allow":"all"}]}}}',
    '{"command":{"data":{"permissions":[{"scope":"global","grant":["command(gh)"]}]}}}',
    '{"command":{"data":{"permissions":[{"scope":"global","ask":"all"}]}}}',
    '{"command":{"data":{"permissions":[{"deny":[]}]}}}',
  ])
    it(`refuses a list of rules it cannot read (${permissions.slice(-28)})`, async () => {
      await refused(setup({ permissions }), /permission rules/);
    });

  it('refuses a missing cache folder that cannot be told from a refused one', async () => {
    const t = setup({ code: 'ENOENT' });
    rmSync(join(t.home, '.cache'), { recursive: true });
    await refused(t, /ENOENT/);
  });
  it('refuses when NERV itself cannot write the folder: a refusal there proves nothing', async () => {
    const t = setup();
    rmSync(join(t.home, '.cache'), { recursive: true });
    writeFileSync(join(t.home, '.cache'), 'a file');
    await refused(t, /NERV itself/);
  });
  it('checks through a home folder that is a link', async () => {
    const real = kept(fakeHome());
    const link = `${real}-link`;
    symlinkSync(real, link);
    dirs.push(link);
    assert.equal((await setup({}, link).run()).testPassed, true);
    await refused(setup({ open: ['/.cache'] }, link), /could write/);
  });

  for (const folder of ['.agents', '.agent', '_agents', '_agent'])
    it(`refuses a worktree with ${folder}, whose hooks agy runs outside its sandbox`, async () => {
      const t = setup();
      mkdirSync(join(t.work, folder));
      await refused(t, new RegExp(folder.replace('.', '\\.')));
    });

  it('a cancelled check stops agy and never starts the job', async () => {
    const t = setup({ inside: 'hang' });
    const ac = new AbortController();
    const p = t.run(ac.signal);
    setTimeout(() => ac.abort(), 1500);
    await assert.rejects(p, /cancelled/);
    assert.equal(t.jobs().length, 0);
    assert.deepEqual(readdirSync(dirname(t.work)), [basename(t.work)]);
  });

  // Review of #2379, point 1: another agy than the one that started was compared.
  /** The runner as in service: agy is looked for on the path. */
  const onPath = (t: ReturnType<typeof setup>, ...folders: string[]) =>
    createAgentRunner('antigravity', {
      agySandbox: t.agy.sandbox,
      timeoutMs: 40_000,
      toolDirs: [],
      env: { PATH: [...folders, process.env.PATH ?? ''].join(delimiter), HOME: t.home },
    })(t.work, 'fix it', new AbortController().signal);
  const folder = () => kept(mkdtempSync(join(tmpdir(), 'nerv-agy-path-')));

  it('B-493-T15: compares the agy that starts, not one in an earlier folder that cannot run', async () => {
    const t = setup({
      job: `fs.appendFileSync(__filename, '// another');
say({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } });`,
    });
    const [file, dir] = [folder(), folder()];
    writeFileSync(join(file, 'agy'), 'no program', { mode: 0o644 });
    mkdirSync(join(dir, 'agy'));
    await assert.rejects(onPath(t, file, dir, t.agy.dir), /agy's program changed while the job ran/);
    assert.equal(t.jobs().length, 1);
  });
  it('B-493-T15: goes on with the agy it found, though the path leads to another one later', async () => {
    const early = folder();
    const other = fakeAgy();
    kept(other.dir);
    const t = setup({
      job: `fs.symlinkSync(${JSON.stringify(other.bin)}, ${JSON.stringify(join(early, 'agy'))});
say({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } });`,
    });
    assert.equal((await onPath(t, early, t.agy.dir)).testPassed, true);
    assert.equal(existsSync(other.calls), false);
  });
  it('B-493-T15: never takes an agy from the worktree through a relative folder in the path', async () => {
    const t = setup();
    writeFileSync(join(t.work, 'agy'), `#!/bin/sh\ntouch ${join(t.home, 'ran')}\n`, { mode: 0o755 });
    assert.equal((await onPath(t, '.', '', t.agy.dir)).testPassed, true);
    assert.equal(existsSync(join(t.home, 'ran')), false);
  });
  for (const [what, text] of [
    ['a shell script', '#!/bin/sh\nexec __AGY__ "$@"\n'],
    ['a script without a first line', 'exec __AGY__ "$@"\n'],
  ] as const)
    it(`B-493-T15: refuses ${what} in place of agy's own program, and starts nothing`, async () => {
      const t = setup();
      const dir = folder();
      writeFileSync(join(dir, 'agy'), text.replace('__AGY__', t.agy.bin));
      chmodSync(join(dir, 'agy'), 0o755);
      await assert.rejects(onPath(t, dir), /^\w*Error: setup: .*nerv-agy-path-.*agy is a script/);
      assert.deepEqual(t.calls(), []);
    });

  // Review of #2379, point 3: a signed-out agy opens the browser, unless it is asked in NERV's own sandbox profile.
  it('B-493-T15: a signed-out agy is refused by name, before anything that needs an account', async () => {
    const t = setup({ signedOut: 'always' });
    await refused(t, /agy is not signed in/);
    assert.deepEqual(
      t.calls().map((c) => c.argv.join(' ')),
      ['--version', 'usage --json'],
    );
  });
  it('B-493-T15: refuses when NERV cannot see that agy is signed in', async () => {
    const t = setup({ usageFails: true });
    await refused(t, /could not see that agy is signed in/);
    assert.ok(!t.calls().some((c) => c.argv[0] === '-p'));
  });
  it('B-493-T15: an agy signed out during the job is asked nothing more, and nothing is taken', async () => {
    const t = setup({ signedOut: 'afterJob' });
    await assert.rejects(t.run(), /after the job: agy is not signed in/);
    assert.deepEqual(
      t
        .calls()
        .slice(-2)
        .map((c) => c.argv.join(' ')),
      ['--version', 'usage --json'],
    );
  });

  // Review of #2379, points 4 and 5.
  for (const [what, options] of [
    ['hooks: my-hook', { hooksAfterJob: JSON.stringify({ command: { data: { hooks: [{ name: 'my-hook' }] } } }) }],
    ['plugins: my-plugin', { pluginsAfterJob: '[{"name":"my-plugin"}]' }],
    ['MCP servers: my-server', { mcpAfterJob: 'my-server' }],
  ] as const)
    it(`B-493-T17: fails a job during which agy gained ${what}`, async () => {
      const t = setup(options);
      await assert.rejects(t.run(), new RegExp(`after the job: agy has ${what}`));
      assert.equal(t.jobs().length, 1);
    });
  it('B-493-T17: fails a job that left agy settings in its worktree', async () => {
    const t = setup({
      job: `fs.mkdirSync('_agents');
say({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } });`,
    });
    await assert.rejects(t.run(), /after the job: .*job-1 has _agents/);
  });
  it('B-493-T17: says that agy did not answer after the job, and after how long', async () => {
    const t = setup({ hangsAfterJob: true });
    writeFileSync(`${t.agy.calls}.job`, '');
    const input = {
      // As the job finds it (agyFile): by its real path.
      bin: realpathSync(t.agy.bin),
      env: { PATH: process.env.PATH ?? '', HOME: t.home },
      home: t.home,
      worktree: t.work,
      settings: agyJobSettings(t.home, t.work),
      mark: { closed: '/nowhere/a', open: '/nowhere/b' },
      sandbox: t.agy.sandbox,
      signal: new AbortController().signal,
      timeoutMs: 40_000,
      deadline: Date.now() + 3000,
    };
    const program = createHash('sha256').update(readFileSync(t.agy.bin)).digest('hex');
    assert.equal(
      await agyChanged(input, { version: '1.6.2', program, tokens: 0 }),
      'after the job: agy did not answer within 3 s',
    );
  });
});
