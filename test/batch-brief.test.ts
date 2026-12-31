// F-185-T09: each batch starts with an instructions step, one brief from one template, before its first step.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { batchBrief, jobBrief } from '../src/batch-brief.ts';
import { QueueStore, queueBatchText } from '../src/queue-store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');
const REPORT = 'Landed: alpha:F-001-T01 #12\nFailed: none\nWaiting on the owner: none\nNext batch: none';

function node(id: string, placement: number): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:${stepId.slice(0, 5)}`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement,
    ownerKind: null,
    remainingHours: 1,
    agentHours: 1,
    ownerHours: null,
    estimate: 1,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

describe('F-185-T09 the batch brief', () => {
  it('names the steps in order, the repositories and every rule an agent is told today', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const b = q.freeze(2, ['alpha:F-001-T01', 'beta:F-002-T01', 'alpha:F-001-T02'], at);
    const text = batchBrief(b);
    assert.match(text, /^Q-02, batch 1: read this brief before step 1\./);
    assert.match(text, /1\. alpha:F-001-T01\n2\. beta:F-002-T01\n3\. alpha:F-001-T02\n/);
    assert.match(text, /Repositories: alpha, beta\./);
    for (const rule of [
      /git worktree/,
      /never edit, switch or pull the primary checkout/,
      /AGENTS\.md/,
      /session-start\.md/,
      /pull-requests\.md/,
      /docs\/agents\/<stack>\.md/,
      /docs\/work\/tasks\/<ID>\.json/,
      /"Failing test first", makes two commits in this order: first a commit holding only the failing test/,
      /Never one commit with test and source together/,
      /NERV sends back a "Failing test first" job whose commits do not/,
      /The fix is part of the same step, never a later one/,
      /STYLE-GUIDE\.md/,
      /Bricks first/,
      /npm run check:fast/,
      /git ls-tree -r --name-only origin\/<branch> -- docs\/work/,
      /landing queue/,
      /never merge/,
      /owner/,
      /force-push/,
      /by PID/,
      /node_modules, dist and \.angular\/cache/,
      /nerv queue 2 sweep/,
      /Landed, Failed, Waiting on the owner, Next batch/,
      /nerv queue 2 report --file/,
    ])
      assert.match(text, rule);
  });

  it('B-467-T06: a queue job is told the branch it is on, and nothing a job cannot do; the other rules stay', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const b = q.freeze(2, ['alpha:F-001-T01', 'beta:F-002-T01'], at);
    const text = jobBrief(b);
    assert.match(text, /^Q-02, batch 1: read this brief before step 1\./);
    assert.match(text, /1\. alpha:F-001-T01\n2\. beta:F-002-T01\n/);
    assert.match(text, /your job is only the step it was started for/);
    // Review of part 1: opencode and agy jobs have no queue tools, and a job writes no batch report.
    assert.match(text, /without queue_progress, say done or skipped, with the reason, in your last message/);
    assert.match(text, /name the question in the skip note/);
    assert.doesNotMatch(text, /in the report/);
    const verify = structuredClone(b);
    verify.steps[0]!.brief = 'verify and close';
    assert.match(jobBrief(verify), /name that item in the step and in your note/);
    assert.match(batchBrief(verify), /name that item in the step and the report/);
    // F-256-T57: check:rules refuses a step that says it is done and stays implemented, so the job closes what it verified.
    assert.match(jobBrief(verify), /When every item is met on main, close the step: status "closed", 0 hours/);
    assert.match(jobBrief(verify), /"No actual: <reason>"/);
    assert.match(jobBrief(verify), /npm run work:close -- <record>/);
    assert.match(jobBrief(verify), /what is left and who does it/);
    // Without a note the PR of a job stays a draft that nobody reads.
    assert.match(text, /npm run new -- note <RECORD> --text/);
    assert.doesNotMatch(batchBrief(verify), /close the step: status/);
    assert.match(text, /coding\/<job>/);
    assert.match(text, /NERV pushes, opens the PR and adds its number/);
    for (const no of [/queue\/q2-b1/, /--pr/, /nerv queue 2/, /one per repository for the batch/, /closing sweep \(/])
      assert.doesNotMatch(text, no);
    for (const rule of [
      /never edit, switch or pull the primary checkout/,
      /never touch a live service/,
      /AGENTS\.md/,
      /docs\/work\/tasks\/<ID>\.json/,
      /when it asks the owner a question with no recorded answer/,
      /makes two commits in this order/,
      /STYLE-GUIDE\.md/,
      /npm run check:fast/,
      /git ls-tree -r --name-only/,
      /Never force-push, never print secrets/,
      /by PID/,
    ])
      assert.match(text, rule);
    // An agent outside a job still makes its own branch and PR.
    assert.match(batchBrief(b), /one branch for the batch \(queue\/q2-b1\)/);
    assert.match(batchBrief(b), /nerv queue 2 done STEP --pr N/);
  });

  it('a generated batch starts with the instructions step and ends with the closing sweep', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [node('alpha:F-001-T01', 1), node('alpha:F-001-T02', 2)];
    const { batch } = q.next(1, nodes, at);
    const lines = queueBatchText(batch, 1, null, q.closing(1)).split('\n');
    const first = lines.findIndex((l) => /^\d+\. /.test(l));
    assert.equal(lines[first], '0. Instructions: read `nerv queue 1 brief` before step 1');
    assert.match(lines[first + 1]!, /^1\. \[ \] alpha:F-001-T01/);
    assert.match(lines.at(-2)!, /^Closing sweep: open/);
    assert.match(lines.at(-1)!, /^Report: not written/);
    for (const s of batch!.steps) q.progress(1, s.step, { state: 'done', pr: 7 }, at);
    q.sweep(1, 'done', '#8', at);
    q.report(1, REPORT, at);
    assert.match(batchBrief(q.current(1)!), /1\. alpha:F-001-T01\n2\. alpha:F-001-T02\n/);
  });
});

describe('what a job is told about its record (F-185-T62)', () => {
  const text = jobBrief({ queue: 1, batch: 7, steps: [{ step: 'nerv:F-001-T01', status: 'open' }] } as never);
  it('asks for 0 hours on a finished step, and for the note under the record, never the step', () => {
    assert.match(text, /status "implemented", 0 agent hours/);
    assert.doesNotMatch(text, /with the hours that remain/);
    assert.match(text, /new -- note <RECORD>/);
    assert.match(text, /a note under its record, not the step/);
  });
  // The night to 2026-12-31: five jobs put a good step aside because a reader has to approve it.
  it('does not let a job put a step aside for a reader who comes later, or for a detail left open', () => {
    assert.match(text, /An approval by a reader is no such reason: NERV has your PR read later/);
    assert.match(text, /open details: choose the smallest that fits and say what you chose/);
  });
  it('asks that a part is used before it counts as built, and says what an unfinished step gets', () => {
    assert.match(text, /A part lands with its first use/);
    assert.match(text, /it stays "planned" with its remaining hours/);
  });
  it('the quick check a job runs also refuses a part nothing uses', () => {
    const scripts = (
      JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    assert.match(scripts['check:fast']!, /npm run check:conventions( |$)/);
  });
});
