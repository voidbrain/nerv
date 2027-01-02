import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { baseUsageRows, type BaseUsageRow, type HostUsage, type HostUsageReply } from '../src/host-usage.ts';
import {
  HOST_HISTORY_MAX,
  HOST_HISTORY_MS,
  diskName,
  hostViews,
  remember,
  shouldPoll,
  sparkValues,
  type HostHistory,
  type HostWords,
} from '../src/host-usage-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const GB = 1024 ** 3;
const words: HostWords = {
  cpu: 'CPU',
  gpu: 'GPU',
  memory: 'Memory',
  disk: 'Disk',
  load: 'load',
  swap: 'swap',
  pressure: { normal: 'normal', warn: 'high', critical: 'critical' },
  unavailable: 'not available',
  measuring: 'measuring',
  noGpu: 'no GPU',
};

function sample(over: Partial<HostUsage> = {}): HostUsage {
  return {
    at: '2027-01-02T10:00:00.000Z',
    cpu: { load: [1.5, 1.25, 1], cores: [20, 40] },
    gpu: { devicePercent: 12, rendererPercent: 10, tilerPercent: 5, inUseBytes: 2 * GB },
    memory: {
      totalBytes: 32 * GB,
      usedBytes: 16 * GB,
      pressure: { level: 'normal' },
      swap: { totalBytes: 4 * GB, usedBytes: GB },
    },
    disks: [{ mount: '/', sizeBytes: 500 * GB, freeBytes: 200 * GB, availableBytes: 190 * GB }],
    reasons: {},
    note: '',
    ...over,
  };
}
const base = (name: string, usage: HostUsage | null): BaseUsageRow => ({
  baseId: `id-${name}`,
  name,
  usage,
  receivedAt: usage ? usage.at : null,
});

describe('F-215-T03 host usage view', () => {
  it('lists the Mac first, then each base by name, with CPU, GPU, memory and each disk', () => {
    const reply: HostUsageReply = { ...sample(), bases: [base('Zeta', sample()), base('Alfa', null)] };
    const views = hostViews(reply, 'This Mac', words);
    assert.deepEqual(
      views.map((v) => v.name),
      ['This Mac', 'Alfa', 'Zeta'],
    );
    assert.deepEqual(
      views[0]!.metrics.map((m) => m.id),
      ['cpu', 'gpu', 'memory', 'disk:/'],
    );
    const [cpu, gpu, mem, disk] = views[0]!.metrics;
    assert.equal(cpu!.value, 30);
    assert.equal(gpu!.value, 12);
    assert.deepEqual([mem!.value, mem!.limit, mem!.unit], [16, 32, 'GB']);
    assert.equal(mem!.detail, 'normal · swap 1 GB');
    assert.deepEqual([disk!.value, disk!.limit], [310, 500]);
    assert.equal(views[1]!.waiting, true, 'a base with no sample yet');
    assert.deepEqual(views[1]!.metrics, []);
  });

  it('says why a value is missing', () => {
    const v = hostViews(
      {
        ...sample({
          cpu: { load: [1, 1, 1], cores: null },
          gpu: null,
          disks: null,
          reasons: { gpu: 'no GPU on this host', disks: 'needs sudo' },
        }),
        bases: [],
      },
      'This Mac',
      words,
    )[0]!;
    const by = Object.fromEntries(v.metrics.map((m) => [m.id, m]));
    assert.equal(by['cpu']!.value, null);
    assert.equal(by['cpu']!.detail, 'measuring');
    assert.equal(by['gpu']!.detail, 'no GPU on this host');
    assert.equal(by['disk']!.detail, 'needs sudo');
    assert.equal(by['disk']!.value, null);
  });

  it('shows an auto-mounted volume by its label, never its user', () => {
    assert.equal(diskName('/media/someone/BACKUP'), 'BACKUP');
    assert.equal(diskName('/run/media/someone/My Disk'), 'My Disk');
    assert.equal(diskName('/Volumes/Data'), '/Volumes/Data');
    assert.equal(diskName('/'), '/');
  });

  it('keeps the last 5 minutes and at most 150 samples a metric', () => {
    const views = hostViews({ ...sample(), bases: [] }, 'Mac', words);
    let h: HostHistory = new Map();
    for (let i = 0; i < 200; i++) h = remember(h, views, i * 1000);
    assert.equal(sparkValues(h, 'here', 'cpu').length, HOST_HISTORY_MAX);
    h = remember(h, views, 199_000 + HOST_HISTORY_MS + 1);
    assert.equal(sparkValues(h, 'here', 'cpu').length, 1, 'older points are dropped');
    assert.deepEqual(sparkValues(h, 'here', 'nothing'), []);
  });

  it('gives each other enrolled base its last sample, or none yet', () => {
    const b = (baseId: string, self: boolean, status: string) => ({ baseId, name: baseId, self, status });
    const rows = baseUsageRows(
      [b('me', true, 'enrolled'), b('a', false, 'enrolled'), b('b', false, 'enrolled'), b('c', false, 'revoked')],
      { a: { usage: sample(), receivedAt: '2027-01-02T10:00:01.000Z' } },
    );
    assert.deepEqual(
      rows.map((r) => [r.baseId, r.usage !== null, r.receivedAt]),
      [
        ['a', true, '2027-01-02T10:00:01.000Z'],
        ['b', false, null],
      ],
    );
  });

  it('polls only in a visible page with the panel in view', () => {
    assert.equal(shouldPoll(true, true), true);
    assert.equal(shouldPoll(false, true), false);
    assert.equal(shouldPoll(true, false), false);
  });
});

describe('F-215-T03 GET /api/host-usage into the panel', () => {
  it("carries the bases' last samples, which the panel turns into rows", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-host-view-'));
    const store = Object.assign(new Store(join(dir, 'db')), {
      baseUsage: async () => [base('Studio', sample({ gpu: null, reasons: { gpu: 'no GPU' } }))],
    });
    const token = 'v'.repeat(32);
    const server = makeServer(store, token);
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const r = await fetch(`http://127.0.0.1:${port}/api/host-usage`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(r.status, 200);
      const views = hostViews((await r.json()) as HostUsageReply, 'This Mac', words);
      assert.deepEqual(
        views.map((v) => v.name),
        ['This Mac', 'Studio'],
      );
      const gpu = views[1]!.metrics.find((m) => m.id === 'gpu')!;
      assert.equal(gpu.value, null);
      assert.equal(gpu.detail, 'no GPU');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
