import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateAvailability } from '../src/update-availability.ts';
import type { AutoUpdateEvaluation, AutoUpdatePolicy } from '../src/update-policy.ts';
import { AutoUpdateScheduler } from '../src/update-scheduler.ts';

/** B-526: the announced update, a postponement and the day of the last check survive a restart of the service. */
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const enabled: AutoUpdatePolicy = { enabled: true, channels: ['main'], targets: ['NERV-01'] };
const at = (iso: string) => new Date(iso);
const availability = (status: UpdateAvailability['status']): UpdateAvailability => ({
  version: 1,
  channel: 'main',
  installedRevision: A,
  runningRevision: A,
  availableRevision: status === 'update-available' ? B : null,
  status,
  updateAvailable: status === 'update-available',
  restartRequired: false,
  checkedAt: '2026-11-16T19:00:00.000Z',
});

/** One process of the service: a new call is a restart over the same state file. */
function boot(stateFile: string, status: () => UpdateAvailability['status']) {
  const notices: string[] = [];
  const checks: string[] = [];
  const evaluations: (string | undefined)[] = [];
  const scheduler = new AutoUpdateScheduler({
    readPolicy: () => enabled,
    check: async (channel) => {
      checks.push(channel);
      return availability(status());
    },
    evaluate: async (input) => {
      evaluations.push(input.revision);
      const done: AutoUpdateEvaluation = {
        outcome: 'completed',
        enabled: true,
        target: input.target,
        channel: 'main',
        revision: input.revision ?? null,
        reasons: [],
        recovery: [],
      };
      return done;
    },
    notify: (message) => {
      notices.push(message);
    },
    settings: () => ({ timeZone: 'Europe/Rome', language: 'en', target: 'NERV-01' }),
    stateFile,
  });
  return { scheduler, notices, checks, evaluations };
}

function withStateFile(run: (stateFile: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-scheduler-'));
  return run(join(dir, 'update-scheduler.json')).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('an update announced before a restart is applied at its announced time by the new scheduler', () =>
  withStateFile(async (file) => {
    const before = boot(file, () => 'update-available');
    assert.equal((await before.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    const after = boot(file, () => 'update-available');
    await after.scheduler.tick(at('2026-11-16T23:07:00Z'));
    assert.deepEqual(after.evaluations, []);
    assert.equal((await after.scheduler.tick(at('2026-11-17T02:00:00Z'))).action, 'evaluated');
    assert.deepEqual(after.evaluations, [B]);
  }));

test('a revision the base already contains is dropped after a restart, and the owner is told', () =>
  withStateFile(async (file) => {
    const before = boot(file, () => 'update-available');
    await before.scheduler.tick(at('2026-11-16T19:00:00Z'));
    const after = boot(file, () => 'up-to-date');
    await after.scheduler.tick(at('2026-11-16T23:07:00Z'));
    assert.equal(after.scheduler.state().scheduled, undefined);
    assert.match(after.notices.join('\n'), /already installed/);
    await after.scheduler.tick(at('2026-11-17T02:00:00Z'));
    assert.deepEqual(after.evaluations, []);
  }));

test('a postponement survives a restart', () =>
  withStateFile(async (file) => {
    const before = boot(file, () => 'update-available');
    await before.scheduler.tick(at('2026-11-16T19:00:00Z'));
    assert.equal(before.scheduler.postpone('wait', at('2026-11-16T19:30:00Z'))?.postponed, true);
    const after = boot(file, () => 'update-available');
    await after.scheduler.tick(at('2026-11-17T02:00:00Z'));
    assert.deepEqual(after.evaluations, []);
    await after.scheduler.tick(at('2026-11-18T02:00:00Z'));
    assert.deepEqual(after.evaluations, [B]);
  }));

test('the once-a-day check is not repeated by a restart', () =>
  withStateFile(async (file) => {
    const before = boot(file, () => 'up-to-date');
    await before.scheduler.tick(at('2026-11-16T19:00:00Z'));
    assert.equal(before.checks.length, 1);
    const after = boot(file, () => 'up-to-date');
    assert.equal((await after.scheduler.tick(at('2026-11-16T19:30:00Z'))).action, 'idle');
    assert.equal(after.checks.length, 0);
  }));
