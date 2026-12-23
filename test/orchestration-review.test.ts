// F-193-T04 (docs/decisions/specialist-orchestration.md §1, §4): a piece's coder turn and a separate reviewer turn.
// The reviewer approves, asks for changes (a fresh coder turn, up to maxReviewRounds) or escalates; the coder never
// approves itself. In-memory databases only; invented plans and stub turns.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ItemLockManager } from '../src/item-locks.ts';
import { ModelBudget } from '../src/model-budget.ts';
import { ORCHESTRATION_SCHEMA, OrchestrationStore } from '../src/orchestration-store.ts';
import { OrchestrationRunner } from '../src/orchestration-runner.ts';
import { reviewedPiece, type CoderTurn, type ReviewerTurn } from '../src/orchestration-review.ts';

function setup(coder: CoderTurn, reviewer: ReviewerTurn, limits?: { maxReviewRounds: number }) {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  const store = new OrchestrationStore(db);
  const runner = new OrchestrationRunner({
    store,
    budget: new ModelBudget({ default: 2 }),
    locks: new ItemLockManager(),
    model: 'local-model',
    execute: reviewedPiece({ coder, reviewer }),
  });
  const plan = { pieces: [{ id: 'a', goal: 'Do a', dependsOn: [], items: ['k1'], domain: 'fpv' }] };
  const run = store.createRun({ sortieId: 's1', plan, ...(limits ? { limits } : {}) });
  return { store, runner, run };
}
const chunk = (store: OrchestrationStore, run: string) => store.run(run)!.chunks[0]!;
const verdicts = (store: OrchestrationStore, run: string) => store.handoffs(run, 'a').map((h) => h.verdict);

test('F-193-T04: the coder codes, a separate reviewer approves, and the run completes', async () => {
  const seen: string[] = [];
  const { store, runner, run } = setup(
    async (input) => {
      seen.push(`coder:${input.round}:${input.findings ?? 'none'}`);
      assert.equal(input.domain, 'fpv', 'the coder runs as the piece’s domain pilot');
      assert.deepEqual(input.itemKeys, ['k1'], 'the coder’s scope is the piece’s item keys');
      return { summary: 'Changed one file.' };
    },
    async (input) => {
      seen.push(`reviewer:${input.round}`);
      assert.equal(input.coderSummary, 'Changed one file.');
      return { verdict: 'approve', summary: 'Looks right.' };
    },
  );
  assert.equal(await runner.run(run), 'completed');
  assert.deepEqual(seen, ['coder:0:none', 'reviewer:0']);
  assert.deepEqual(verdicts(store, run), [null, 'approve']);
});

test('F-193-T04: the reviewer gets no way to change anything: only the coder’s output and the acceptance', async () => {
  const { runner, run } = setup(
    async () => ({ summary: 'Done.' }),
    async (input) => {
      assert.deepEqual(Object.keys(input).sort(), [
        'artifactRefs',
        'chunkId',
        'coderSummary',
        'domain',
        'goal',
        'itemKeys',
        'round',
        'signal',
      ]);
      return { verdict: 'approve', summary: 'ok' };
    },
  );
  assert.equal(await runner.run(run), 'completed');
});

test('F-193-T04: request_changes sends the findings to a fresh coder turn, then the reviewer approves', async () => {
  const findings: (string | undefined)[] = [];
  let reviews = 0;
  const { store, runner, run } = setup(
    async (input) => {
      findings.push(input.findings);
      return { summary: `Attempt ${input.round}.` };
    },
    async () =>
      ++reviews === 1
        ? { verdict: 'request_changes', summary: 'Add the missing test.' }
        : { verdict: 'approve', summary: 'Good now.' },
  );
  assert.equal(await runner.run(run), 'completed');
  assert.deepEqual(findings, [undefined, 'Add the missing test.']);
  assert.equal(chunk(store, run).round, 1);
  assert.deepEqual(verdicts(store, run), [null, 'request_changes', null, 'approve']);
});

test('F-193-T04: after maxReviewRounds of changes the piece is blocked: review_budget_exhausted', async () => {
  let coded = 0;
  const { store, runner, run } = setup(
    async () => ({ summary: `Attempt ${++coded}.` }),
    async () => ({ verdict: 'request_changes', summary: 'Still wrong.' }),
    { maxReviewRounds: 2 },
  );
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(coded, 3, 'one first turn and two refinements');
  assert.equal(chunk(store, run).status, 'blocked');
  assert.equal(chunk(store, run).reason, 'review_budget_exhausted');
});

test('F-193-T04: the default budget is 3 review rounds', async () => {
  let coded = 0;
  const { store, runner, run } = setup(
    async () => ({ summary: `Attempt ${++coded}.` }),
    async () => ({ verdict: 'request_changes', summary: 'No.' }),
  );
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(coded, 4);
  assert.equal(chunk(store, run).reason, 'review_budget_exhausted');
});

test('F-193-T04: escalate blocks the piece for the owner with the reviewer’s findings', async () => {
  const { store, runner, run } = setup(
    async () => ({ summary: 'Done.' }),
    async () => ({ verdict: 'escalate', summary: 'This changes a gated action.' }),
  );
  assert.equal(await runner.run(run), 'blocked');
  assert.equal(chunk(store, run).reason, 'owner_decision_required');
  const last = store.handoffs(run, 'a').at(-1)!;
  assert.equal(last.verdict, 'escalate');
  assert.equal(last.to, 'owner');
  assert.equal(last.summary, 'This changes a gated action.');
});

test('F-193-T04: an unknown verdict fails the piece instead of approving it', async () => {
  const { store, runner, run } = setup(
    async () => ({ summary: 'Done.' }),
    async () => ({ verdict: 'lgtm', summary: 'fine' }) as never,
  );
  assert.equal(await runner.run(run), 'failed');
  assert.equal(chunk(store, run).reason, 'step_failed');
});

test('F-193-T04: the coder’s mutating call is marked before it runs, and the reviewer’s turn is not', async () => {
  const { store, runner, run } = setup(
    async (input) => {
      input.mutationStarted();
      return { summary: 'Done.' };
    },
    async () => ({ verdict: 'approve', summary: 'ok' }),
  );
  assert.equal(await runner.run(run), 'completed');
  assert.equal(chunk(store, run).mutationStartedAt, null, 'the coder’s handoff closes its mutation window');
});
