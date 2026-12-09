// F-164-T05 (owner 2026-12-05: "will a 'working on this' status on the working cards be useful? updated? honest?"):
// a step shows it is being worked on only from evidence, naming its source: a NERV coding job running on it, a live
// claim lease, or an open PR naming it. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workingMarker } from '../src/working-marker.ts';

type Node = Parameters<typeof workingMarker>[0];
type Job = Parameters<typeof workingMarker>[1][number];
type Claim = NonNullable<Node['claim']>;
const NOW = new Date('2026-12-08T12:00:00Z');
const node = (over: Partial<Node> = {}): Node => ({
  id: 'alpha:F-001-T01',
  state: 'available',
  claim: null,
  prs: [],
  ...over,
});
const job = (over: Partial<Job> = {}): Job => ({
  jobId: 'job-7',
  repoId: 'alpha',
  stepId: 'F-001-T01',
  agent: 'claude',
  started: '2026-12-08T10:42:00Z',
  state: 'running',
  ...over,
});
const claim = (over: Partial<Claim> = {}): Claim => ({
  owner: 'session-a',
  branch: null,
  since: '2026-12-08T11:55:00Z',
  expires: '2026-12-08T12:30:00Z',
  ...over,
});

test('a running NERV job on the step names its job, agent and start', () => {
  assert.deepEqual(workingMarker(node(), [job()], NOW), {
    source: 'job',
    job: 'job-7',
    agent: 'claude',
    since: '2026-12-08T10:42:00Z',
  });
});

test('a finished job, or a job on another step, shows nothing', () => {
  assert.equal(workingMarker(node(), [job({ state: 'completed' })], NOW), null);
  assert.equal(workingMarker(node(), [job({ stepId: 'F-001-T02' })], NOW), null);
  assert.equal(workingMarker(node(), [job({ repoId: 'beta' })], NOW), null);
});

test('the newest running job wins when two run on the step', () => {
  const older = job({ jobId: 'job-1', started: '2026-12-08T09:00:00Z' });
  assert.equal(workingMarker(node(), [older, job()], NOW)?.source === 'job' && 'job-7', 'job-7');
});

test('a live claim names its owner and since; an expired lease drops it', () => {
  assert.deepEqual(workingMarker(node({ claim: claim() }), [], NOW), {
    source: 'claim',
    owner: 'session-a',
    since: '2026-12-08T11:55:00Z',
  });
  assert.equal(workingMarker(node({ claim: claim({ expires: '2026-12-08T11:59:59Z' }) }), [], NOW), null);
});

test('an open PR naming the step shows its number; merged or closed PRs do not', () => {
  const prs = [
    { number: 3, state: 'merged', ci: null },
    { number: 9, state: 'open', ci: 'pending' },
  ];
  assert.deepEqual(workingMarker(node({ prs }), [], NOW), { source: 'pr', pr: 9 });
  assert.equal(workingMarker(node({ prs: [{ number: 3, state: 'closed', ci: null }] }), [], NOW), null);
});

test('a job outranks a claim, and a claim outranks a PR', () => {
  const both = node({ claim: claim(), prs: [{ number: 9, state: 'open', ci: null }] });
  assert.equal(workingMarker(both, [job()], NOW)?.source, 'job');
  assert.equal(workingMarker(both, [], NOW)?.source, 'claim');
});

test('a done step shows nothing, whatever the evidence', () => {
  assert.equal(workingMarker(node({ state: 'done', claim: claim() }), [job()], NOW), null);
});
