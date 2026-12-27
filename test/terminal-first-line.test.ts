import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CodingRun } from '../src/coding-job-history.ts';
import { terminalFirstLine } from '../src/terminal-first-line.ts';

const run = (more: Partial<CodingRun> = {}): CodingRun => ({
  jobId: 'f-900-t02-1a2b',
  worktreeJob: 'f-900-t02-1a2b',
  repoId: 'relay',
  agent: 'claude',
  model: null,
  stepId: 'F-900-T02',
  title: 'Show the queue',
  started: '2026-12-27T10:00:00.000Z',
  state: 'completed',
  result: 'finished',
  ...more,
});
/** The line for these runs; `asked` gets what was asked of the history. */
const line = (runs: CodingRun[], language: 'en' | 'it' = 'en', folder = 'relay/job-f-900-t02-1a2b', claude = true) =>
  terminalFirstLine(folder, { runs: async () => runs, language: () => language, hasClaude: () => claude });

test('F-174-T89: the line names the step, the agent, the PR and how to start Claude, in both languages', async () => {
  const done = run({ pr: 12 });
  assert.equal(
    await line([done]),
    'NERV: F-900-T02, Show the queue. The agent has finished. PR #12. Type claude to start Claude here.',
  );
  assert.equal(
    await line([done], 'it'),
    "NERV: F-900-T02, Show the queue. L'agente ha finito. PR #12. Scrivi claude per avviare Claude qui.",
  );
  assert.equal(
    await line([run({ state: 'running', result: 'running' })]),
    'NERV: F-900-T02, Show the queue. The agent is still working. Type claude to start Claude here.',
  );
  assert.match((await line([run({ pr: 12, prState: 'merged' })], 'it'))!, / PR #12 \(unita\)\. /);
});

test('F-174-T89: an agent that did not reach its end is not called finished', async () => {
  for (const [more, en, it] of [
    [
      { state: 'failed', result: 'failed' },
      'The job failed; the agent no longer works.',
      "Il lavoro è fallito; l'agente non lavora più.",
    ],
    [{ result: 'no-changes' }, 'The agent has finished, without changes.', "L'agente ha finito, senza modifiche."],
    [{ state: 'cancelled', result: 'stopped' }, 'The agent was stopped.', "L'agente è stato fermato."],
    [{ state: 'not_started', result: 'failed' }, 'The agent did not start.', "L'agente non è partito."],
    [
      { state: 'failed', result: 'failed', goesOn: '2026-12-27T12:00:00.000Z' },
      'The agent waits for its usage limit and then goes on by itself.',
      "L'agente aspetta il suo limite d'uso, poi continua da solo.",
    ],
  ] as const) {
    assert.ok((await line([run(more)]))!.includes(` ${en} `), en);
    assert.ok((await line([run(more)], 'it'))!.includes(` ${it} `), it);
  }
});

test('F-174-T89: the newest run of this very job counts, and only a job folder gets a line', async () => {
  const other = run({ jobId: 'f-900-t02-1a2b-x', worktreeJob: 'f-900-t02-1a2b-x', pr: 99 });
  const elsewhere = run({ repoId: 'signal', pr: 98 });
  const follow = run({ jobId: 'f-900-t02-1a2b-c0001', state: 'running', result: 'running' });
  assert.match((await line([other, elsewhere, follow, run()]))!, /still working\. Type/);
  assert.equal(await line([other, elsewhere]), undefined, 'NERV does not know this job');
  for (const folder of ['home', 'relay', 'relay/feature', 'install/app'])
    assert.equal(await line([run()], 'en', folder), undefined, folder);
});

test('F-174-T89: no control character reaches the terminal, and Claude is named only where it is installed', async () => {
  const bad = run({ stepId: null, title: 'A\u001b]0;x\u0007 \u009b2J\u202eB\r\nrm' });
  const said = (await line([bad], 'en', undefined, false))!;
  assert.doesNotMatch(said, /[\p{C}\p{Zl}\p{Zp}]/u);
  assert.equal(said, 'NERV: job f-900-t02-1a2b, A ]0;x 2J B rm. The agent has finished.');
});
