// F-260-T04: one reading of GitHub: works, slow, down or not read; what runs and waits; whose turn it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubState } from '../src/github-state.ts';
import type { ServiceStatus } from '../src/service-status.ts';

const NOW = Date.parse('2030-01-15T14:00:00Z');
const status = (state: ServiceStatus['state'], incident: string | null = null): ServiceStatus => ({
  id: 'github',
  name: 'GitHub',
  state,
  description: state === 'ok' ? 'All Systems Operational' : 'Partial System Outage',
  incident,
  checked: '2030-01-15T13:58:00.000Z',
});
const checks = (waiting: number, running: number, oldest: number | null = null) => ({
  waiting,
  running,
  oldest,
  readAt: NOW - 60_000,
});

test('F-260-T04: works: GitHub says ok and nothing waits, nobody has the turn', () => {
  const s = githubState({ service: status('ok'), checks: checks(0, 3), ours: { waiting: 0, projects: [] }, now: NOW });
  assert.equal(s.state, 'works');
  assert.equal(s.turn, 'nobody');
  assert.equal(s.running, 3);
});

test('F-260-T04: slow: the incident is named, 56 checks wait, the oldest wait is told, and it is GitHub’s turn', () => {
  const s = githubState({
    service: status('minor', 'Delays in Actions workflow runs'),
    checks: checks(56, 4, NOW - 25 * 60_000),
    ours: { waiting: 6, projects: ['nerv'] },
    now: NOW,
  });
  assert.equal(s.state, 'slow');
  assert.equal(s.incident, 'Delays in Actions workflow runs');
  assert.equal(s.turn, 'github');
  assert.equal(s.waiting, 56);
  assert.equal(s.oldestWaitMs, 25 * 60_000);
  assert.match(s.line, /Delays in Actions workflow runs/);
  assert.match(s.line, /56/);
});

test('F-260-T04: down: GitHub reports a major outage, and it is GitHub’s turn even when nothing waits', () => {
  const s = githubState({
    service: status('major', 'Actions is down'),
    checks: checks(0, 0),
    ours: { waiting: 0, projects: [] },
    now: NOW,
  });
  assert.equal(s.state, 'down');
  assert.equal(s.turn, 'github');
});

test('F-260-T04: our own load: GitHub is fine but our own pull requests fill the line, and the projects are named', () => {
  const s = githubState({
    service: status('ok'),
    checks: checks(50, 10, NOW - 5 * 60_000),
    ours: { waiting: 45, projects: ['nerv', 'bricks'] },
    now: NOW,
  });
  assert.equal(s.state, 'slow');
  assert.equal(s.turn, 'ours');
  assert.deepEqual(s.projects, ['nerv', 'bricks']);
  assert.match(s.line, /nerv, bricks/);
});

test('F-260-T04: not read: the status page unknown says "not read" with the time, never an old state as today’s', () => {
  const s = githubState({
    service: { ...status('unknown'), description: null },
    checks: checks(0, 0),
    ours: { waiting: 0, projects: [] },
    now: NOW,
  });
  assert.equal(s.state, 'not read');
  assert.equal(s.turn, 'nobody');
  assert.match(s.line, /not read/);
  assert.match(s.line, /2030-01-15T13:58:00/);
});

test('F-260-T04: not read: no check count at all is "not read" with the last reading, not zero', () => {
  const s = githubState({
    service: status('ok'),
    checks: null,
    ours: { waiting: 0, projects: [] },
    now: NOW,
    checksLastRead: NOW - 3_600_000,
  });
  assert.equal(s.state, 'not read');
  assert.equal(s.waiting, null);
  assert.equal(s.checksReadAt, NOW - 3_600_000);
});
