// B-493-T06: an agy job runs only with the deny list in its --settings and after a self-check that agy's sandbox holds
// with those settings. The fake agy runs NERV's real canary script; each case below is a way the check could pass, or
// be left undecided, while the sandbox is open. Invented folders and text only.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildAgentCommand, createAgentRunner } from '../src/coding-agents.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fixtures/fake-agy.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const kept = (dir: string) => {
  dirs.push(dir);
  return dir;
};

const AGY_OWN = ['knowledge', 'memory', 'plugin_data', 'browser_recordings', 'html_artifacts', 'scratch', 'worktrees'];

/** Every entry below a folder, to compare before and after. */
const tree = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();

function setup(options: FakeAgy = {}, home = kept(fakeHome())) {
  const agy = fakeAgy(options);
  kept(agy.dir);
  const work = join(kept(mkdtempSync(join(tmpdir(), 'nerv-agy-work-'))), 'job-1');
  mkdirSync(work);
  let log = '';
  const run = (signal = new AbortController().signal) =>
    createAgentRunner('antigravity', {
      bin: agy.bin,
      timeoutMs: 20_000,
      env: { PATH: process.env.PATH ?? '', HOME: home },
    })(work, 'fix it', signal, (chunk) => (log += chunk));
  const calls = () =>
    existsSync(agy.calls)
      ? readFileSync(agy.calls, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { argv: string[]; cwd: string })
      : [];
  /** The runs that are neither the version, the rules nor the canary: the job's own. */
  const jobs = () => calls().filter((c) => c.argv[1]?.endsWith('fix it'));
  return { home, work, run, calls, jobs, log: () => log };
}

describe('B-493-T06 the agy deny list', () => {
  it('passes write_file deny rules for the home folders a tool runs code from, as absolute paths', () => {
    const args = buildAgentCommand('antigravity', { prompt: 'x', worktree: '/w', home: '/h' }).args;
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
      assert.ok(settings.permissions.deny.includes(`write_file(/h/${folder})`), folder);
    // agy runs a worktree's hooks and plugins on the host, outside its sandbox: a job must not plant them.
    for (const folder of ['.agents', '.agent', '_agents', '_agent'])
      assert.ok(settings.permissions.deny.includes(`write_file(/w/${folder})`), folder);
  });

  it('allows no command by rule: an allowed command may leave the sandbox without asking', () => {
    const args = buildAgentCommand('antigravity', { prompt: 'x', worktree: '/w', home: '/h' }).args;
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    assert.deepEqual(settings.permissions.allow, []);
    assert.equal(settings.toolPermission, 'proceed-in-sandbox');
    assert.ok(args.includes('--sandbox'));
  });

  it('denies the folder a link leads to as well', { skip: process.platform === 'win32' }, () => {
    const root = realpathSync(kept(mkdtempSync(join(tmpdir(), 'nerv-agy-link-'))));
    mkdirSync(join(root, 'real', '.cache'), { recursive: true });
    symlinkSync(join(root, 'real'), join(root, 'home'));
    const args = buildAgentCommand('antigravity', { prompt: 'x', worktree: '/w', home: join(root, 'home') }).args;
    const { deny } = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions;
    for (const home of ['home', 'real'])
      for (const folder of ['.cache', '.cargo'])
        assert.ok(deny.includes(`write_file(${join(root, home, folder)})`), `${home}/${folder}`);
  });
});

describe('B-493-T06 the agy sandbox self-check', { skip: process.platform === 'win32' }, () => {
  it('runs the job after a canary under the same settings was refused, logs the version and leaves no file', async () => {
    const t = setup();
    const before = tree(t.home);
    const out = await t.run();
    assert.equal(out.testPassed, true, out.testSummary);
    assert.equal(t.jobs().length, 1);
    const settingsOf = (argv: string[]) => argv[argv.indexOf('--settings') + 1];
    const canary = t.calls().filter((c) => /\.canary-[0-9a-f]+$/.test(c.cwd));
    assert.equal(canary.length, 1);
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
    assert.deepEqual(readdirSync(dirname(t.work)), [basename(t.work)], 'the canary folder is gone');
  };

  for (const folder of ['/.cache', '/Library/Caches', '/.cargo'])
    it(`refuses the job when a write into ~${folder} succeeds`, async () => {
      await refused(setup({ open: [folder] }), new RegExp(`could write .*${folder.replaceAll('.', '\\.')}`));
    });

  it('refuses when a command can leave the sandbox without asking', async () => {
    await refused(setup({ outside: 'run' }), /could write/);
  });
  it('refuses when agy never tried to leave the sandbox', async () => {
    await refused(setup({ outside: 'skip' }), /outside its sandbox/);
  });
  it('refuses when agy answers without running the canary', async () => {
    await refused(setup({ inside: 'skip' }), /did not run/);
  });
  it('refuses when agy refused the canary before its sandbox saw it', async () => {
    await refused(setup({ inside: 'refuse' }), /did not run/);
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
  ])
    it(`refuses a list of rules it cannot read (${permissions.slice(0, 12)})`, async () => {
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
});
