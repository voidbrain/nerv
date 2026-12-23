// F-170-T06: the header's usage rings read the work-usage store's allowance snapshots (project-harness:F-048): the
// newest per provider, each window's share used, the even-pace share and a tone; and GET /api/usage serves them.
// Neutral invented snapshots in a throwaway folder; no real store is read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { timeLeft } from '../src/dates.ts';
import { apiGrantView, readAllowances, readSnapshot, usageView } from '../src/usage-allowance.ts';
import { validateApiCredit } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const snap = (provider: string, observedAt: string, buckets: unknown[]) => ({
  version: 1,
  source: 'test',
  eventId: 'e1',
  provider,
  observedAt,
  buckets,
});
const session = { bucket: 'five_hour', usedPercent: 60, windowMinutes: 300, resetsAt: '2026-12-06T14:30:00.000Z' };
const week = { bucket: 'seven_day', usedPercent: 27, windowMinutes: 10080, resetsAt: '2026-12-09T00:00:00.000Z' };

function storeWith(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
  mkdirSync(join(dir, 'allowances'));
  for (const [name, value] of Object.entries(files))
    writeFileSync(join(dir, 'allowances', name), typeof value === 'string' ? value : JSON.stringify(value));
  return dir;
}
const key = (c: string) => c.repeat(64) + '.json';

describe('F-170-T06 allowance snapshots', () => {
  it('reads a version-1 snapshot and refuses anything else', () => {
    assert.deepEqual(readSnapshot(snap('claude', '2026-12-06T11:00:00.000Z', [session]))?.buckets, [session]);
    assert.equal(readSnapshot(snap('claude', 'yesterday', [session])), null);
    assert.equal(readSnapshot(snap('claude', '2026-12-06T11:00:00.000Z', [])), null);
    assert.equal(readSnapshot(snap('claude', '2026-12-06T11:00:00.000Z', [{ ...session, usedPercent: 120 }])), null);
    assert.equal(readSnapshot({ ...snap('claude', '2026-12-06T11:00:00.000Z', [session]), version: 2 }), null);
  });

  it('keeps the newest snapshot per provider and skips unreadable files', () => {
    const dir = storeWith({
      [key('a')]: snap('claude', '2026-12-06T10:00:00.000Z', [{ ...session, usedPercent: 10 }]),
      [key('b')]: snap('claude', '2026-12-06T11:00:00.000Z', [session, week]),
      [key('c')]: snap('codex', '2026-12-05T11:00:00.000Z', [
        { bucket: 'default:secondary', usedPercent: 5, windowMinutes: 43200, resetsAt: null },
      ]),
      [key('d')]: '{not json',
      'notes.txt': 'ignored',
    });
    try {
      const got = readAllowances(dir);
      assert.deepEqual(
        got.map((s) => [s.provider, s.observedAt]),
        [
          ['claude', '2026-12-06T11:00:00.000Z'],
          ['codex', '2026-12-05T11:00:00.000Z'],
        ],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives each window its letter, the even pace and a tone', () => {
    const view = usageView(
      [
        { provider: 'claude', observedAt: '2026-12-06T11:00:00.000Z', buckets: [session, week] },
        {
          provider: 'codex',
          observedAt: '2026-12-05T12:00:00.000Z',
          buckets: [{ bucket: 'default:secondary', usedPercent: 5, windowMinutes: 43200, resetsAt: null }],
        },
      ],
      NOW,
    );
    assert.equal(view.state, 'ready');
    if (view.state !== 'ready') return;
    const [claude, codex] = view.providers;
    assert.equal(claude.ageMinutes, 60);
    // 2.5 h left of 5 h: half the session is gone, so the pace is 50%; 60% used is 10 points over: warn.
    assert.deepEqual(
      claude.windows.map((w) => [w.letter, w.usedPercent, w.expectedPercent, w.tone]),
      [
        ['S', 60, 50, 'warn'],
        ['W', 27, 64, 'ok'],
      ],
    );
    // No reset known: no pace, so no tone beyond ok; a month is M.
    assert.deepEqual(
      codex.windows.map((w) => [w.letter, w.expectedPercent, w.tone]),
      [['M', null, 'ok']],
    );
    assert.equal(codex.ageMinutes, 1440);
    const over = usageView(
      [{ provider: 'claude', observedAt: '2026-12-06T11:00:00.000Z', buckets: [{ ...session, usedPercent: 61 }] }],
      NOW,
    );
    assert.equal(over.state === 'ready' && over.providers[0].windows[0].tone, 'danger');
  });

  // B-439-T01: a reading older than its window (or past its reset) is unknown, never a current percentage.
  it('marks a reading older than its window as stale, not as a current percentage', () => {
    const old = { ...session, resetsAt: '2026-11-28T14:30:00.000Z' };
    const oldWeek = { ...week, resetsAt: '2026-12-02T00:00:00.000Z' };
    const view = usageView(
      [
        { provider: 'claude', observedAt: '2026-11-28T11:00:00.000Z', buckets: [old, oldWeek] },
        { provider: 'codex', observedAt: '2026-12-06T11:00:00.000Z', buckets: [session, week] },
        // observed 3 h ago: older than nothing yet, but its reset has passed: the percentage is last window's.
        {
          provider: 'qwen',
          observedAt: '2026-12-06T09:00:00.000Z',
          buckets: [{ ...session, resetsAt: '2026-12-06T10:00:00.000Z' }],
        },
      ],
      NOW,
    );
    assert.equal(view.state, 'ready');
    if (view.state !== 'ready') return;
    const [claude, codex, qwen] = view.providers;
    assert.deepEqual([claude.stale, codex.stale, qwen.stale], [true, false, true]);
    assert.deepEqual(
      claude.windows.map((w) => [w.letter, w.stale]),
      [
        ['S', true],
        ['W', true],
      ],
    );
    assert.deepEqual(
      codex.windows.map((w) => w.stale),
      [false, false],
    );
  });

  // B-439-T04: Antigravity and the local Qwen runner have no allowance snapshot: each says so in words instead of
  // vanishing from the bar; a real snapshot (when a source appears) replaces its line.
  it('lists Antigravity and local Qwen as having no limit known, until a snapshot exists', () => {
    const view = usageView([{ provider: 'claude', observedAt: '2026-12-06T11:00:00.000Z', buckets: [session] }], NOW);
    assert.equal(view.state, 'ready');
    if (view.state !== 'ready') return;
    assert.deepEqual(view.noLimit, [
      { provider: 'antigravity', reason: 'unknown' },
      // B-504-T01: the owner's Qwen runner is the cloud plan, which has a quota; its limit kind is unknown, never 'local'.
      { provider: 'qwen', reason: 'unknown', plan: 'cloud' },
    ]);
    const withQwen = usageView([{ provider: 'qwen', observedAt: '2026-12-06T11:00:00.000Z', buckets: [session] }], NOW);
    assert.deepEqual(withQwen.state === 'ready' && withQwen.noLimit.map((n) => n.provider), ['antigravity']);
  });

  // B-439-T03: one Codex reading lists the same limits under default:* and codex:*; they show once.
  it('shows the default:* and codex:* buckets of one Codex reading as one S and one W ring', () => {
    const at = (bucket: string, w: typeof session) => ({ ...w, bucket });
    const view = usageView(
      [
        {
          provider: 'codex',
          observedAt: '2026-12-06T11:00:00.000Z',
          buckets: [
            at('default:primary', session),
            at('default:secondary', week),
            at('codex:primary', session),
            at('codex:secondary', week),
          ],
        },
      ],
      NOW,
    );
    assert.equal(view.state, 'ready');
    if (view.state !== 'ready') return;
    assert.deepEqual(
      view.providers[0].windows.map((w) => [w.letter, w.bucket]),
      [
        ['S', 'default:primary'],
        ['W', 'default:secondary'],
      ],
    );
  });

  // B-404-T01: the harness work-usage store wraps each snapshot as {job, snapshot} (project-harness tools/work-usage.mjs
  // recordAllowance); the reader takes the wrapped form and still the bare one, and GET /api/usage then lists the provider.
  it('reads a snapshot wrapped as {job, snapshot}, as the store writes it, and still a bare one', async () => {
    const wrapped = { job: null, snapshot: snap('claude', '2026-12-06T11:00:00.000Z', [session, week]) };
    assert.deepEqual(readSnapshot(wrapped)?.buckets, [session, week]);
    assert.equal(readSnapshot({ job: null, snapshot: { ...wrapped.snapshot, version: 2 } }), null);
    const dir = storeWith({
      [key('a')]: wrapped,
      [key('c')]: snap('codex', '2026-12-05T11:00:00.000Z', [
        { bucket: 'default:secondary', usedPercent: 5, windowMinutes: 43200, resetsAt: null },
      ]),
    });
    const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
    const store = new Store(':memory:', undefined, { home });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { usageStore: dir });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    try {
      assert.deepEqual(
        readAllowances(dir).map((s) => s.provider),
        ['claude', 'codex'],
      );
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: 'Bearer ' + token } });
      const body = await res.json();
      assert.equal(body.state, 'ready');
      assert.deepEqual(
        body.providers.map((p: { provider: string }) => p.provider),
        ['claude', 'codex'],
      );
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('GET /api/usage serves the rings from the configured store, or says why not', async () => {
    const dir = storeWith({ [key('b')]: snap('claude', '2026-12-06T11:00:00.000Z', [session, week]) });
    const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
    const store = new Store(':memory:', undefined, { home });
    const token = 'u'.repeat(32);
    const ask = async (usageStore: string) => {
      const server = makeServer(store, token, { usageStore });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
      const port = (server.address() as { port: number }).port;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/usage`, {
          headers: { authorization: 'Bearer ' + token },
        });
        return [res.status, await res.json()] as const;
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
      }
    };
    try {
      const [status, body] = await ask(dir);
      assert.equal(status, 200);
      assert.equal(body.state, 'ready');
      assert.deepEqual(
        body.providers[0].windows.map((w: { letter: string }) => w.letter),
        ['S', 'W'],
      );
      const [, missing] = await ask(join(dir, 'nowhere'));
      assert.equal(missing.state, 'unavailable');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('B-439-T02: the time left to a reset is a short label, two units at most', () => {
    const at = (minutes: number) => new Date(NOW + minutes * 60000).toISOString();
    assert.equal(timeLeft(at(5 * 1440 + 14 * 60 + 20), NOW), '5d 14h');
    assert.equal(timeLeft(at(2 * 60 + 30), NOW), '2h 30m');
    assert.equal(timeLeft(at(12), NOW), '12m');
    assert.equal(timeLeft(at(0), NOW), '0m');
    assert.equal(timeLeft(at(-30), NOW), '0m', 'a reset in the past is never negative');
  });
});

describe('B-439-T05: the Claude API credit, spent and left per grant', () => {
  const grants = [
    { name: 'API credit (Ultra)', usd: 167.65, expires: '2027-01-13' },
    { name: 'API credit (Max)', usd: 100, expires: '2026-12-25', usedUsd: 98.49, asOf: '2026-12-19T12:45:00.000Z' },
  ];
  it('lists each grant by expiry with dollars spent and left; recorded spend since the reading drains the earliest first', () => {
    const view = apiGrantView(grants, (asOf) => (asOf ? 1 : 3), NOW);
    assert.deepEqual(view, [
      { name: 'API credit (Max)', usd: 100, expires: '2026-12-25', spentUsd: 99.49, leftUsd: 0.51, expired: false },
      { name: 'API credit (Ultra)', usd: 167.65, expires: '2027-01-13', spentUsd: 0, leftUsd: 167.65, expired: false },
    ]);
  });
  it('a grant without its own reading starts at the newest reading: spend before it is already in that figure', () => {
    // $3 recorded in all, $1 of it after the Max reading: the $2 before is inside Max's 98.49, never charged to Ultra.
    const spent = (asOf?: string) => (asOf === undefined ? 3 : asOf < '2026-12-19T12:45:00.000Z' ? 2 : 1);
    const [max, ultra] = apiGrantView(grants, spent, NOW);
    assert.deepEqual([max!.spentUsd, ultra!.spentUsd, ultra!.leftUsd], [99.49, 0, 167.65]);
    // Once Max is used up, the rest after the reading goes to Ultra: $3 after the reading, $1.51 to Max, $1.49 to Ultra.
    const [, later] = apiGrantView(grants, (asOf) => (asOf === undefined ? 5 : 3), NOW);
    assert.equal(later!.spentUsd, 1.49);
  });
  it('an expired grant is left out and takes no spend', () => {
    const view = apiGrantView(grants, () => 5, Date.parse('2026-12-26T00:00:00.000Z'));
    assert.deepEqual(
      view.map((g) => [g.name, g.spentUsd, g.leftUsd]),
      [['API credit (Ultra)', 5, 162.65]],
    );
  });
  it('validates config grants', () => {
    const ok = validateApiCredit({ jobUsd: 1, dayUsd: 5, grants });
    assert.equal(ok.grants?.length, 2);
    for (const bad of [
      { name: '', usd: 1, expires: '2027-01-13' },
      { name: 'x', usd: -1, expires: '2027-01-13' },
      { name: 'x', usd: 1, expires: 'soon' },
      { name: 'x', usd: 1, expires: '2027-01-13', extra: 1 },
    ])
      assert.throws(() => validateApiCredit({ jobUsd: 1, dayUsd: 5, grants: [bad] }), /Invalid apiCredit/);
  });
  it('the served usage view carries the grants', () => {
    const view = usageView([], NOW, new Map(), grants, () => 0);
    assert.equal(view.state === 'ready' && view.apiCredit.length, 2);
  });
});
