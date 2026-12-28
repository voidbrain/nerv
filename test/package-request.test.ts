import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  gatePackage,
  knownPackages,
  lockEntries,
  parsePackageRequest,
  landedFile,
  readKnownPackages,
} from '../src/package-request.ts';
import { JOB_RULES } from '../src/job-commands.ts';
import { readConfig } from '../src/config.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const lock = (packages: Record<string, object>) =>
  JSON.stringify({ name: 'x', lockfileVersion: 3, requires: true, packages: { '': { name: 'x' }, ...packages } });
const INTEGRITY = 'sha512-' + 'a'.repeat(86) + '==';
const OTHER = 'sha512-' + 'b'.repeat(86) + '==';
const reg = (name: string, v: string) => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${v}.tgz`;

describe('F-228-T03 package request', () => {
  it('reads the last request line of the agent output, with name, exact version, dev and why', () => {
    const text = [
      'I need a date library.',
      'NERV-PACKAGE-REQUEST {"name":"left-pad","version":"1.0.0","why":"old line"}',
      'NERV-PACKAGE-REQUEST {"name":"@scope/date-kit","version":"2.1.0-rc.1","dev":true,"why":"parse ISO dates"}',
    ].join('\n');
    assert.deepEqual(parsePackageRequest(text), {
      name: '@scope/date-kit',
      version: '2.1.0-rc.1',
      dev: true,
      why: 'parse ISO dates',
    });
    assert.equal(parsePackageRequest('all done, checks pass'), undefined);
  });

  it('refuses a range, a tag, a URL, a bad name, extra keys and a missing why', () => {
    const bad = [
      '{"name":"left-pad","version":"^1.0.0","why":"w"}',
      '{"name":"left-pad","version":"latest","why":"w"}',
      '{"name":"left-pad","version":"git+https://example.invalid/x.git","why":"w"}',
      '{"name":"../evil","version":"1.0.0","why":"w"}',
      '{"name":"Left-Pad","version":"1.0.0","why":"w"}',
      '{"name":"left-pad","version":"1.0.0","why":"w","registry":"http://example.invalid"}',
      '{"name":"left-pad","version":"1.0.0"}',
      '{"name":"left-pad","version":"1.0.0","why":"w","dev":"yes"}',
      'not json',
    ];
    for (const b of bad) {
      const r = parsePackageRequest(`NERV-PACKAGE-REQUEST ${b}`);
      assert.ok(r && 'error' in r, `refused: ${b}`);
    }
  });

  it('keeps the why to one short line', () => {
    const r = parsePackageRequest(
      `NERV-PACKAGE-REQUEST {"name":"a","version":"1.0.0","why":"${'x'.repeat(400)}\\u0007\\nmore"}`,
    );
    assert.ok(r && !('error' in r));
    assert.ok(r.why.length <= 200);
    assert.doesNotMatch(r.why, /[\u0000-\u001f]/);
  });

  it('tells the job how to ask, and that it must not edit package.json itself', () => {
    assert.match(JOB_RULES, /NERV-PACKAGE-REQUEST/);
    // B-640-T02
    assert.match(JOB_RULES, /package the repository does not have, or a newer version of one it has/);
    assert.match(JOB_RULES, /exact version/);
  });
});

describe('F-228-T03 the gate', () => {
  const known = knownPackages([
    lock({
      'node_modules/@voidbrain/bricks': {
        version: '0.33.0',
        resolved: reg('@voidbrain/bricks', '0.33.0'),
        integrity: INTEGRITY,
      },
      'packages/app/node_modules/tiny-date': {
        version: '1.2.3',
        resolved: reg('tiny-date', '1.2.3'),
        integrity: INTEGRITY,
      },
      'packages/app': { name: 'app', version: '0.0.0' },
      'node_modules/app': { resolved: 'packages/app', link: true },
    }),
  ]);

  it('pre-approves a package used at that exact version in another repository, nested ones too', () => {
    assert.equal(gatePackage({ name: '@voidbrain/bricks', version: '0.33.0' }, known, []).decision, 'pre-approved');
    assert.equal(gatePackage({ name: 'tiny-date', version: '1.2.3' }, known, []).decision, 'pre-approved');
    assert.equal(
      gatePackage({ name: 'tiny-date', version: '1.2.3', integrity: INTEGRITY }, known, []).decision,
      'pre-approved',
    );
  });

  it('pre-approves a package on the allowlist', () => {
    const v = gatePackage({ name: 'left-pad', version: '1.3.0' }, known, ['left-pad@1.3.0']);
    assert.equal(v.decision, 'pre-approved');
    assert.match(v.why, /allowlist/);
  });

  it('sends an unknown package to the owner', () => {
    const v = gatePackage({ name: 'left-pad', version: '1.3.0' }, known, ['left-pad@1.2.0']);
    assert.equal(v.decision, 'owner');
    assert.match(v.why, /not used/);
  });

  it('sends a changed version to the owner, naming the version in use', () => {
    const v = gatePackage({ name: '@voidbrain/bricks', version: '0.34.0' }, known, []);
    assert.equal(v.decision, 'owner');
    assert.match(v.why, /0\.33\.0/);
  });

  it('refuses a known name and version whose integrity differs from the one in use', () => {
    const v = gatePackage({ name: 'tiny-date', version: '1.2.3', integrity: OTHER }, known, []);
    assert.equal(v.decision, 'refused');
    assert.match(v.why, /integrity/);
  });

  it('counts nothing from an unreadable lockfile, so its packages go to the owner', () => {
    assert.throws(() => lockEntries('{"lockfileVersion":1,"dependencies":{}}'), /lockfile/);
    assert.throws(() => lockEntries('not json'), /lockfile/);
    const k = knownPackages(['not json', lock({})]);
    assert.equal(gatePackage({ name: 'tiny-date', version: '1.2.3' }, k, []).decision, 'owner');
  });

  it("reads the other repositories' lockfiles from their default branch, never the job's own repository", async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-known-'));
    dirs.push(root);
    const mk = (id: string, text: string | undefined, dirty?: string) => {
      const repo = join(root, id);
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      if (text !== undefined) writeFileSync(join(repo, 'package-lock.json'), text);
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      const bare = join(root, `${id}.git`);
      execFileSync('git', ['init', '-q', '--bare', bare]);
      execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', bare]);
      execFileSync('git', ['-C', repo, 'push', '-q', 'origin', 'main']);
      // An uncommitted lockfile in the owner's checkout is not what the default branch uses.
      if (dirty) writeFileSync(join(repo, 'package-lock.json'), dirty);
      return { id, localPath: repo, defaultBranch: 'main' };
    };
    const entry = (v: string) => ({
      'node_modules/tiny-date': { version: v, resolved: reg('tiny-date', v), integrity: INTEGRITY },
    });
    const repos = [
      mk('job', lock(entry('9.9.9'))),
      mk('other', lock(entry('1.2.3')), lock(entry('5.5.5'))),
      mk('nolock', undefined),
      mk('moved', lock(entry('7.7.7'))),
    ];
    // A job could move a checkout's local main (its refs are in the Git folder it writes): only what origin has counts.
    const moved = repos[3]!.localPath;
    writeFileSync(join(moved, 'package-lock.json'), lock(entry('6.6.6')));
    execFileSync('git', [
      '-C',
      moved,
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'user.name=t',
      'commit',
      '-qam',
      'm',
    ]);
    const k = await readKnownPackages(repos, 'job');
    assert.equal(gatePackage({ name: 'tiny-date', version: '1.2.3' }, k, []).decision, 'pre-approved');
    assert.equal(gatePackage({ name: 'tiny-date', version: '7.7.7' }, k, []).decision, 'pre-approved');
    assert.equal(gatePackage({ name: 'tiny-date', version: '9.9.9' }, k, []).decision, 'owner');
    assert.equal(gatePackage({ name: 'tiny-date', version: '5.5.5' }, k, []).decision, 'owner');
    assert.equal(gatePackage({ name: 'tiny-date', version: '6.6.6' }, k, []).decision, 'owner');
  });

  it('fetches origin first, so a stale checkout still counts; a failed fetch counts nothing (owner 2026-12-14: "fetch first")', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-known-fetch-'));
    dirs.push(root);
    const g = (repo: string, ...a: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], {
        encoding: 'utf8',
      }).trim();
    const entry = {
      'node_modules/tiny-date': { version: '1.2.3', resolved: reg('tiny-date', '1.2.3'), integrity: INTEGRITY },
    };
    const bare = join(root, 'other.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const pusher = join(root, 'pusher');
    execFileSync('git', ['init', '-q', '-b', 'main', pusher]);
    writeFileSync(join(pusher, 'package-lock.json'), lock({}));
    g(pusher, 'add', '.');
    g(pusher, 'commit', '-qm', 'a');
    g(pusher, 'remote', 'add', 'origin', bare);
    g(pusher, 'push', '-q', 'origin', 'main');
    const checkout = join(root, 'other');
    execFileSync('git', ['clone', '-q', bare, checkout]);
    // Origin moves on; the owner's checkout has not fetched it.
    writeFileSync(join(pusher, 'package-lock.json'), lock(entry));
    g(pusher, 'commit', '-qam', 'b');
    g(pusher, 'push', '-q', 'origin', 'main');
    const repos = [{ id: 'other', localPath: checkout, defaultBranch: 'main' }];
    assert.equal(
      gatePackage({ name: 'tiny-date', version: '1.2.3' }, await readKnownPackages(repos, 'job'), []).decision,
      'pre-approved',
    );
    // An origin that cannot be fetched: nothing known from it, so the owner decides.
    const broken = join(root, 'broken');
    execFileSync('git', ['clone', '-q', bare, broken]);
    g(broken, 'remote', 'set-url', 'origin', join(root, 'missing.git'));
    const k = await readKnownPackages([{ id: 'broken', localPath: broken, defaultBranch: 'main' }], 'job');
    assert.equal(gatePackage({ name: 'tiny-date', version: '1.2.3' }, k, []).decision, 'owner');
  });

  it('reads nothing from a landed file whose object does not match its name', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-known-swap-'));
    dirs.push(root);
    const repo = join(root, 'r');
    const bare = join(root, 'r.git');
    const g = (...a: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], {
        encoding: 'utf8',
      }).trim();
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'package-lock.json'), lock({}));
    g('add', '.');
    g('commit', '-qm', 'a');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    g('remote', 'add', 'origin', bare);
    g('push', '-q', 'origin', 'main');
    assert.equal(await landedFile(repo, 'main', 'package-lock.json'), lock({}));
    // Swap the loose blob's file for another object's (what a job with write access to objects/ could do).
    const blob = g('rev-parse', 'main:package-lock.json');
    writeFileSync(join(repo, 'evil.json'), lock({ 'node_modules/evil': { version: '1.0.0' } }));
    const evil = g('hash-object', '-w', 'evil.json');
    const path = (h: string) => join(repo, '.git', 'objects', h.slice(0, 2), h.slice(2));
    rmSync(path(blob), { force: true });
    writeFileSync(path(blob), readFileSync(path(evil)));
    assert.equal(await landedFile(repo, 'main', 'package-lock.json'), undefined);
  });
});

describe('F-228-T03 config codingPackages', () => {
  it('takes npm packages at an exact version and refuses ranges, tags and other shapes', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-packages-config-'));
    dirs.push(home);
    const base = {
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      models: { local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' } },
      base: { id: 'NERV-01', name: 'NERV-01' },
    };
    const write = (codingPackages: unknown) =>
      writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, codingPackages }));
    write(['left-pad@1.3.0', '@scope/kit@2.0.0-rc.1']);
    assert.deepEqual(readConfig(home).codingPackages, ['left-pad@1.3.0', '@scope/kit@2.0.0-rc.1']);
    for (const bad of [['left-pad@^1.3.0'], ['left-pad'], ['left-pad@latest'], 'left-pad@1.3.0', [1]]) {
      write(bad);
      assert.throws(() => readConfig(home), /codingPackages/, JSON.stringify(bad));
    }
  });
});
