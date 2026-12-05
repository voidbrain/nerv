// F-166-T03: Launch on the Summary tab proposes a coding job that runs a review's procedure in its repository.
// Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reviewJob } from '../src/workshop-health.ts';

describe('F-166-T03 a review launches as a coding job', () => {
  it("names the review's procedure and stops before pushing", () => {
    for (const [kind, procedure] of [
      ['audit', 'docs/agents/audit.md'],
      ['maintenance', 'docs/agents/maintenance.md'],
      ['token', 'docs/agents/rule-review.md'],
      ['architecture', 'docs/agents/architecture-review.md'],
      ['skills', 'docs/agents/skills.md'],
    ]) {
      const job = reviewJob('alpha', kind);
      assert.ok(job, kind);
      assert.equal(job.tool, 'coding.start_job');
      assert.equal(job.args.repoId, 'alpha');
      assert.equal(job.args.agent, 'claude');
      assert.ok(job.args.prompt.includes(procedure), `${kind} names ${procedure}`);
      assert.match(job.args.prompt, /do not push or open a pull request/);
      assert.ok(job.request.length > 0);
    }
  });
  it('has no job for a review kind without a known procedure, nor for a malformed repository', () => {
    assert.equal(reviewJob('alpha', 'unknown-kind'), null);
    assert.equal(reviewJob('../x', 'audit'), null);
  });
});
