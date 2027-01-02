// F-256-T24: what belongs to no project is a duty with its last run: each repository gets an outcome, each setting
// somebody who looks at it. Invented repositories and settings.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readConfig } from '../src/config.ts';
import { DUTIES, looksAt } from '../src/keeper-duties.ts';
import { readRoleTimes } from '../src/role-times.ts';
import { SolutionLook, solutionReaders } from '../src/solution-look.ts';
import { at, keeperWorld } from './fixtures/keeper-round.ts';

const FIRST = '2030-03-10T09:30:00Z';
const repo = (name: string, isArchived = false) => ({
  name,
  pushedAt: '2030-03-01T00:00:00Z',
  isArchived,
  isFork: false,
});
const duty = (db: DatabaseSync, now: string) =>
  readRoleTimes(db, { now: at(now), projects: ['alpha'], commit: () => true }).duties['solution-look']!;

/** The round with the real readers: a home folder with invented settings, and a GitHub that answers `github`. */
function solution(github: () => unknown) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-solution-'));
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  for (const name of ['lost', 'lamp'])
    writeFileSync(join(home, 'Library', 'LaunchAgents', `com.voidbrain.${name}.plist`), '');
  const outside = (value: unknown) =>
    writeFileSync(join(home, 'config.json'), JSON.stringify({ outsideProjects: value }));
  const s = keeperWorld({
    solution: solutionReaders(
      async () => JSON.stringify(github()),
      () => readConfig(home),
      home,
    ),
  });
  const found = () => new SolutionLook(s.db).found().map((f) => `${f.name} ${f.since.slice(0, 10)}`);
  return { ...s, outside, found, close: () => rmSync(home, { recursive: true, force: true }) };
}

test('F-256-T24: the look for the solution is a duty of the project keeper, and no look of a single project', () => {
  const d = DUTIES.find((x) => x.id === 'solution-look');
  assert.deepEqual([d?.role, d?.by, d?.look], ['project-keeper', 'code', 'daily']);
  assert.ok(!looksAt('alpha').some((x) => (x.id as string) === 'solution-look'));
});

test('F-256-T24: a repository leaves the findings once it is listed, archived or left out with a reason', async () => {
  let github = [repo('Alpha'), repo('stray'), repo('toy'), repo('draft')];
  const s = solution(() => github);
  try {
    s.outside({ repositories: { Toy: 'A present for a friend' } });
    await s.tick(FIRST);
    const settings = ['com.voidbrain.lamp.plist 2030-03-10', 'com.voidbrain.lost.plist 2030-03-10'];
    assert.deepEqual(s.found(), ['draft 2030-03-10', 'stray 2030-03-10', ...settings]);
    assert.deepEqual(duty(s.db, FIRST), {
      at: at(FIRST).toISOString(),
      result: 'found',
      read: 0,
      unread: 0,
      found: 4,
      next: null,
      since: at(FIRST).toISOString(),
    });
    github = [repo('Alpha'), repo('stray'), repo('toy'), repo('draft', true)];
    await s.tick('2030-03-11T09:30:00Z');
    assert.deepEqual(s.found(), ['stray 2030-03-10', ...settings], 'it keeps its first day');
    assert.equal(duty(s.db, '2030-03-11T09:30:00Z').since, at(FIRST).toISOString());
  } finally {
    s.close();
  }
});

test('F-256-T24: a setting nobody looks at is a finding; one with a role that is filled and a time is not', async () => {
  const s = solution(() => []);
  try {
    s.outside({
      settings: {
        'com.voidbrain.lost.plist': { who: 'owner', when: 'monthly' },
        // Nobody carries that role out yet, so nobody looks.
        'com.voidbrain.lamp.plist': { who: 'kaji', when: 'weekly' },
      },
    });
    await s.tick(FIRST);
    assert.deepEqual(s.found(), ['com.voidbrain.lamp.plist 2030-03-10']);
    assert.match(s.told[0]!, /nobody looks at: com\.voidbrain\.lamp\.plist\./);
    s.outside({
      settings: {
        'com.voidbrain.lost.plist': { who: 'owner', when: 'monthly' },
        'com.voidbrain.lamp.plist': { who: 'machine-keeper', when: 'hourly' },
      },
    });
    await s.tick('2030-03-11T09:30:00Z');
    assert.deepEqual(s.found(), []);
    assert.equal(duty(s.db, '2030-03-11T10:00:00Z').result, 'done');
    // The look stopped: a day and a half later it is late.
    assert.equal(duty(s.db, '2030-03-13T09:30:00Z').result, 'late');
  } finally {
    s.close();
  }
});

test('F-256-T24: what could not be read is said and never done', async () => {
  const s = solution(() => {
    throw new Error('HTTP 403: a right is missing');
  });
  try {
    s.outside({
      settings: {
        'com.voidbrain.lost.plist': { who: 'owner', when: 'monthly' },
        'com.voidbrain.lamp.plist': { who: 'owner', when: 'monthly' },
      },
    });
    await s.tick(FIRST);
    const last = duty(s.db, FIRST);
    assert.deepEqual([last.result, last.why], ['partly', 'HTTP 403: a right is missing']);
    s.outside('nothing');
    await s.tick('2030-03-11T09:30:00Z');
    assert.equal(duty(s.db, '2030-03-11T09:30:00Z').result, 'failed', 'neither was read');
  } finally {
    s.close();
  }
});

test('F-256-T24: config.json refuses a repository without a reason and a setting without who and when', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-outside-'));
  try {
    for (const bad of [
      [],
      'x',
      { other: {} },
      { repositories: ['toy'] },
      { repositories: { toy: ' ' } },
      { repositories: { toy: true } },
      { settings: { a: 'owner' } },
      { settings: { a: { who: 'owner' } } },
      { settings: { a: { who: '', when: 'monthly' } } },
      { settings: { a: { who: 'owner', when: 'sometimes' } } },
      { settings: { a: { who: 'owner', when: 'monthly', value: 'x' } } },
    ]) {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ outsideProjects: bad }));
      assert.throws(() => readConfig(home), /Invalid outsideProjects/, JSON.stringify(bad));
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
