import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before } from 'node:test';

/**
 * F-228-T04: a real npm against a registry on loopback. Every fixture package has install scripts that write a marker:
 * the marker must never appear. Windows runs npm through a shell; coding jobs run on macOS and Linux.
 * The registry starts and stops with the test file that imports this one.
 */
export const skip = process.platform === 'win32';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
export const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};

/** B-651-T01: an npm cache and a data home of its own, for one install. */
export const own = () => ({ cache: temp('nerv-f228-cache-'), dataDir: temp('nerv-f228-home-') });

let server: Server;
export let registry = '';
let fixtures = '';
const marker = (name: string) => join(fixtures, `ran-${name}`);
const tarballs = new Map<string, Buffer>();
const packuments = new Map<string, object>();
export const integrity = new Map<string, string>();
/** Every path the loopback registry was asked for. */
export const requests: string[] = [];

export function addPackage(
  name: string,
  version: string,
  dependencies: Record<string, string> = {},
  optionalDependencies: Record<string, string> = {},
) {
  const dir = join(fixtures, `${name}-${version}`);
  mkdirSync(dir, { recursive: true });
  const write = `node -e "require('fs').writeFileSync(${JSON.stringify(marker(name))},'ran')"`;
  const scripts = { preinstall: write, install: write, postinstall: write };
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name, version, dependencies, optionalDependencies, scripts }),
  );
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
    versions: { ...before?.versions, [version]: { name, version, dependencies, optionalDependencies, scripts, dist } },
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
    // B-651-T01: the same tarballs at an address that is not the registry's.
    const elsewhere = tarballs.get(path.replace(/^\/elsewhere/, ''));
    if (path.startsWith('/elsewhere') && elsewhere) res.writeHead(200).end(elsewhere);
    else if (tgz) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(tgz);
    else if (doc) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(doc));
    else res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  registry = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  addPackage('tiny-util', '1.0.0');
  addPackage('tiny-date', '1.2.3', { 'tiny-util': '1.0.0' });
  addPackage('stranger', '1.0.0', { 'tiny-util': '1.0.0' });
  addPackage('stranger', '1.2.3', { 'tiny-util': '1.0.0' });
  addPackage('newcomer', '1.0.0', { stranger: '1.0.0' });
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

/** The tarball of a fixture package, to keep in a repository's own folder. */
export const tarball = (name: string, version: string) => tarballs.get(`/${name}/-/${name}-${version}.tgz`)!;
export const entry = (name: string, version: string, sri = integrity.get(`${name}@${version}`)!) => ({
  [`node_modules/${name}`]: { version, resolved: `${registry}/${name}/-/${name}-${version}.tgz`, integrity: sri },
});
export const lockOf = (name: string, packages: Record<string, object> = {}, root: object = {}) =>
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

export const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();

/** The job's repository and its worktree on coding/<id>, the way a coding job leaves it. */
export function jobRepo(
  pkg: object = {},
  lock = lockOf('sample', {}, { hasInstallScript: true }),
  files: Record<string, Buffer> = {},
) {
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
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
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

export function otherRepo(root: string, lock: string) {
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

export function worktree(repo: string, root: string, id = 'f-001-t01-abcd') {
  const wt = join(root, 'sample.worktrees', `job-${id}`);
  git(repo, 'worktree', 'add', '-q', '-b', `coding/${id}`, wt, 'main');
  // B-392: a job's HEAD is detached at its branch, as runCodingJobInWorktree leaves it. B-452-T03: after a run, so in
  // the registered admin folder, with no run folder.
  git(wt, 'checkout', '-q', '--detach');
  return { wt, branch: `coding/${id}` };
}

export const noMarkers = () => {
  for (const n of ['root', 'tiny-date', 'tiny-util', 'stranger', 'newcomer'])
    assert.ok(!existsSync(marker(n)), `${n} ran a script`);
};
