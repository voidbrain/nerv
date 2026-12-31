import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { installApprovedPackage, lookBeforeCard, type InstallInput } from '../src/package-install.ts';
import { gatePackage, knownPackages } from '../src/package-request.ts';
import {
  entry,
  git,
  integrity,
  jobRepo,
  lockOf,
  noMarkers,
  own,
  registry,
  requests,
  skip,
  tarball,
  temp,
  worktree,
} from './package-install-fixture.ts';

// B-651-T01: npm works in NERV's own folder, with NERV's own settings, and only the registry, a web address or a
// package file is fetched. Invented packages and a registry on loopback only.
const FOLDER = 'package-installs';
const node = process.execPath;
const before = { ...process.env };
afterEach(() => {
  process.execPath = node;
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
});

interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  mode: number;
  settings: string[];
  packageJson: string;
  pid: number;
}
/** An npm that writes down how it was started, then is the real one, or takes long. */
function standIn(then: 'real' | 'hangs' = 'real') {
  const bin = temp('nerv-b651-bin-');
  const log = join(bin, 'calls');
  const real = [dirname(node), ...(process.env.PATH ?? '').split(delimiter)]
    .map((d) => join(d, 'npm'))
    .find((f) => existsSync(f))!;
  writeFileSync(
    join(bin, 'npm'),
    `#!${node}
const fs = require('node:fs');
const text = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return 'not there'; } };
const { env } = process;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(), env, mode: fs.statSync('.').mode & 0o777, pid: process.pid,
  settings: [text(env.npm_config_userconfig), text(env.npm_config_globalconfig)], packageJson: text('package.json'),
}) + '\\n');
${
  then === 'hangs'
    ? `setTimeout(() => fs.writeFileSync(${JSON.stringify(join(bin, 'by-itself'))}, ''), 8000);`
    : `process.exitCode = require('node:child_process').spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { stdio: 'inherit' }).status;`
}
`,
  );
  chmodSync(join(bin, 'npm'), 0o755);
  // NERV's own node folder comes first on the PATH it gives npm.
  symlinkSync(node, join(bin, 'node'));
  process.execPath = join(bin, 'node');
  const calls = (): Call[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Call)
      : [];
  return Object.assign(calls, { endedByItself: () => existsSync(join(bin, 'by-itself')) });
}
const known = () =>
  knownPackages([lockOf('other', { ...entry('tiny-util', '1.0.0'), ...entry('tiny-date', '1.2.3') })]);
const input = (r = jobRepo(), more: Partial<InstallInput> = {}): InstallInput => {
  const w = worktree(r.repo, r.root);
  return {
    repoPath: r.repo,
    worktreePath: w.wt,
    branch: w.branch,
    baseBranch: 'main',
    request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'new parts' },
    gate: (p) => gatePackage(p, known(), []),
    registry,
    ...own(),
    ...more,
  };
};
const left = (i: InstallInput) => {
  const folder = join(i.dataDir!, FOLDER);
  return existsSync(folder) ? readdirSync(folder) : [];
};
const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("B-651-T01 npm works in NERV's own folder", { skip }, () => {
  it('is not in the temporary folder, and what stands in the folders above it changes nothing', async () => {
    const at = input();
    process.env.TMPDIR = temp('nerv-b651-tmp-');
    const above = [process.env.TMPDIR, at.dataDir!, join(at.dataDir!, FOLDER)];
    const files = {
      'package.json': JSON.stringify({ name: 'above', version: '1.0.0', workspaces: ['*', '*/*'] }),
      '.npmrc': 'registry=http://127.0.0.1:1/\ngit=/invented/git\nignore-scripts=false\n',
    };
    for (const folder of above) {
      mkdirSync(folder, { recursive: true });
      for (const [f, text] of Object.entries(files)) writeFileSync(join(folder, f), text);
    }
    const calls = standIn();
    const out = await installApprovedPackage(at);
    assert.equal(out.ok, true, JSON.stringify(out));
    noMarkers();
    for (const folder of above) {
      for (const [f, text] of Object.entries(files)) assert.equal(readFileSync(join(folder, f), 'utf8'), text, folder);
      assert.equal(existsSync(join(folder, 'node_modules')), false, folder);
      assert.equal(existsSync(join(folder, 'package-lock.json')), false, folder);
    }
    assert.ok(calls().length);
    for (const { cwd } of calls()) {
      assert.ok(cwd.startsWith(join(realpathSync(at.dataDir!), FOLDER) + sep), cwd);
      assert.ok(!cwd.startsWith(realpathSync(process.env.TMPDIR) + sep), cwd);
    }
  });

  it("without NERV's data folder there is no install", async () => {
    requests.length = 0;
    const calls = standIn();
    const out = await installApprovedPackage(input(undefined, { dataDir: undefined }));
    assert.match(JSON.stringify(out), /data folder/);
    assert.deepEqual([calls(), requests], [[], []]);
  });

  it('starts npm with these settings only, in a private folder that is gone afterwards', async () => {
    Object.assign(process.env, {
      NPM_TOKEN: 'invented',
      npm_config_script_shell: '/invented/sh',
      GIT_SSH: '/invented',
    });
    for (const dryRun of [true, undefined]) {
      const at = input(undefined, dryRun ? { dryRun } : {});
      const calls = standIn();
      const out = await installApprovedPackage(at);
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.deepEqual(
        calls().map((c) => c.args[0]),
        ['install', 'ci'],
      );
      for (const { args, cwd, env, mode, settings } of calls()) {
        assert.equal(mode, 0o700);
        assert.deepEqual(settings, ['', ''], 'empty user and global settings');
        assert.ok(args.includes('--ignore-scripts'), args.join(' '));
        assert.equal(args[args.indexOf('--prefix') + 1], cwd);
        const { PATH, npm_config_git: gitFile, ...rest } = env;
        // Node itself hands NODE_V8_COVERAGE on to each program it starts while it measures coverage, as CI does.
        for (const k of Object.keys(rest)) if (k.startsWith('__') || k === 'NODE_V8_COVERAGE') delete rest[k];
        assert.ok(PATH);
        assert.ok(isAbsolute(gitFile ?? '') && existsSync(gitFile!), `git by its whole path: ${gitFile}`);
        assert.deepEqual(rest, {
          HOME: process.env.HOME,
          npm_config_userconfig: join(cwd, '.npm-user'),
          npm_config_globalconfig: join(cwd, '.npm-global'),
          npm_config_ignore_scripts: 'true',
          npm_config_allow_git: 'none',
          npm_config_allow_directory: 'none',
          npm_config_allow_remote: 'root',
          npm_config_allow_file: 'root',
          npm_config_registry: `${registry}/`,
          npm_config_audit: 'false',
          npm_config_fund: 'false',
          npm_config_update_notifier: 'false',
          npm_config_cache: at.cache,
        });
        assert.equal(existsSync(cwd), false);
      }
      assert.deepEqual(left(at), []);
    }
  });

  it('a look fetches what the project uses as it is, and no file of the package it asks for', async () => {
    const r = jobRepo(
      { dependencies: { 'tiny-util': '1.0.0' } },
      lockOf('sample', entry('tiny-util', '1.0.0'), {
        hasInstallScript: true,
        dependencies: { 'tiny-util': '1.0.0' },
      }),
    );
    const at = input(r, { dryRun: true });
    const calls = standIn();
    requests.length = 0;
    const out = await installApprovedPackage(at);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(requests.includes('/tiny-util/-/tiny-util-1.0.0.tgz'), requests.join(' '));
    assert.deepEqual(
      requests.filter((p) => p.startsWith('/tiny-date/')),
      [],
    );
    assert.equal(calls().at(-1)!.packageJson, readFileSync(join(r.repo, 'package.json'), 'utf8'));
    assert.deepEqual(left(at), []);
  });

  it('takes away the folder of an install that a stop of NERV cut short, and no other one', async () => {
    const at = input(undefined, { dryRun: true });
    const [old, now] = ['npm-old', 'npm-now'].map((f) => join(at.dataDir!, FOLDER, f)) as [string, string];
    for (const f of [old, now]) mkdirSync(join(f, 'node_modules'), { recursive: true });
    const long = new Date(Date.now() - 2 * 60 * 60_000);
    utimesSync(old, long, long);
    assert.equal((await installApprovedPackage(at)).ok, true);
    assert.deepEqual(left(at), ['npm-now']);
  });

  it('ends npm at the time limit and when the job is stopped, and leaves no folder', { timeout: 60_000 }, async () => {
    for (const how of ['limit', 'stop']) {
      const calls = standIn('hangs');
      const stop = new AbortController();
      const at = input(undefined, how === 'limit' ? { timeoutMs: 1500 } : { signal: stop.signal });
      const done = installApprovedPackage(at);
      if (how === 'stop') {
        while (!calls().length) await new Promise((r) => setTimeout(r, 50));
        stop.abort();
      }
      const out = await done;
      assert.equal(out.ok, false, how);
      assert.equal(calls().length, 1, how);
      assert.equal(calls.endedByItself(), false, how);
      for (let i = 0; i < 40 && running(calls()[0]!.pid); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(running(calls()[0]!.pid), false, how);
      assert.deepEqual(left(at), [], how);
    }
  });
});

describe('B-651-T01 only the registry, a web address or a package file is fetched', { skip }, () => {
  const sha = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`;
  const bytes = () => tarball('tiny-util', '1.0.0');
  const landed = (locked: object, spec = '1.0.0', files: Record<string, Buffer> = {}, more = {}) =>
    jobRepo(
      { dependencies: { 'tiny-util': spec } },
      lockOf(
        'sample',
        { 'node_modules/tiny-util': locked, ...more },
        { hasInstallScript: true, dependencies: { 'tiny-util': spec } },
      ),
      files,
    );
  const refused: [string, () => ReturnType<typeof jobRepo>][] = [
    ...['git+ssh://git@example.invalid/u.git', 'git+https://example.invalid/u.git', 'git://example.invalid/u.git'].map(
      (at): [string, () => ReturnType<typeof jobRepo>] => [
        at,
        () => landed({ version: '1.0.0', resolved: `${at}#${'b'.repeat(40)}`, integrity: sha(bytes()) }),
      ],
    ),
    ['a version that is an address', () => landed({ version: 'git+https://example.invalid/u.git' })],
    ['a folder', () => landed({ resolved: 'vendor/u', link: true }, '1.0.0', { 'vendor/u/package.json': bytes() })],
    [
      'a folder outside the repository',
      () => landed({ resolved: '../u', link: true }, '1.0.0', {}, { '../u': { name: 'tiny-util', version: '1.0.0' } }),
    ],
    [
      'a file that is no package',
      () =>
        landed({ version: '1.0.0', resolved: 'file:vendor/notes.txt', integrity: sha(bytes()) }, '1.0.0', {
          'vendor/notes.txt': bytes(),
        }),
    ],
    [
      'a package file by another way of writing its path',
      () =>
        landed({ version: '1.0.0', resolved: 'file:./vendor/u.tgz', integrity: sha(bytes()) }, 'file:./vendor/u.tgz', {
          'vendor/u.tgz': bytes(),
        }),
    ],
  ];
  for (const [what, repo] of refused)
    it(`refuses ${what} in the lockfile, also as it landed, before npm starts`, async () => {
      const calls = standIn();
      requests.length = 0;
      const out = await installApprovedPackage(input(repo(), { dryRun: true }));
      assert.equal(out.ok, false, JSON.stringify(out));
      assert.deepEqual([calls(), requests], [[], []], JSON.stringify(out));
      assert.match(JSON.stringify(out), /lockfile/);
    });

  it('refuses a version that begins with a dot or names a file', async () => {
    for (const spec of ['.', '..', '.tiny', ' ..', 'tiny.tgz', 'tiny.tar.gz']) {
      const at = input();
      const file = join(at.worktreePath, 'package.json');
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...pkg, dependencies: { 'unit-h': spec } }));
      git(at.worktreePath, 'commit', '-qam', 'job');
      git(at.worktreePath, 'update-ref', `refs/heads/${at.branch}`, 'HEAD');
      assert.match(JSON.stringify(await installApprovedPackage(at)), /registry version/, spec);
    }
  });
});

describe('B-651-T01 the look and the install speak of one package', { skip }, () => {
  it('the look says the checksum it found, and the install refuses another before it fetches', async () => {
    const sri = integrity.get('tiny-date@1.2.3')!;
    const looked = await installApprovedPackage(input(undefined, { dryRun: true }));
    assert.ok(looked.ok, JSON.stringify(looked));
    // B-651-T06: the look also says what comes along.
    const { brings, ...rest } = looked;
    assert.deepEqual(rest, { ok: true, commit: '', integrity: sri });
    assert.deepEqual(
      brings?.map((b) => `${b.name}@${b.version}`),
      ['tiny-util@1.0.0'],
    );
    requests.length = 0;
    const other = await installApprovedPackage(input(undefined, { integrity: `sha512-${'a'.repeat(86)}==` }));
    assert.match(JSON.stringify(other), /tiny-date@1\.2\.3 .*checksum/);
    assert.ok(!requests.some((p) => p.endsWith('.tgz')), requests.join(' '));
    assert.equal((await installApprovedPackage(input(undefined, { integrity: sri }))).ok, true);
  });

  it('makes no card for a checksum that another repository does not have', async () => {
    const at = input();
    const others = knownPackages([
      lockOf('other', { ...entry('tiny-util', '1.0.0'), ...entry('tiny-date', '1.2.3', `sha512-${'a'.repeat(86)}==`) }),
    ]);
    const out = await lookBeforeCard((o) => installApprovedPackage({ ...o, registry, cache: at.cache! }), {
      repo: { localPath: at.repoPath, defaultBranch: 'main' },
      res: at,
      pkg: at.request,
      replaces: undefined,
      gate: (p) => gatePackage(p, others, []),
      signal: new AbortController().signal,
      dataDir: at.dataDir,
    });
    assert.match(JSON.stringify(out), /integrity differs/);
  });
});
