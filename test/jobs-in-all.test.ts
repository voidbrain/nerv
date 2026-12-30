// F-239-T06: at most five coding jobs at once over all repositories; the sixth waits with a named cause, from a queue's
// start, a lane's, the supervisor's pass and the owner's own press. Real store tables, invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { EvaJobs, EvaLockedError } from '../src/eva-jobs.ts';
import { neighboursOf } from '../src/job-neighbours.ts';
import { jobWaitText, linePlaceText, numberLine } from '../src/job-rules.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { BesideJobs } from '../src/queue-beside.ts';

const five = () => {
  const db = new DatabaseSync(':memory:');
  const jobs = new EvaJobs(db);
  const ids = [1, 2, 3, 4, 5].map((n) => `coding-f-00${n}-t01-0a1b2c3d`);
  ids.forEach((id, i) => jobs.begin({ id, sortieId: 's', key: `coding:r${i + 1}`, hash: 'x' }));
  return { db, jobs, ids };
};
const node = { id: 'r6:F-100-T01', repo: 'r6', stepId: 'F-100-T01', areas: [] } as unknown as WorkGraphNode;

describe('F-239-T06: five coding jobs at once over all repositories', () => {
  it('a sixth start of a queue or a lane waits, and starts once one ends', () => {
    const { db, jobs, ids } = five();
    const n = neighboursOf({ db, allowlist: () => [], jobsPerRepo: () => 3 });
    const wait = n.wait('r6', { job: '', step: 'F-100-T01' }, true);
    assert.equal(wait?.cause, 'jobs-all');
    assert.equal(jobWaitText(wait!, 'en'), 'all 5 places for coding jobs and reviews are taken, in every project');
    assert.equal(
      jobWaitText(wait!, 'it'),
      'tutti i 5 posti per job di codice e revisioni sono presi, in ogni progetto',
    );
    jobs.finish(ids[0]!, 'completed');
    assert.equal(n.wait('r6', { job: '', step: 'F-100-T01' }, true), null);
  });

  it("the supervisor's pass holds the step of a sixth with the same cause", () => {
    const { db, jobs, ids } = five();
    const beside = new BesideJobs({ db, repos: () => ['r6'], jobsPerRepo: () => 3 });
    assert.equal(beside.held(node, [], new Date())?.cause, 'jobs-all');
    jobs.finish(ids[4]!, 'completed');
    assert.equal(beside.held(node, [], new Date()), null);
  });

  it('names its place in line in English and Italian', () => {
    assert.equal(linePlaceText(2, 'en'), 'place 2 in line');
    assert.equal(linePlaceText(2, 'it'), 'posto 2 in coda');
    const queues = [
      { wait: 'a', causes: ['jobs-all'] },
      { wait: 'b', causes: ['pr-limit'] },
      { wait: 'c', causes: ['jobs-all'] },
    ];
    numberLine(queues, 'en');
    assert.deepEqual(
      queues.map((q) => q.wait),
      ['a (place 1 in line)', 'b', 'c (place 2 in line)'],
    );
  });

  it("the owner's own press in a free repository is refused, not run", () => {
    const { jobs } = five();
    assert.throws(
      () =>
        jobs.begin(
          { id: 'coding-f-100-t01-0a1b2c3d', sortieId: 's', key: 'coding:r6', hash: 'x' },
          new Date(),
          () => 'x',
        ),
      EvaLockedError,
    );
  });
});
