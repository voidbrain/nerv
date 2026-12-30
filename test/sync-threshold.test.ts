// F-110-T08 (owner decision F-110-T07, b): the Sync Ratio threshold is a setting. Raising it saves at once; lowering it
// asks for the owner's card. Either way scrolls.json keeps its other rules and its mode, and the running gate uses the
// saved value with no restart. A real Store on a throwaway data home; invented rules only.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { readScrolls } from '../src/config.ts';
import { writeSyncThreshold } from '../src/sync-threshold.ts';
import { Store } from '../src/store.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});
const home = (rules?: object, mode = 0o600) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-sync-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  if (rules) {
    writeFileSync(join(dir, 'scrolls.json'), JSON.stringify(rules));
    chmodSync(join(dir, 'scrolls.json'), mode);
  }
  return dir;
};
const open = (dir: string) => {
  const store = new Store(':memory:', readScrolls(dir), { home: dir });
  cleanup.push(() => store.close());
  return store;
};
const saved = (dir: string) => JSON.parse(readFileSync(join(dir, 'scrolls.json'), 'utf8')) as Record<string, unknown>;
const pending = (store: Store) =>
  (
    store.db
      .prepare('SELECT x.tool FROM actions x JOIN approvals a ON a.action_id = x.id WHERE a.decision IS NULL')
      .all() as { tool: string }[]
  ).map((r) => r.tool);

describe('F-110-T08 writeSyncThreshold', () => {
  it('keeps the other rules and the file mode', () => {
    const dir = home({ deny: ['mail.send'], budget: 2 }, 0o640);
    writeSyncThreshold(dir, 90);
    assert.deepEqual(saved(dir), { deny: ['mail.send'], budget: 2, syncThreshold: 90 });
    assert.equal(statSync(join(dir, 'scrolls.json')).mode & 0o777, 0o640);
    assert.equal(readScrolls(dir).policy.syncThreshold, 90);
  });
  it('makes a private file when there is none', () => {
    const dir = home();
    writeSyncThreshold(dir, 70);
    assert.deepEqual(saved(dir), { syncThreshold: 70 });
    assert.equal(statSync(join(dir, 'scrolls.json')).mode & 0o777, 0o600);
  });
  it('refuses what is not a whole number from 0 to 100, and a file others can write', () => {
    const dir = home({ deny: [] });
    for (const bad of [-1, 101, 80.5, '80', NaN, null, undefined]) assert.throws(() => writeSyncThreshold(dir, bad));
    assert.deepEqual(saved(dir), { deny: [] });
    const open_ = home({ deny: [] }, 0o666);
    assert.throws(() => writeSyncThreshold(open_, 50), /writable by others/);
  });
});

describe('F-110-T08 through the nervous process', () => {
  it('saves a raise, holds a lowering for a card, and refuses what is not a whole number from 0 to 100', async () => {
    const dir = home({ deny: ['mail.send'], syncThreshold: 70 });
    const { Runtime } = await import('../src/runtime.ts');
    const runtime = new Runtime(join(dir, 'nerv.sqlite'), undefined, dir);
    cleanup.push(() => void runtime.close());
    await runtime.ready();
    const call = (value: unknown) =>
      runtime.nervous.call('policy.setSyncThreshold', { value }) as Promise<{
        syncThreshold: number;
        pending?: string;
      }>;
    assert.deepEqual(await call(75), { syncThreshold: 75 });
    assert.equal(saved(dir).syncThreshold, 75);
    const lowered = await call(40);
    assert.equal(lowered.syncThreshold, 75);
    assert.ok(lowered.pending);
    assert.equal(saved(dir).syncThreshold, 75);
    for (const bad of [101, -1, 50.5, '50']) await assert.rejects(call(bad));
    assert.deepEqual(saved(dir), { deny: ['mail.send'], syncThreshold: 75 });
  });
});

describe('F-110-T08 changing the threshold', () => {
  it('saves a raise at once and the running gate uses it', () => {
    const dir = home({ deny: ['mail.send'], syncThreshold: 70 });
    const store = open(dir);
    assert.deepEqual(store.changeSyncThreshold(85), { syncThreshold: 85 });
    assert.equal(store.ledger.policy.syncThreshold, 85);
    assert.deepEqual(saved(dir), { deny: ['mail.send'], syncThreshold: 85 });
    assert.deepEqual(pending(store), []);
  });
  it('asks for a card on a lowering and saves nothing until it is approved', () => {
    const dir = home({ syncThreshold: 90 });
    const store = open(dir);
    const out = store.changeSyncThreshold(60);
    assert.equal(out.syncThreshold, 90);
    assert.ok(out.pending);
    assert.deepEqual(pending(store), ['policy.lower_sync']);
    assert.equal(store.ledger.policy.syncThreshold, 90);
    assert.equal(saved(dir).syncThreshold, 90);
    const done = store.decide(out.pending, 'approve', 'test');
    assert.equal(done.error, undefined);
    assert.equal(store.ledger.policy.syncThreshold, 60);
    assert.equal(saved(dir).syncThreshold, 60);
    assert.equal(readScrolls(dir).policy.syncThreshold, 60);
  });
  it('keeps the old value when the card is declined', () => {
    const dir = home({ syncThreshold: 90 });
    const store = open(dir);
    const { pending: card } = store.changeSyncThreshold(10);
    store.decide(card!, 'reject', 'test');
    assert.equal(store.ledger.policy.syncThreshold, 90);
    assert.equal(saved(dir).syncThreshold, 90);
  });
  it('refuses a card made for a value the threshold no longer has', () => {
    const dir = home({ syncThreshold: 90 });
    const store = open(dir);
    const { pending: card } = store.changeSyncThreshold(50);
    store.changeSyncThreshold(95);
    const done = store.decide(card!, 'approve', 'test');
    assert.ok(done.error);
    assert.equal(store.ledger.policy.syncThreshold, 95);
    assert.equal(saved(dir).syncThreshold, 95);
  });
  it('refuses invalid input and changes nothing', () => {
    const dir = home({ syncThreshold: 90 });
    const store = open(dir);
    for (const bad of [-1, 101, 80.5, '80', NaN, null, undefined]) assert.throws(() => store.changeSyncThreshold(bad));
    assert.equal(store.ledger.policy.syncThreshold, 90);
    assert.deepEqual(saved(dir), { syncThreshold: 90 });
    assert.deepEqual(pending(store), []);
  });
});
