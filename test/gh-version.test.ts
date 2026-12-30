// B-516-T14: which gh NERV starts and a newer one beside it, from the PATH to Health's line.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';
import { readGhVersion, type GhVersionReport } from '../src/gh-version.ts';
import { healthRows } from '../src/health-view.ts';
import { defaultPolicy } from '../src/policy.ts';
import { RuntimeRoutes } from '../src/runtime-routes.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nerv-gh-version-'));
  roots.push(root);
  return root;
}

/** A folder with a gh in it. */
function makeGh(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh'), '', { mode: 0o755 });
  return dir;
}

/** Reads the gh of these folders, in this order; each says its version, and one without a version does not answer. */
async function read(gh: [dir: string, version?: string][]) {
  const said = new Map(gh.map(([dir, version]) => [dir, version] as const));
  const asked: string[] = [];
  const report = await readGhVersion(
    { PATH: gh.map(([dir]) => dir).join(delimiter) },
    async (binary, args, options) => {
      asked.push(dirname(binary));
      assert.deepEqual([args, options], [['--version'], { timeout: 5_000 }]);
      const version = said.get(dirname(binary));
      if (!version) throw new Error('timed out');
      return `gh version ${version} (2026-12-28)\nhttps://github.com/cli/cli/releases/tag/v${version}\n`;
    },
  );
  return { report, asked };
}

test('B-516-T14: the first gh on the PATH is the one NERV uses, and the newest other one is named', async () => {
  const root = tempRoot();
  const [brew, usr, local] = [makeGh(root, 'brew'), makeGh(root, 'usr'), makeGh(root, 'local')];
  const { report } = await read([
    [brew, '2.82.1'],
    [usr, '2.90.0'],
    [local, '2.103.3'],
  ]);
  assert.deepEqual(report, {
    used: { version: '2.82.1', folder: brew },
    newer: { version: '2.103.3', folder: local },
  });
});

test('B-516-T14: nothing is named when no other gh is newer, and one folder is asked once', async () => {
  const root = tempRoot();
  const [local, brew, same] = [makeGh(root, 'local'), makeGh(root, 'brew'), makeGh(root, 'same')];
  const { report, asked } = await read([
    [local, '2.103.3'],
    [join(root, 'none'), '9.0.0'],
    [brew, '2.82.1'],
    [same, '2.103.3'],
    [local, '2.103.3'],
  ]);
  assert.deepEqual(report, { used: { version: '2.103.3', folder: local }, newer: null });
  assert.deepEqual(asked, [local, brew, same]);
});

test('B-516-T14: a gh that is missing or does not answer is not replaced by another one', async () => {
  const root = tempRoot();
  const [silent, working] = [makeGh(root, 'silent'), makeGh(root, 'working')];
  assert.deepEqual((await read([[join(root, 'none')]])).report, { used: null, newer: null });
  assert.deepEqual((await read([[silent], [working, '2.103.3']])).report, { used: null, newer: null });
  assert.deepEqual((await read([[working, '2.82.1'], [silent]])).report, {
    used: { version: '2.82.1', folder: working },
    newer: null,
  });
});

test('B-516-T14 join: /api/doctor holds gh, cached until Run doctor, never on /api/status', async () => {
  const root = tempRoot();
  const brewDir = join(root, 'opt', 'homebrew', 'bin');
  const localDir = join(root, 'home', '.local', 'bin');
  const readings: GhVersionReport[] = [
    { used: { version: '2.82.1', folder: brewDir }, newer: { version: '2.103.3', folder: localDir } },
    { used: { version: '2.103.3', folder: localDir }, newer: null },
  ];
  let reads = 0;
  const child = { child: { pid: 1, connected: true }, call: async () => ({}) };
  const routes = new RuntimeRoutes({
    nervous: child,
    brain: child,
    scheduledHealth: async () => ({ degraded: [] }),
    remoteEndpointDegraded: () => [],
    channelState: () => ({}),
    channelFreshMs: () => 90_000,
    mcpHealth: async () => [],
    readGh: async () => readings[Math.min(reads++, readings.length - 1)]!,
  } as never);
  const store = new Store(':memory:', { policy: defaultPolicy, source: 'test' });
  const token = 'g'.repeat(32);
  const server = makeServer(
    Object.assign(store, {
      health: () => routes.health(),
      doctor: (options?: { refresh?: boolean }) => routes.doctor(options),
    }) as never,
    token,
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as { port: number };
    const get = async (path: string) =>
      (await fetch(`http://127.0.0.1:${port}/api/${path}`, { headers: { authorization: `Bearer ${token}` } })).json();

    // Status reads never invoke gh.
    const status = (await get('status')) as { gh?: unknown };
    assert.equal(status.gh, undefined);
    assert.equal(reads, 0);

    // First doctor read invokes gh once and warns about the newer copy.
    const first = (await get('doctor')) as { gh?: GhVersionReport };
    assert.equal(reads, 1);
    assert.deepEqual(first.gh, readings[0]);
    const warnRow = healthRows(first, null, 'en').find((r) => r.key === 'gh');
    assert.equal(warnRow?.tone, 'warn');
    assert.equal(warnRow?.text, `2.82.1 · ${brewDir} · newer 2.103.3 in ${localDir}`);

    // A regular poll of /api/doctor reuses the cached reading without running gh again.
    const polled = (await get('doctor')) as { gh?: GhVersionReport };
    assert.equal(reads, 1);
    assert.deepEqual(polled.gh, readings[0]);

    // Run doctor (?refresh=1) re-reads gh and updates the cache.
    const refreshed = (await get('doctor?refresh=1')) as { gh?: GhVersionReport };
    assert.equal(reads, 2);
    assert.deepEqual(refreshed.gh, readings[1]);
    const okRow = healthRows(refreshed, null, 'it').find((r) => r.key === 'gh');
    assert.equal(okRow?.tone, 'ok');
    assert.equal(okRow?.text, `2.103.3 · ${localDir}`);

    // Subsequent polls keep the refreshed reading.
    const after = (await get('doctor')) as { gh?: GhVersionReport };
    assert.equal(reads, 2);
    assert.deepEqual(after.gh, readings[1]);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
  }
});
