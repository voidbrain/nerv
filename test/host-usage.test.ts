import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  HOST_USAGE_CACHE_MS,
  hostUsageSampler,
  linuxMounts,
  parseIoreg,
  parseMeminfo,
  parsePressureLevel,
  parsePsi,
  parseSwapUsage,
  parseVmStat,
  type HostUsage,
  type HostUsageSources,
} from '../src/host-usage.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/host-usage', name), 'utf8');

function sources(over: Partial<HostUsageSources> = {}): HostUsageSources & { runs: string[] } {
  const runs: string[] = [];
  let tick = 0;
  return {
    runs,
    platform: 'darwin',
    now: () => 1_000_000,
    loadavg: () => [1.5, 1.25, 1],
    cpuTimes: () => {
      tick++;
      return [
        { idle: 100 * tick, total: 200 * tick },
        { idle: 150 * tick, total: 200 * tick },
      ];
    },
    totalmem: () => 36 * 1024 ** 3,
    run: async (cmd, args) => {
      runs.push([cmd, ...args].join(' '));
      if (cmd === 'ioreg') return fixture('ioreg.txt');
      if (cmd === 'vm_stat') return fixture('vm_stat.txt');
      if (args.includes('kern.memorystatus_vm_pressure_level')) return fixture('pressure.txt');
      if (args.includes('vm.swapusage')) return fixture('swapusage.txt');
      throw new Error(`unexpected ${cmd}`);
    },
    readFile: (path) => {
      if (path === '/proc/meminfo') return fixture('meminfo.txt');
      if (path === '/proc/pressure/memory') return fixture('pressure-memory.txt');
      throw new Error('ENOENT: no such file');
    },
    mounts: () => ['/', '/Volumes/Invented'],
    statfs: () => ({ bsize: 4096, blocks: 1000, bfree: 400, bavail: 300 }),
    ...over,
  };
}

describe('F-215-T01 host usage parsers (invented fixtures)', () => {
  it('reads the GPU utilisation and memory from ioreg, or null without PerformanceStatistics', () => {
    assert.deepEqual(parseIoreg(fixture('ioreg.txt')), {
      devicePercent: 13,
      rendererPercent: 11,
      tilerPercent: 7,
      inUseBytes: 1234567890,
    });
    assert.equal(parseIoreg('+-o IOAccelerator {}'), null);
  });

  it('reads used memory from vm_stat as active + wired + compressed pages times the page size', () => {
    assert.equal(parseVmStat(fixture('vm_stat.txt')), (100000 + 50000 + 20000) * 16384);
    assert.equal(parseVmStat('Pages active: 1.'), null);
  });

  it('reads the pressure level, swap usage, /proc/meminfo and /proc/pressure/memory', () => {
    assert.equal(parsePressureLevel(fixture('pressure.txt')), 'warn');
    assert.equal(parsePressureLevel('1'), 'normal');
    assert.equal(parsePressureLevel('4'), 'critical');
    assert.equal(parsePressureLevel('9'), null);
    assert.deepEqual(parseSwapUsage(fixture('swapusage.txt')), {
      totalBytes: 2048 * 1024 ** 2,
      usedBytes: Math.round(512.5 * 1024 ** 2),
    });
    assert.equal(parseSwapUsage('nothing'), null);
    assert.deepEqual(parseMeminfo(fixture('meminfo.txt')), {
      usedBytes: 2000000 * 1024,
      swap: { totalBytes: 1000000 * 1024, usedBytes: 250000 * 1024 },
    });
    assert.equal(parsePsi(fixture('pressure-memory.txt')), 1.25);
  });

  it('keeps block-device mounts of /proc/mounts, without pseudo file systems and snaps', () => {
    assert.deepEqual(linuxMounts(fixture('mounts.txt')), ['/', '/boot/firmware', '/media/usb disk']);
  });
});

describe('F-215-T01 host usage sample', () => {
  it('builds one macOS sample; per-core % comes from the previous reading, so the first is null with a reason', async () => {
    let now = 1_000_000;
    const src = sources({ now: () => now });
    const read = hostUsageSampler(src);
    const first = await read();
    assert.equal(first.cpu.cores, null);
    assert.match(first.reasons['cpu.cores']!, /first sample/);
    assert.deepEqual(first.cpu.load, [1.5, 1.25, 1]);
    assert.equal(first.gpu?.devicePercent, 13);
    assert.equal(first.memory.usedBytes, 170000 * 16384);
    assert.deepEqual(first.memory.pressure, { level: 'warn' });
    assert.equal(first.memory.swap?.totalBytes, 2048 * 1024 ** 2);
    assert.deepEqual(first.disks, [
      { mount: '/', sizeBytes: 4096000, freeBytes: 1638400, availableBytes: 1228800 },
      { mount: '/Volumes/Invented', sizeBytes: 4096000, freeBytes: 1638400, availableBytes: 1228800 },
    ]);
    assert.match(first.note, /powermetrics/);
    now += HOST_USAGE_CACHE_MS;
    const second = await read();
    assert.deepEqual(second.cpu.cores, [50, 25]);
    assert.equal(second.reasons['cpu.cores'], undefined);
  });

  it('a missing or failing command gives null with its reason, never 0', async () => {
    const read = hostUsageSampler(
      sources({
        run: async (cmd) => {
          if (cmd === 'ioreg') return '+-o IOAccelerator';
          throw new Error(`spawn ${cmd} ENOENT`);
        },
      }),
    );
    const s = await read();
    assert.equal(s.gpu, null);
    assert.match(s.reasons.gpu!, /no PerformanceStatistics/);
    assert.equal(s.memory.usedBytes, null);
    assert.match(s.reasons['memory.used']!, /vm_stat failed: spawn vm_stat ENOENT/);
    assert.equal(s.memory.pressure, null);
    assert.match(s.reasons['memory.pressure']!, /sysctl failed/);
    assert.equal(s.memory.swap, null);
    assert.match(s.reasons['memory.swap']!, /sysctl failed/);
  });

  it('a volume statfs cannot read is left out with its reason', async () => {
    const read = hostUsageSampler(
      sources({
        statfs: (p) => {
          if (p !== '/') throw new Error('EACCES');
          return { bsize: 1, blocks: 10, bfree: 5, bavail: 4 };
        },
      }),
    );
    const s = await read();
    assert.deepEqual(
      s.disks?.map((d) => d.mount),
      ['/'],
    );
    assert.match(s.reasons['disks./Volumes/Invented']!, /statfs failed: EACCES/);
  });

  it('reads Linux from /proc: no GPU, MemAvailable, swap and PSI; a missing PSI file is null with a reason', async () => {
    const s = await hostUsageSampler(sources({ platform: 'linux' }))();
    assert.equal(s.gpu, null);
    assert.equal(s.reasons.gpu, 'no GPU');
    assert.equal(s.memory.usedBytes, 2000000 * 1024);
    assert.deepEqual(s.memory.pressure, { someAvg10: 1.25 });
    const noPsi = await hostUsageSampler(
      sources({
        platform: 'linux',
        readFile: (p) => {
          if (p === '/proc/meminfo') return fixture('meminfo.txt');
          throw new Error('ENOENT: no such file');
        },
      }),
    )();
    assert.equal(noPsi.memory.pressure, null);
    assert.match(noPsi.reasons['memory.pressure']!, /\/proc\/pressure\/memory unreadable/);
  });

  it('caches one sample for 2 s and shares it between concurrent callers', async () => {
    let now = 5_000_000;
    const src = sources({ now: () => now });
    const read = hostUsageSampler(src);
    const [a, b] = await Promise.all([read(), read()]);
    assert.equal(a, b);
    assert.equal(src.runs.length, 4, 'ioreg, vm_stat and two sysctl reads, once');
    now += HOST_USAGE_CACHE_MS - 1;
    assert.equal(await read(), a);
    assert.equal(src.runs.length, 4);
    now += 1;
    assert.notEqual(await read(), a);
    assert.equal(src.runs.length, 8);
  });
});

describe('F-215-T01 GET /api/host-usage', () => {
  it("returns this host's sample in the documented shape", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-host-usage-'));
    const store = new Store(join(dir, 'db'));
    const token = 'u'.repeat(32);
    const server = makeServer(store, token);
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const r = await fetch(`http://127.0.0.1:${port}/api/host-usage`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(r.status, 200);
      const body = (await r.json()) as HostUsage;
      assert.ok(!Number.isNaN(Date.parse(body.at)));
      assert.equal(body.cpu.load.length, 3);
      assert.ok(body.cpu.cores === null || body.cpu.cores.every((c) => typeof c === 'number'));
      assert.ok(body.memory.totalBytes > 0);
      for (const key of ['gpu', 'disks'] as const)
        assert.ok(body[key] !== null || typeof body.reasons[key] === 'string', `${key} is set or has a reason`);
      assert.ok(body.memory.usedBytes !== null || typeof body.reasons['memory.used'] === 'string');
      assert.equal(typeof body.note, 'string');
      const anonymous = await fetch(`http://127.0.0.1:${port}/api/host-usage`);
      assert.equal(anonymous.status, 401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
