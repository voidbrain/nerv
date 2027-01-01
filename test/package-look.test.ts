import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { installApprovedPackage, lookBeforeCard, type InstallInput } from '../src/package-install.ts';
import { gatePackage, knownPackages } from '../src/package-request.ts';
import {
  addPackage,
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

// B-651-T01: what stands beside the package a job asks for, as our projects have it: a real npm against a registry on
// loopback. A look before the card finds what would stop the install after it.
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const change = (wt: string, edit: (pkg: Json, lock: Json) => void) => {
  const [pkg, lock] = ['package.json', 'package-lock.json'].map((f) => JSON.parse(readFileSync(join(wt, f), 'utf8')));
  edit(pkg, lock);
  writeFileSync(join(wt, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  writeFileSync(join(wt, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
  git(wt, 'commit', '-qam', 'job');
};
/** The ways a project of ours names another package by a file or an address: the spec, and what its lockfile holds. */
const named: [string, string, () => string, () => Record<string, object>][] = [
  // The five projects of 2026-12-30: a tarball in the repository's own folder.
  [
    'a file in the repository',
    'tiny-util',
    () => 'file:vendor/tiny-util-1.0.0.tgz',
    () => ({ 'node_modules/tiny-util': { ...tinyUtil(), resolved: 'file:vendor/tiny-util-1.0.0.tgz' } }),
  ],
  [
    'an address',
    'tiny-util',
    () => elsewhere(),
    () => ({ 'node_modules/tiny-util': { ...tinyUtil(), resolved: elsewhere() } }),
  ],
  [
    'another name',
    'unit-g',
    () => 'npm:tiny-util@1.0.0',
    () => ({ 'node_modules/unit-g': { name: 'tiny-util', ...tinyUtil() } }),
  ],
];
const tinyUtil = () => ({ ...entry('tiny-util', '1.0.0')['node_modules/tiny-util']!, hasInstallScript: true });
// Another host than the registry's.
const elsewhere = () => `${registry.replace('127.0.0.1', 'localhost')}/elsewhere/tiny-util/-/tiny-util-1.0.0.tgz`;
const VENDORED = 'vendor/tiny-util-1.0.0.tgz';
const withNamed = (
  spec: string,
  name: string,
  locked: Record<string, object>,
  files: Record<string, Buffer> = { [VENDORED]: tarball('tiny-util', '1.0.0') },
) =>
  jobRepo(
    { dependencies: { [name]: spec } },
    lockOf('sample', locked, { hasInstallScript: true, dependencies: { [name]: spec } }),
    files,
  );
const known = () =>
  knownPackages([lockOf('other', { ...entry('tiny-util', '1.0.0'), ...entry('tiny-date', '1.2.3') })]);
const request = { name: 'tiny-date', version: '1.2.3', dev: false, why: 'new parts' };
const input = (r: { repo: string }, w: { wt: string; branch: string }): InstallInput => ({
  repoPath: r.repo,
  worktreePath: w.wt,
  branch: w.branch,
  baseBranch: 'main',
  request,
  gate: (p) => gatePackage(p, known(), []),
  registry,
  ...own(),
});
const dry = (...at: Parameters<typeof input>) => installApprovedPackage({ ...input(...at), dryRun: true });
const install = (...at: Parameters<typeof input>) => installApprovedPackage(input(...at));

describe('B-651-T01 a look before the card', { skip }, () => {
  for (const [how, name, spec, locked] of named)
    it(`installs another package beside one named by ${how}, unchanged`, async () => {
      const r = withNamed(spec(), name, locked());
      const w = worktree(r.repo, r.root);
      const looked = await dry(r, w);
      assert.ok(looked.ok, JSON.stringify(looked));
      const { brings, ...rest } = looked;
      assert.deepEqual(rest, { ok: true, commit: '', integrity: integrity.get('tiny-date@1.2.3') });
      // Under another name it is no tiny-util for tiny-date, which brings its own.
      assert.deepEqual(
        brings?.map((b) => b.path),
        name === 'unit-g' ? ['node_modules/tiny-util'] : undefined,
      );
      assert.equal(git(r.repo, 'rev-list', '--count', `main..${w.branch}`), '0', 'a look writes nothing');
      const out = await install(r, w);
      assert.equal(out.ok, true, JSON.stringify(out));
      noMarkers();
      const now = JSON.parse(git(r.repo, 'show', `${w.branch}:package.json`));
      assert.deepEqual(now.dependencies, { [name]: spec(), 'tiny-date': '1.2.3' });
    });

  it('says before the card that a file of the repository is not the one its lockfile names, or is gone', async () => {
    const [, name, spec, locked] = named[0]!;
    const other: Record<string, Buffer> = { [VENDORED]: tarball('tiny-util', '2.0.0') };
    for (const files of [other, {}]) {
      const r = withNamed(spec(), name, locked(), files);
      requests.length = 0;
      const out = await dry(r, worktree(r.repo, r.root));
      assert.match(JSON.stringify(out), /vendor\/tiny-util-1\.0\.0\.tgz/);
      assert.equal(out.ok, false);
      assert.deepEqual(requests, [], 'npm did not run');
    }
  });

  it('says before the card that what the project already uses cannot be fetched', async () => {
    const gone = elsewhere().replace('tiny-util-1.0.0', 'gone');
    const r = withNamed(gone, 'tiny-util', { 'node_modules/tiny-util': { ...tinyUtil(), resolved: gone } });
    const out = await dry(r, worktree(r.repo, r.root));
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.match(JSON.stringify(out), /already uses/);
  });

  it('refuses one named by a Git address, a folder or without a checksum, also unchanged', async () => {
    const at = `git+https://example.invalid/unit-f.git#${'b'.repeat(40)}`;
    const byGit = withNamed(at, 'unit-f', { 'node_modules/unit-f': { version: '1.0.0', resolved: at } });
    const byFolder = withNamed('file:../unit-a', 'unit-a', {
      'node_modules/unit-a': { resolved: '../unit-a', link: true },
      '../unit-a': { name: 'unit-a', version: '1.0.0' },
    });
    const { integrity: _, ...bare } = tinyUtil();
    const unsigned = withNamed(elsewhere(), 'tiny-util', {
      'node_modules/tiny-util': { ...bare, resolved: elsewhere() },
    });
    requests.length = 0;
    for (const r of [byGit, byFolder])
      assert.match(JSON.stringify(await dry(r, worktree(r.repo, r.root))), /registry version/);
    assert.match(JSON.stringify(await dry(unsigned, worktree(unsigned.repo, unsigned.root))), /sha512/);
    assert.deepEqual(requests, [], 'npm did not run');
  });

  it('reads what a package of the registry needs from the registry alone', async () => {
    const file = join(temp('nerv-f228-file-'), 'tiny-util-1.0.0.tgz');
    writeFileSync(file, tarball('tiny-util', '1.0.0'));
    addPackage('by-address', '1.0.0', { 'tiny-util': elsewhere() });
    addPackage('by-file', '1.0.0', { 'tiny-util': `file:${file}` });
    const r = jobRepo();
    const w = worktree(r.repo, r.root);
    for (const name of ['by-address', 'by-file']) {
      requests.length = 0;
      const out = await installApprovedPackage({
        ...input(r, w),
        request: { ...request, name, version: '1.0.0' },
        dryRun: true,
      });
      assert.equal(out.ok, false);
      assert.match(JSON.stringify(out), /npm could not resolve/, `${name}: npm itself stops it`);
      assert.deepEqual(
        requests.filter((path) => path !== `/${name}`),
        [],
        `${name}: nothing else was asked for`,
      );
    }
  });

  it('still refuses one named by an address that the job added or changed', async () => {
    const spec = 'https://example.invalid/unit-c.tgz';
    const r = withNamed(spec, 'unit-c', {
      'node_modules/unit-c': { version: '1.0.0', resolved: spec, integrity: 'sha512-' + 'a'.repeat(86) + '==' },
    });
    const edits = [
      (pkg: Json) => (pkg.dependencies['unit-c'] = 'https://example.invalid/other.tgz'),
      (pkg: Json) => (pkg.dependencies['unit-h'] = 'file:../unit-h'),
    ];
    for (const [i, edit] of edits.entries()) {
      const w = worktree(r.repo, r.root, `f-0a0a0${i}`);
      change(w.wt, edit);
      git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
      requests.length = 0;
      assert.match(JSON.stringify(await install(r, w)), /registry version/);
      assert.deepEqual(requests, []);
    }
    // The same address with another checksum in the lockfile.
    const w = worktree(r.repo, r.root, 'f-0c0c0c');
    change(w.wt, (_pkg, lock) => (lock.packages['node_modules/unit-c'].integrity = 'sha512-' + 'c'.repeat(86) + '=='));
    git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
    assert.match(JSON.stringify(await install(r, w)), /does not come from/);
  });

  // B-651-T06: the card names what comes along, so one yes covers it.
  it('finds what a package brings, for the card to name, and what nobody approved among it', async () => {
    const r = jobRepo();
    const w = worktree(r.repo, r.root);
    const look = (name: string, version: string) =>
      lookBeforeCard((o) => installApprovedPackage({ ...o, ...own(), registry }), {
        repo: { localPath: r.repo, defaultBranch: 'main' },
        res: { worktreePath: w.wt, branch: w.branch },
        pkg: { name, version, dev: false, why: 'new parts' },
        replaces: undefined,
        gate: (p) => gatePackage(p, known(), []),
        signal: new AbortController().signal,
        dataDir: undefined,
      });
    const brings = async (name: string) => {
      const out = await look(name, '1.0.0');
      assert.ok(out.ok, JSON.stringify(out));
      return out.brings?.map((b) => [`${b.name}@${b.version}`, b.known]);
    };
    assert.deepEqual(await brings('newcomer'), [
      ['stranger@1.0.0', false],
      ['tiny-util@1.0.0', true],
    ]);
    assert.deepEqual(await brings('stranger'), [['tiny-util@1.0.0', true]]);
    assert.match(JSON.stringify(await look('stranger', '9.9.9')), /could not resolve/, 'a version that does not exist');
  });
});
