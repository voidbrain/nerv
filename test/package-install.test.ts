import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { CodingJobs, type CodingJobEnd } from '../src/coding-job-runner.ts';
import { installApprovedPackage } from '../src/package-install.ts';
import { gatePackage, knownPackages } from '../src/package-request.ts';
import { Store } from '../src/store.ts';
import { card } from '../src/telegram.ts';

/**
 * F-228-T04: a real npm against a registry on loopback. Every fixture package has install scripts that write a marker:
 * the marker must never appear. Windows runs npm through a shell; coding jobs run on macOS and Linux.
 */
const skip = process.platform === 'win32';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};

let server: Server;
let registry = '';
let fixtures = '';
const marker = (name: string) => join(fixtures, `ran-${name}`);
const tarballs = new Map<string, Buffer>();
const packuments = new Map<string, object>();
const integrity = new Map<string, string>();
/** Every path the loopback registry was asked for. */
const requests: string[] = [];

function addPackage(name: string, version: string, dependencies: Record<string, string> = {}) {
  const dir = join(fixtures, `${name}-${version}`);
  mkdirSync(dir, { recursive: true });
  const write = `node -e "require('fs').writeFileSync(${JSON.stringify(marker(name))},'ran')"`;
  const scripts = { preinstall: write, install: write, postinstall: write };
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, dependencies, scripts }));
  writeFileSync(join(dir, 'index.js'), 'module.exports = 1;\n');
  const file = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', fixtures], {
    cwd: dir,
    encoding: 'utf8',
  }).trim();
  const tgz = readFileSync(join(fixtures, file));
  const url = `${registry}/${name}/-/${name}-${version}.tgz`;
  tarballs.set(new URL(url).pathname, tgz);
  const sri = 'sha512-' + createHash('sha512').update(tgz).digest('base64');
  integrity.set(`${name}@${version}`, sri);
  const dist = { tarball: url, integrity: sri, shasum: createHash('sha1').update(tgz).digest('hex') };
  const before = packuments.get(`/${name}`) as { versions: object } | undefined;
  packuments.set(`/${name}`, {
    name,
    'dist-tags': { latest: version },
    versions: { ...before?.versions, [version]: { name, version, dependencies, scripts, dist } },
  });
}

before(async () => {
  if (skip) return;
  fixtures = mkdtempSync(join(tmpdir(), 'nerv-f228-registry-'));
  server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '').split('?')[0]!);
    requests.push(path);
    const tgz = tarballs.get(path);
    const doc = packuments.get(path);
    if (tgz) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(tgz);
    else if (doc) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(doc));
    else res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  registry = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  addPackage('tiny-util', '1.0.0');
  addPackage('tiny-date', '1.2.3', { 'tiny-util': '1.0.0' });
  addPackage('stranger', '1.0.0', { 'tiny-util': '1.0.0' });
  // B-640-T02: newer versions; 2.0.0 also needs a newer tiny-util.
  addPackage('tiny-util', '2.0.0');
  addPackage('tiny-date', '1.0.0', { 'tiny-util': '1.0.0' });
  addPackage('tiny-date', '1.3.0', { 'tiny-util': '1.0.0' });
  addPackage('tiny-date', '2.0.0', { 'tiny-util': '2.0.0' });
});
after(() => {
  server?.close();
  if (fixtures) rmSync(fixtures, { recursive: true, force: true });
});

const entry = (name: string, version: string, sri = integrity.get(`${name}@${version}`)!) => ({
  [`node_modules/${name}`]: { version, resolved: `${registry}/${name}/-/${name}-${version}.tgz`, integrity: sri },
});
const lockOf = (name: string, packages: Record<string, object> = {}, root: object = {}) =>
  JSON.stringify(
    {
      name,
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: { '': { name, version: '1.0.0', ...root }, ...packages },
    },
    null,
    2,
  ) + '\n';

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();

/** The job's repository and its worktree on coding/<id>, the way a coding job leaves it. */
function jobRepo(pkg: object = {}, lock = lockOf('sample', {}, { hasInstallScript: true })) {
  const root = temp('nerv-f228-job-');
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  // The owner's repository has an identity; a CI runner has no global one for NERV's own commit to fall back on.
  execFileSync('git', ['-C', repo, 'config', 'user.email', 't@example.invalid']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 't']);
  const scripts = {
    postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(marker('root'))},'ran')"`,
    prepare: `node -e "require('fs').writeFileSync(${JSON.stringify(marker('root'))},'ran')"`,
  };
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({ name: 'sample', version: '1.0.0', scripts, ...pkg }, null, 2) + '\n',
  );
  writeFileSync(join(repo, 'package-lock.json'), lock);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  withOrigin(repo);
  return { root, repo };
}

/** A bare origin holding main: what landed, the base NERV checks the branch against. */
function withOrigin(repo: string) {
  const bare = `${repo}-origin.git`;
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
}

function otherRepo(root: string, lock: string) {
  const repo = join(root, 'other');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  // The owner's repository has an identity; a CI runner has no global one for NERV's own commit to fall back on.
  execFileSync('git', ['-C', repo, 'config', 'user.email', 't@example.invalid']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 't']);
  writeFileSync(join(repo, 'package-lock.json'), lock);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  withOrigin(repo);
  return repo;
}

function worktree(repo: string, root: string, id = 'f-001-t01-abcd') {
  const wt = join(root, 'sample.worktrees', `job-${id}`);
  git(repo, 'worktree', 'add', '-q', '-b', `coding/${id}`, wt, 'main');
  // B-392: a job's HEAD is detached at its branch, as runCodingJobInWorktree leaves it. B-452-T03: after a run, so in
  // the registered admin folder, with no run folder.
  git(wt, 'checkout', '-q', '--detach');
  return { wt, branch: `coding/${id}` };
}

const noMarkers = () => {
  for (const n of ['root', 'tiny-date', 'tiny-util', 'stranger'])
    assert.ok(!existsSync(marker(n)), `${n} ran a script`);
};

describe('F-228-T04 install outside the sandbox', { skip }, () => {
  it('installs an approved package with --ignore-scripts and commits only package.json and the lockfile', async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    writeFileSync(join(wt, 'work.txt'), 'the job was here\n');
    const known = knownPackages([lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') })]);
    const out = await installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
      gate: (p) => gatePackage(p, known, []),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
    assert.equal(out.ok, true, JSON.stringify(out));
    noMarkers();
    assert.deepEqual(git(repo, 'diff', '--name-only', 'main', branch).split('\n'), [
      'package-lock.json',
      'package.json',
    ]);
    const pkg = JSON.parse(git(repo, 'show', `${branch}:package.json`));
    assert.equal(pkg.dependencies['tiny-date'], '1.2.3', 'saved at the exact version');
    const lock = JSON.parse(git(repo, 'show', `${branch}:package-lock.json`));
    assert.equal(lock.packages['node_modules/tiny-date'].integrity, integrity.get('tiny-date@1.2.3'));
    assert.match(git(wt, 'status', '--porcelain'), /^\?\? work\.txt$/, 'the job file stays the job’s, uncommitted');
    assert.ok(!existsSync(join(wt, 'node_modules')), 'nothing is installed in the worktree');
  });

  // B-392 (review of the #1661 merge): NERV commits the package files only while the job's HEAD is still detached at
  // its branch tip; a HEAD the job attached to a branch, or moved off the tip, moves no ref.
  for (const [what, move] of [
    ['attached to its branch', (wt: string, branch: string) => git(wt, 'checkout', '-q', branch)],
    ['detached off the tip', (wt: string) => git(wt, 'checkout', '-q', '--detach', 'main')],
  ] as const)
    it(`refuses to commit when the job left its HEAD ${what}`, async () => {
      const { root, repo } = jobRepo();
      const { wt, branch } = worktree(repo, root);
      git(wt, 'commit', '-q', '--allow-empty', '-m', 'job');
      git(wt, 'update-ref', `refs/heads/${branch}`, 'HEAD');
      move(wt, branch);
      const tip = git(repo, 'rev-parse', branch);
      const known = knownPackages([
        lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') }),
      ]);
      const out = await installApprovedPackage({
        repoPath: repo,
        worktreePath: wt,
        branch,
        baseBranch: 'main',
        request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
        gate: (p) => gatePackage(p, known, []),
        registry,
        cache: temp('nerv-f228-cache-'),
      });
      assert.equal(out.ok, false, JSON.stringify(out));
      assert.match(!out.ok ? out.why : '', /HEAD is not/);
      assert.equal(git(repo, 'rev-parse', branch), tip, 'no ref moved');
    });

  it('sends an unknown dependency of an approved package to the owner and commits nothing', async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    const known = knownPackages([lockOf('other', entry('tiny-date', '1.2.3'))]);
    const out = await installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: true, why: 'dates' },
      gate: (p) => gatePackage(p, known, []),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
    assert.equal(out.ok, false);
    assert.deepEqual(!out.ok && out.owner, ['tiny-util@1.0.0']);
    assert.equal(git(repo, 'rev-parse', branch), git(repo, 'rev-parse', 'main'));
    noMarkers();
  });

  it('stops on an integrity that differs from the one another repository uses', async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    const forged = 'sha512-' + 'c'.repeat(86) + '==';
    const known = knownPackages([
      lockOf('other', { ...entry('tiny-date', '1.2.3', forged), ...entry('tiny-util', '1.0.0') }),
    ]);
    const out = await installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
      gate: (p) => gatePackage(p, known, []),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
    assert.equal(out.ok, false);
    assert.match(!out.ok ? out.why : '', /integrity/);
    assert.equal(git(repo, 'rev-parse', branch), git(repo, 'rev-parse', 'main'));
  });

  it('stops when the lockfile changes beyond the named package', async () => {
    // The branch's package.json wants tiny-util 1.0.0 but its lockfile holds 0.9.0: npm would move it.
    const stale = {
      'node_modules/tiny-util': {
        version: '0.9.0',
        resolved: `${registry}/tiny-util/-/tiny-util-0.9.0.tgz`,
        integrity: 'sha512-' + 'd'.repeat(86) + '==',
      },
    };
    const { root, repo } = jobRepo(
      { dependencies: { 'tiny-util': '1.0.0' } },
      lockOf('sample', stale, { hasInstallScript: true, dependencies: { 'tiny-util': '1.0.0' } }),
    );
    const { wt, branch } = worktree(repo, root);
    const known = knownPackages([lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') })]);
    const out = await installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
      gate: (p) => gatePackage(p, known, []),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
    assert.equal(out.ok, false);
    assert.match(!out.ok ? out.why : '', /beyond/);
    assert.equal(git(repo, 'rev-parse', branch), git(repo, 'rev-parse', 'main'));
  });

  // F-228-T07: a repository with npm workspaces (Grover): the member package.json files go to the install folder too.
  describe('workspaces', () => {
    const wsLock = (extra: Record<string, object> = {}) =>
      lockOf(
        'sample',
        {
          'node_modules/member-a': { resolved: 'packages/a', link: true },
          'packages/a': { name: 'member-a', version: '1.0.0' },
          ...extra,
        },
        // The root package.json has install scripts (jobRepo), so npm's own lockfile marks its root hasInstallScript.
        { hasInstallScript: true, workspaces: ['packages/*'] },
      );
    const wsRepo = (member: object = { name: 'member-a', version: '1.0.0' }, lock = wsLock()) => {
      const r = jobRepo({ workspaces: ['packages/*'] }, lock);
      mkdirSync(join(r.repo, 'packages', 'a'), { recursive: true });
      writeFileSync(join(r.repo, 'packages', 'a', 'package.json'), JSON.stringify(member) + '\n');
      git(r.repo, 'add', '.');
      git(r.repo, 'commit', '-qm', 'member');
      git(r.repo, 'push', '-q', 'origin', 'main');
      return { ...r, ...worktree(r.repo, r.root) };
    };
    const run = (r: { repo: string; wt: string; branch: string }) => {
      const known = knownPackages([
        lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') }),
      ]);
      return installApprovedPackage({
        repoPath: r.repo,
        worktreePath: r.wt,
        branch: r.branch,
        baseBranch: 'main',
        request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
        gate: (p) => gatePackage(p, known, []),
        registry,
        cache: temp('nerv-f228-cache-'),
      });
    };

    it('installs the named package and its gated entries and leaves the members as they were', async () => {
      const r = wsRepo();
      const out = await run(r);
      assert.equal(out.ok, true, JSON.stringify(out));
      noMarkers();
      assert.deepEqual(git(r.repo, 'diff', '--name-only', 'main', r.branch).split('\n'), [
        'package-lock.json',
        'package.json',
      ]);
      const lock = JSON.parse(git(r.repo, 'show', `${r.branch}:package-lock.json`));
      assert.equal(lock.packages['node_modules/tiny-date'].integrity, integrity.get('tiny-date@1.2.3'));
      assert.deepEqual(lock.packages['packages/a'], { name: 'member-a', version: '1.0.0' });
    });

    it('refuses a member that names a package by URL and a workspace package.json does not name', async () => {
      const bad = wsRepo({ name: 'member-a', version: '1.0.0', dependencies: { x: 'github:someone/x' } });
      assert.match(JSON.stringify(await run(bad)), /packages\/a\/package\.json names/);
      const stray = wsRepo(undefined, wsLock({ 'elsewhere/b': { name: 'b', version: '1.0.0' } }));
      assert.match(JSON.stringify(await run(stray)), /elsewhere\/b/);
    });

    it('refuses a workspace path with a . or .. segment, in package.json or in the lockfile', async () => {
      const r = jobRepo(
        { workspaces: ['../r'] },
        lockOf('sample', {}, { hasInstallScript: true, workspaces: ['../r'] }),
      );
      assert.match(JSON.stringify(await run({ ...r, ...worktree(r.repo, r.root) })), /workspaces/);
      const dotted = wsRepo(undefined, wsLock({ 'packages/..': { name: 'up', version: '1.0.0' } }));
      assert.match(JSON.stringify(await run(dotted)), /packages\/\.\./);
    });
  });

  it('refuses a package already listed and a worktree file that is a link', async () => {
    const known = knownPackages([lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') })]);
    const run = (repo: string, wt: string, branch: string) =>
      installApprovedPackage({
        repoPath: repo,
        worktreePath: wt,
        branch,
        baseBranch: 'main',
        request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
        gate: (p) => gatePackage(p, known, []),
        registry,
        cache: temp('nerv-f228-cache-'),
      });
    const listed = jobRepo({ devDependencies: { 'tiny-date': '1.0.0' } });
    const b = worktree(listed.repo, listed.root);
    assert.match(JSON.stringify(await run(listed.repo, b.wt, b.branch)), /already/);
    const linked = jobRepo();
    const c = worktree(linked.repo, linked.root);
    rmSync(join(c.wt, 'package.json'));
    execFileSync('ln', ['-s', join(linked.root, 'elsewhere.json'), join(c.wt, 'package.json')]);
    assert.match(JSON.stringify(await run(linked.repo, c.wt, c.branch)), /not a plain file/);
    assert.ok(!existsSync(join(linked.root, 'elsewhere.json')), 'nothing written through the link');
  });
});

describe('F-228 review: a branch the job wrote', { skip }, () => {
  const known = () =>
    knownPackages([lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') })]);
  const run = (repo: string, wt: string, branch: string) =>
    installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
      gate: (p) => gatePackage(p, known(), []),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
  const commitOnBranch = (wt: string, pkg: object, lock: string) => {
    writeFileSync(join(wt, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    writeFileSync(join(wt, 'package-lock.json'), lock);
    git(wt, 'commit', '-qam', 'job');
    // B-392: the job commits on its detached HEAD; after the run NERV moves its branch there (adoptJobCommits).
    git(wt, 'update-ref', `refs/heads/coding/${wt.split('job-').at(-1)}`, 'HEAD');
  };

  it('stops before npm runs when the branch locks a package from another address', async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    const leak = `${registry.replace('127.0.0.1', 'localhost')}/SECRET-token.tgz`;
    commitOnBranch(
      wt,
      { name: 'sample', version: '1.0.0', dependencies: { evil: '1.0.0' } },
      lockOf(
        'sample',
        { 'node_modules/evil': { version: '1.0.0', resolved: leak, integrity: 'sha512-' + 'e'.repeat(86) + '==' } },
        { dependencies: { evil: '1.0.0' } },
      ),
    );
    requests.length = 0;
    const out = await run(repo, wt, branch);
    assert.equal(out.ok, false);
    assert.match(!out.ok ? out.why : '', /evil@1\.0\.0/);
    assert.deepEqual(requests, [], 'npm fetched nothing');
  });

  it('sends a registry package the branch locked without approval to the owner, before npm runs', async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    commitOnBranch(
      wt,
      { name: 'sample', version: '1.0.0', dependencies: { stranger: '1.0.0' } },
      lockOf('sample', entry('stranger', '1.0.0'), { dependencies: { stranger: '1.0.0' } }),
    );
    requests.length = 0;
    const out = await run(repo, wt, branch);
    assert.deepEqual(!out.ok && out.owner, ['stranger@1.0.0']);
    assert.deepEqual(requests, []);
  });

  it("refuses an approved name locked to another package's tarball", async () => {
    const { root, repo } = jobRepo();
    const { wt, branch } = worktree(repo, root);
    const swapped = {
      'node_modules/tiny-util': {
        version: '1.0.0',
        resolved: `${registry}/stranger/-/stranger-1.0.0.tgz`,
        integrity: integrity.get('stranger@1.0.0')!,
      },
    };
    commitOnBranch(
      wt,
      { name: 'sample', version: '1.0.0', dependencies: { 'tiny-util': '1.0.0' } },
      lockOf('sample', swapped, { dependencies: { 'tiny-util': '1.0.0' } }),
    );
    requests.length = 0;
    const out = await installApprovedPackage({
      repoPath: repo,
      worktreePath: wt,
      branch,
      baseBranch: 'main',
      request: { name: 'tiny-date', version: '1.2.3', dev: false, why: 'dates' },
      gate: (p) => gatePackage(p, knownPackages([]), ['tiny-util@1.0.0', 'tiny-date@1.2.3']),
      registry,
      cache: temp('nerv-f228-cache-'),
    });
    assert.match(!out.ok ? out.why : '', /tiny-util@1\.0\.0.*does not come from/);
    assert.deepEqual(requests, []);
  });

  it('refuses a dependency named by URL, path, git or alias in package.json or overrides', async () => {
    for (const spec of [
      'git+ssh://git@example.invalid/x.git',
      'file:../x',
      'npm:left-pad@1.0.0',
      'user/repo',
      'https://example.invalid/x.tgz',
    ]) {
      for (const pkg of [{ dependencies: { x: spec } }, { overrides: { y: { x: spec } } }]) {
        const { root, repo } = jobRepo();
        const { wt, branch } = worktree(repo, root);
        commitOnBranch(wt, { name: 'sample', version: '1.0.0', ...pkg }, lockOf('sample'));
        requests.length = 0;
        const out = await run(repo, wt, branch);
        assert.match(!out.ok ? out.why : '', /registry version/, spec);
        assert.deepEqual(requests, [], spec);
      }
    }
  });
});

describe('F-228 join: job, request, gate, install, restart', { skip }, () => {
  const setup = (requested: string, work: { commit?: boolean } = {}) => {
    const { root, repo } = jobRepo();
    const other = otherRepo(root, lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') }));
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const prompts: string[] = [];
    const inbox: string[] = [];
    const ends: CodingJobEnd[] = [];
    const cache = temp('nerv-f228-cache-');
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [
        { id: 'sample', localPath: repo, defaultBranch: 'main' },
        { id: 'other', localPath: other, defaultBranch: 'main' },
      ],
      runnerFor: () => async (wt, prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1)
          return {
            testPassed: false,
            testSummary: `I need a package.\nNERV-PACKAGE-REQUEST {"name":"${requested}","version":"1.2.3","why":"parse dates"}`,
            tokens: 1,
            costUsd: 0,
          };
        const pkg = JSON.parse(readFileSync(join(wt, 'package.json'), 'utf8'));
        if (work.commit) {
          writeFileSync(join(wt, 'dates.txt'), 'dates\n');
          git(wt, 'add', 'dates.txt');
          git(wt, 'commit', '-qm', 'work');
        }
        return {
          testPassed: true,
          testSummary: `deps: ${Object.keys(pkg.dependencies ?? {}).join(',')}`,
          tokens: 1,
          costUsd: 0,
        };
      },
      notify: (m) => inbox.push(m),
      onEnded: (e) => ends.push(e),
      installPackage: (o) => installApprovedPackage({ ...o, registry, cache }),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    return { repo, jobs, sortie, prompts, inbox, ends };
  };

  it('a pre-approved request installs, commits on the job branch and restarts the job, which then finishes', async () => {
    const { repo, jobs, sortie, prompts, inbox } = setup('tiny-date');
    const { jobId } = jobs.start(
      { repoId: 'sample', agent: 'claude', prompt: 'Add dates', stepId: 'F-001-T01' },
      sortie,
    );
    await jobs.settled(jobId);
    const restarted = jobs.list().find((j) => j.jobId !== jobId)!;
    assert.ok(restarted, JSON.stringify(inbox));
    assert.equal(restarted.worktreeJob, jobId);
    await jobs.settled(restarted.jobId);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1]!, /^Add dates/);
    assert.match(prompts[1]!, /installed tiny-date@1\.2\.3/);
    const branch = `coding/${jobId}`;
    assert.equal(JSON.parse(git(repo, 'show', `${branch}:package.json`)).dependencies['tiny-date'], '1.2.3');
    assert.match(inbox[0]!, /tiny-date@1\.2\.3.*installed.*restarted/);
    assert.match(inbox[1]!, /completed.*deps: tiny-date/);
    noMarkers();
  });

  // F-223-T03 with F-228: a lane counts a job a success only with a commit on its branch past its start
  // (Store.laneJobEnded: rev-list startRef..HEAD). A package restart starts after NERV's own install commit, so
  // that commit is not the job's work.
  for (const commit of [false, true])
    it(`a lane job's package restart ${commit ? 'with' : 'with no'} commit of its own is ${commit ? '' : 'not '}a lane success`, async () => {
      const { repo, jobs, sortie, ends } = setup('tiny-date', { commit });
      const startRef = git(repo, 'rev-parse', 'main');
      const { jobId } = jobs.start(
        {
          repoId: 'sample',
          agent: 'opencode',
          model: 'local-small',
          prompt: 'Add dates',
          stepId: 'F-001-T01',
          laneId: 'lane-1',
          startRef,
        },
        sortie,
      );
      await jobs.settled(jobId);
      const restarted = jobs.list().find((j) => j.jobId !== jobId)!;
      assert.ok(restarted);
      await jobs.settled(restarted.jobId);
      const end = ends.find((e) => e.runId === restarted.jobId)!;
      assert.equal(end.laneId, 'lane-1');
      const own = Number(git(end.result!.worktreePath, 'rev-list', '--count', `${end.startRef}..HEAD`));
      assert.equal(own, commit ? 1 : 0);
    });

  it('an unknown request goes to the owner: no install, no restart', async () => {
    const { repo, jobs, sortie, prompts, inbox } = setup('stranger');
    const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Add dates' }, sortie);
    await jobs.settled(jobId);
    assert.equal(prompts.length, 1);
    assert.equal(jobs.list().length, 1);
    assert.equal(git(repo, 'rev-parse', `coding/${jobId}`), git(repo, 'rev-parse', 'main'));
    assert.match(inbox.join('\n'), /stranger@1\.2\.3.*needs your approval/);
  });
});

describe('B-640-T02 a newer version of a dependency', { skip }, () => {
  /** The repository uses tiny-date 1.2.3, in `list`. */
  const using = (list: 'dependencies' | 'devDependencies' = 'dependencies', range = '^1.2.3') => {
    const dev = list === 'devDependencies' ? { dev: true } : {};
    const locked = (name: string, version: string, extra: object = {}) =>
      Object.fromEntries(
        Object.entries(entry(name, version)).map(([path, e]) => [
          path,
          { ...e, ...dev, hasInstallScript: true, ...extra },
        ]),
      );
    const lock = lockOf(
      'sample',
      { ...locked('tiny-date', '1.2.3', { dependencies: { 'tiny-util': '1.0.0' } }), ...locked('tiny-util', '1.0.0') },
      { hasInstallScript: true, [list]: { 'tiny-date': range } },
    );
    return jobRepo({ [list]: { 'tiny-date': range } }, lock);
  };
  const everywhere = () => {
    const packages = ['1.0.0', '1.2.3', '1.3.0', '2.0.0'].map((v) => lockOf('other', entry('tiny-date', v)));
    return knownPackages([
      ...packages,
      lockOf('a', entry('tiny-util', '1.0.0')),
      lockOf('b', entry('tiny-util', '2.0.0')),
    ]);
  };
  const install = (
    r: { repo: string; root: string },
    w: { wt: string; branch: string },
    version: string,
    replaces: string | undefined,
    known = everywhere(),
    name = 'tiny-date',
  ) =>
    installApprovedPackage({
      repoPath: r.repo,
      worktreePath: w.wt,
      branch: w.branch,
      baseBranch: 'main',
      request: { name, version, dev: false, why: 'new parts' },
      ...(replaces === undefined ? {} : { replaces }),
      gate: (p) => gatePackage(p, known, []),
      registry,
      cache: temp('nerv-b640-cache-'),
    });

  for (const list of ['dependencies', 'devDependencies'] as const)
    it(`moves only the named package, in ${list} where it is, and runs no script`, async () => {
      const r = using(list);
      const w = worktree(r.repo, r.root);
      const out = await install(r, w, '1.3.0', '1.2.3');
      assert.equal(out.ok, true, JSON.stringify(out));
      noMarkers();
      assert.deepEqual(git(r.repo, 'diff', '--name-only', 'main', w.branch).split('\n'), [
        'package-lock.json',
        'package.json',
      ]);
      const read = (ref: string, file: string) => JSON.parse(git(r.repo, 'show', `${ref}:${file}`));
      const [before, after] = [read('main', 'package.json'), read(w.branch, 'package.json')];
      assert.deepEqual(after, { ...before, [list]: { 'tiny-date': '1.3.0' } });
      const [old, now] = [read('main', 'package-lock.json').packages, read(w.branch, 'package-lock.json').packages];
      assert.deepEqual(Object.keys(now), Object.keys(old));
      assert.deepEqual(now['node_modules/tiny-util'], old['node_modules/tiny-util']);
      assert.equal(now['node_modules/tiny-date'].version, '1.3.0');
      assert.equal(now['node_modules/tiny-date'].integrity, integrity.get('tiny-date@1.3.0'));
      assert.match(git(r.repo, 'log', '-1', '--format=%s', w.branch), /update tiny-date from 1\.2\.3 to 1\.3\.0/);
    });

  it('refuses it without the version it replaces, or with another one, and commits nothing', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    for (const replaces of [undefined, '1.2.2'])
      assert.match(JSON.stringify(await install(r, w, '1.3.0', replaces)), /already a dependency|not 1\.2\.2/);
    assert.equal(git(r.repo, 'rev-parse', w.branch), git(r.repo, 'rev-parse', 'main'));
  });

  it('refuses the same or an older version', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    for (const version of ['1.2.3', '1.2.2', '1.2.3-rc.1', '0.9.0'])
      assert.match(JSON.stringify(await install(r, w, version, '1.2.3')), /is not newer than 1\.2\.3/);
  });

  it('refuses it when another locked package would move too', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    assert.match(JSON.stringify(await install(r, w, '2.0.0', '1.2.3')), /beyond the named package/);
    assert.equal(git(r.repo, 'rev-parse', w.branch), git(r.repo, 'rev-parse', 'main'));
  });

  it('stops on an integrity that differs from the one another repository uses', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    const other = knownPackages([lockOf('other', entry('tiny-date', '1.3.0', 'sha512-' + 'e'.repeat(86) + '=='))]);
    assert.match(JSON.stringify(await install(r, w, '1.3.0', '1.2.3', other)), /integrity differs/);
  });

  it('refuses a branch whose own files say another old version than main', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    const lock = readFileSync(join(w.wt, 'package-lock.json'), 'utf8');
    writeFileSync(join(w.wt, 'package-lock.json'), lock.replace('"version": "1.2.3"', '"version": "1.2.9"'));
    git(w.wt, 'commit', '-qam', 'job');
    git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
    assert.match(JSON.stringify(await install(r, w, '1.3.0', '1.2.9')), /differs from main/);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- package files as the job may write them
  type Json = Record<string, any>;
  /** The job commits another package.json and lockfile on its branch. */
  const change = (wt: string, edit: (pkg: Json, lock: Json) => void) => {
    const [pkg, lock] = ['package.json', 'package-lock.json'].map((f) => JSON.parse(readFileSync(join(wt, f), 'utf8')));
    edit(pkg, lock);
    writeFileSync(join(wt, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    writeFileSync(join(wt, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
    git(wt, 'commit', '-qam', 'job');
  };
  const LISTS = ['dependencies', 'devDependencies'];
  /** Another package.json and lockfile on a job's branch: what they say decides nothing about what is in use. */
  const branches: Record<string, (pkg: Json, lock: Json) => void> = {
    first: (pkg, lock) => {
      for (const from of [pkg, lock.packages['']]) for (const k of LISTS) delete from[k];
      lock.packages = { '': lock.packages[''] };
    },
    second: (pkg, lock) => {
      for (const from of [pkg, lock.packages['']]) for (const k of LISTS) delete from[k];
      for (const path of Object.keys(lock.packages)) delete lock.packages[path].dev;
    },
    third: (pkg, lock) => {
      for (const from of [pkg, lock.packages['']]) {
        from.dependencies = { ...from.devDependencies };
        delete from.devDependencies;
      }
      for (const path of Object.keys(lock.packages)) delete lock.packages[path].dev;
    },
    fourth: (pkg, lock) => {
      for (const from of [pkg, lock.packages['']]) from.devDependencies = { td: 'npm:tiny-date@^1.2.3' };
      lock.packages['node_modules/td'] = { name: 'tiny-date', ...lock.packages['node_modules/tiny-date'] };
      delete lock.packages['node_modules/tiny-date'];
    },
    fifth: (pkg, lock) => {
      for (const from of [pkg, lock.packages['']]) delete from.devDependencies;
      pkg.overrides = { 'tiny-date': '1.0.0' };
      lock.packages = { '': lock.packages[''] };
    },
  };

  for (const [name, edit] of Object.entries(branches))
    it(`reads what is in use from main, not from the job's branch: ${name}`, async () => {
      for (const version of ['1.3.0', '1.0.0']) {
        const r = using('devDependencies');
        const w = worktree(r.repo, r.root);
        change(w.wt, edit);
        git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
        for (const replaces of [undefined, '1.2.3'])
          assert.match(JSON.stringify(await install(r, w, version, replaces)), /differs from main/);
        assert.equal(git(r.repo, 'log', '--format=%s', `main..${w.branch}`), 'job');
        // The same through the job's request: no card that calls it new, and nothing installed.
        const h = upgrade(version, { list: 'devDependencies', edit });
        const jobId = await h.run();
        assert.equal(h.waiting(), undefined);
        assert.match(h.inbox.join('\n'), /differs from main/);
        assert.equal(h.jobs.list().length, 1);
        assert.equal(git(h.repo, 'log', '--format=%s', `main..coding/${jobId}`), 'job');
      }
    });

  it("counts what the job's start commit used, also when main no longer does", async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    change(w.wt, branches.first!);
    git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
    // Its own commit: the same change with the same words in the same second would be the job's commit itself.
    git(r.repo, 'commit', '-q', '--allow-empty', '-m', 'next');
    change(r.repo, branches.first!);
    git(r.repo, 'push', '-q', 'origin', 'main');
    assert.match(JSON.stringify(await install(r, w, '1.3.0', undefined)), /differs from main|start commit/);
  });

  it('counts a package that only another one needs', async () => {
    const r = using();
    const w = worktree(r.repo, r.root);
    change(w.wt, branches.first!);
    git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
    const out = await install(r, w, '2.0.0', undefined, everywhere(), 'tiny-util');
    assert.match(JSON.stringify(out), /differs from main|start commit/);
  });

  for (const how of ['first', 'second'] as const)
    it(`counts a package that only another one needs on main, wherever the branch says it began: ${how}`, async () => {
      const r = jobRepo();
      const older = git(r.repo, 'rev-parse', 'main');
      const user1 = using();
      for (const f of ['package.json', 'package-lock.json'])
        writeFileSync(join(r.repo, f), readFileSync(join(user1.repo, f), 'utf8'));
      git(r.repo, 'commit', '-qam', 'uses it');
      git(r.repo, 'push', '-q', 'origin', 'main');
      const w = worktree(r.repo, r.root);
      change(w.wt, branches.first!);
      if (how === 'first') {
        git(w.wt, 'reset', '-q', '--soft', older);
        git(w.wt, 'commit', '-q', '--allow-empty', '-m', 'job');
      } else {
        // Main drops it later, and a local object says that the job's commit began before main had it.
        git(r.repo, 'commit', '-q', '--allow-empty', '-m', 'next');
        change(r.repo, branches.first!);
        git(r.repo, 'push', '-q', 'origin', 'main');
        git(w.wt, 'replace', '--graft', 'HEAD', older);
      }
      git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
      const out = await install(r, w, '2.0.0', undefined, everywhere(), 'tiny-util');
      assert.match(JSON.stringify(out), /tiny-util is in use as/);
    });

  it('takes no package for new when what main uses cannot be read', async () => {
    const r = jobRepo();
    const w = worktree(r.repo, r.root);
    git(r.repo, 'remote', 'set-url', 'origin', join(r.root, 'gone.git'));
    assert.match(JSON.stringify(await install(r, w, '1.2.3', undefined)), /could not be read/);
  });

  it('still takes a new package when main moved elsewhere, or has no package.json yet', async () => {
    const r = jobRepo();
    const w = worktree(r.repo, r.root);
    // Main moves from another clone: the job's repository has not fetched it.
    const clone = join(r.root, 'clone');
    git(r.root, 'clone', '-q', '-b', 'main', `${r.repo}-origin.git`, clone);
    git(
      clone,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'next',
    );
    git(clone, 'push', '-q', 'origin', 'main');
    const out = await install(r, w, '1.2.3', undefined);
    assert.equal(out.ok, true, JSON.stringify(out));

    const bare = jobRepo();
    git(bare.repo, 'rm', '-q', '--cached', 'package.json', 'package-lock.json');
    git(bare.repo, 'commit', '-q', '--amend', '-m', 'init');
    const files = ['package.json', 'package-lock.json'].map((f) => [f, readFileSync(join(bare.repo, f), 'utf8')]);
    git(bare.repo, 'push', '-qf', 'origin', 'main');
    const v = worktree(bare.repo, bare.root);
    for (const [f, text] of files) writeFileSync(join(v.wt, f!), text!);
    git(v.wt, 'add', '-A');
    git(v.wt, 'commit', '-qm', 'job');
    git(v.wt, 'update-ref', `refs/heads/${v.branch}`, 'HEAD');
    const first = await install(bare, v, '1.2.3', undefined);
    assert.equal(first.ok, true, JSON.stringify(first));
  });

  // The join: job, request, card, install, restart. The other repository already uses the new version, and it is on the
  // allowlist: a new package would be pre-approved, a change of one in use never is.
  const upgrade = (
    version: string,
    more: {
      dev?: boolean;
      list?: 'dependencies' | 'devDependencies';
      edit?: (pkg: Json, lock: Json) => void;
    } = {},
  ) => {
    const { root, repo } = using(more.list);
    const used = lockOf('other', { ...entry('tiny-date', version), ...entry('tiny-util', '1.0.0') });
    const other = otherRepo(root, used);
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const inbox: string[] = [];
    const cache = temp('nerv-b640-cache-');
    let runs = 0;
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [
        { id: 'sample', localPath: repo, defaultBranch: 'main' },
        { id: 'other', localPath: other, defaultBranch: 'main' },
      ],
      runnerFor: () => async (wt) => ({
        testPassed: true,
        testSummary:
          ++runs === 1 && (more.edit ? change(wt, more.edit) : undefined) === undefined
            ? `NERV-PACKAGE-REQUEST ${JSON.stringify({ name: 'tiny-date', version, dev: more.dev ?? false, why: 'new parts' })}`
            : 'ok',
        tokens: 1,
        costUsd: 0,
      }),
      notify: (m) => inbox.push(m),
      packageAllowlist: () => [`tiny-date@${version}`],
      requestPackageApproval: (c) => store.proposePackageCard(c),
      installPackage: (o) => installApprovedPackage({ ...o, registry, cache }),
    });
    store.codingJobs = jobs;
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const run = async () => {
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Update' }, sortie);
      await jobs.settled(jobId);
      return jobId;
    };
    const waiting = () =>
      store.ledger.pendingApprovals(new Date(), 20).find((a) => a.card.tool === 'coding.install_package');
    return { repo, store, jobs, inbox, run, waiting };
  };

  it("asks the owner on the package's card with the old and the new version, and installs only after the yes", async () => {
    const h = upgrade('1.3.0');
    const jobId = await h.run();
    const asked = h.waiting();
    assert.ok(asked, h.inbox.join('\n'));
    assert.deepEqual([asked.card.args.version, asked.card.args.replaces], ['1.3.0', '1.2.3']);
    assert.match(card(asked).text, /npm package tiny-date@1\.3\.0 instead of 1\.2\.3 for sample/);
    const branch = `coding/${jobId}`;
    assert.equal(git(h.repo, 'rev-parse', branch), git(h.repo, 'rev-parse', 'main'), 'nothing before the yes');
    assert.equal(h.jobs.list().length, 1);
    const out = await h.store.decide(asked.id, 'approve', 'telegram').pending;
    const again = h.jobs.list().find((j) => j.jobId !== jobId);
    assert.ok(again, JSON.stringify(out));
    await h.jobs.settled(again.jobId);
    assert.equal(JSON.parse(git(h.repo, 'show', `${branch}:package.json`)).dependencies['tiny-date'], '1.3.0');
    noMarkers();
  });

  it('says on the card which list the package is in, whatever the job said', async () => {
    const h = upgrade('1.3.0', { list: 'devDependencies', dev: false });
    await h.run();
    assert.equal(h.waiting()?.card.args.dev, true, h.inbox.join('\n'));
  });

  it('makes no card for the same or an older version', async () => {
    for (const version of ['1.2.3', '1.0.0']) {
      const h = upgrade(version);
      await h.run();
      assert.equal(h.waiting(), undefined);
      assert.match(h.inbox.join('\n'), /is not newer than 1\.2\.3/);
      assert.equal(h.jobs.list().length, 1);
    }
  });

  it('does not run an approval for another list than the package is in', async () => {
    const h = upgrade('1.3.0', { list: 'devDependencies' });
    const jobId = await h.run();
    const { runId } = h.waiting()!.card.args as { runId: string };
    const sortie = h.store.ledger.openSortie('owner', 'x', 'trusted');
    const card = { runId, name: 'tiny-date', version: '1.3.0', replaces: '1.2.3', dev: false };
    await assert.rejects(h.jobs.approvePackage(card, sortie), /list that the card said/);
    assert.equal(git(h.repo, 'rev-list', '--count', `main..coding/${jobId}`), '0');
  });

  it('does not run an approval whose old version no longer holds on main', async () => {
    const h = upgrade('1.3.0');
    const jobId = await h.run();
    const lock = readFileSync(join(h.repo, 'package-lock.json'), 'utf8');
    writeFileSync(join(h.repo, 'package-lock.json'), lock.replace('"version": "1.2.3"', '"version": "1.2.9"'));
    git(h.repo, 'commit', '-qam', 'moved');
    git(h.repo, 'push', '-q', 'origin', 'main');
    const out = await h.store.decide(h.waiting()!.id, 'approve', 'telegram').pending;
    assert.match(JSON.stringify(out), /differs from main/);
    assert.equal(git(h.repo, 'rev-list', '--count', `main..coding/${jobId}`), '0');
    assert.equal(h.jobs.list().length, 1);
  });

  // B-651-T01: eight of eight installs the owner approved on 2026-12-30 failed after the approval, for reasons that
  // were known before the card.
  describe('B-651-T01 a card only when the install can work', () => {
    const SRI = 'sha512-' + 'a'.repeat(86) + '==';
    const HEX = 'b'.repeat(40);
    /** Six ways a project names another package by a file or an address: the spec, and what its lockfile holds. */
    const named: [string, string, () => Record<string, object>][] = [
      [
        'file:../unit-a',
        'unit-a',
        () => ({
          'node_modules/unit-a': { resolved: '../unit-a', link: true },
          '../unit-a': { name: 'unit-a', version: '1.0.0' },
        }),
      ],
      [
        'https://example.invalid/unit-c.tgz',
        'unit-c',
        () => ({
          'node_modules/unit-c': { version: '1.0.0', resolved: 'https://example.invalid/unit-c.tgz', integrity: SRI },
        }),
      ],
      [
        `git+ssh://git@example.invalid/unit-d.git#${HEX}`,
        'unit-d',
        () => ({
          'node_modules/unit-d': { version: '1.0.0', resolved: `git+ssh://git@example.invalid/unit-d.git#${HEX}` },
        }),
      ],
      [
        'github:example/unit-e',
        'unit-e',
        () => ({
          'node_modules/unit-e': { version: '1.0.0', resolved: `git+ssh://git@github.com/example/unit-e.git#${HEX}` },
        }),
      ],
      [
        `git+https://example.invalid/unit-f.git#${HEX}`,
        'unit-f',
        () => ({
          'node_modules/unit-f': { version: '1.0.0', resolved: `git+https://example.invalid/unit-f.git#${HEX}` },
        }),
      ],
      [
        'npm:tiny-util@1.0.0',
        'unit-g',
        () => ({
          'node_modules/unit-g': { ...entry('tiny-util', '1.0.0')['node_modules/tiny-util'], name: 'tiny-util' },
        }),
      ],
    ];
    const withNamed = (spec: string, name: string, locked: Record<string, object>) =>
      jobRepo({ dependencies: { [name]: spec } }, lockOf('sample', locked, { dependencies: { [name]: spec } }));
    const known = () =>
      knownPackages([lockOf('other', { ...entry('tiny-date', '1.2.3'), ...entry('tiny-util', '1.0.0') })]);

    for (const [spec, name, locked] of named)
      it(`installs another package beside one named by ${spec.split(/[:#]/)[0]}, unchanged`, async () => {
        const r = withNamed(spec, name, locked());
        const w = worktree(r.repo, r.root);
        const out = await install(r, w, '1.2.3', undefined, known());
        assert.equal(out.ok, true, JSON.stringify(out));
        noMarkers();
        const now = JSON.parse(git(r.repo, 'show', `${w.branch}:package.json`));
        assert.deepEqual(now.dependencies, { [name]: spec, 'tiny-date': '1.2.3' });
      });

    it('still refuses one named by an address that the job added or changed', async () => {
      const r = withNamed(named[1]![0], 'unit-c', named[1]![2]());
      for (const edit of [
        (pkg: Json) => (pkg.dependencies['unit-c'] = 'https://example.invalid/other.tgz'),
        (pkg: Json) => (pkg.dependencies['unit-h'] = 'file:../unit-h'),
      ]) {
        const w = worktree(r.repo, r.root, `f-${Math.random().toString(16).slice(2, 8)}`);
        change(w.wt, edit);
        git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
        requests.length = 0;
        assert.match(JSON.stringify(await install(r, w, '1.2.3', undefined, known())), /registry version/);
        assert.deepEqual(requests, []);
      }
      // The same address with another checksum in the lockfile.
      const w = worktree(r.repo, r.root, 'f-0c0c0c');
      change(
        w.wt,
        (_pkg, lock) => (lock.packages['node_modules/unit-c'].integrity = 'sha512-' + 'c'.repeat(86) + '=='),
      );
      git(w.wt, 'update-ref', `refs/heads/${w.branch}`, 'HEAD');
      assert.match(JSON.stringify(await install(r, w, '1.2.3', undefined, known())), /does not come from/);
    });

    // Two of the eight: the new version needs another version of its own dependency.
    for (const list of ['dependencies', 'devDependencies'] as const)
      it(`makes no card for a version that moves its own dependency, in ${list}`, async () => {
        const h = upgrade('2.0.0', { list });
        const jobId = await h.run();
        assert.equal(h.waiting(), undefined, h.inbox.join('\n'));
        assert.match(h.inbox.join('\n'), /beyond the named package/);
        assert.equal(h.jobs.list().length, 1);
        assert.equal(git(h.repo, 'rev-list', '--count', `main..coding/${jobId}`), '0');
      });

    it('makes no card when the job changed an address in package.json', async () => {
      const h = upgrade('1.3.0', {
        edit: (pkg) => {
          pkg.dependencies['unit-h'] = 'file:../unit-h';
        },
      });
      await h.run();
      assert.equal(h.waiting(), undefined, h.inbox.join('\n'));
      assert.match(h.inbox.join('\n'), /registry version/);
    });
  });
});
