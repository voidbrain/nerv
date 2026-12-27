// F-185-T10: a queue added with its runner, model, start time and length. Checked input; invalid input refused.
// Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { messages } from '../web/src/i18n.ts';
import { batchBrief } from '../src/batch-brief.ts';
import { parseForecastSettings } from '../src/forecast-settings-store.ts';
import {
  addRun,
  modelChoice,
  parseQueueRuns,
  QueueRunError,
  RUNNERS,
  runnerModels,
  laterRuns,
  MAX_QUEUES,
  parseQueueArg,
  queueName,
  runRows,
  batchRunner,
  removeLaterRun,
  DEFAULT_QUEUE_RUNNER,
  runnerAgent,
  validateQueueRunner,
  runRowSummary,
  runLine,
  runAbout,
  changeQueueAgent,
  changeQueueLength,
  changeQueueModel,
  forecastQueues,
  queueControls,
  queueCap,
  type RunSettings,
} from '../src/queue-runs.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../src/config.ts';

const AT = Date.UTC(2030, 0, 8, 0, 0);

describe('F-185-T10 queue runs', () => {
  it('knows the five runners, each with its configured default first and never free text', () => {
    // F-213-T04 (owner 2026-12-14, "but no claude api runner?"): claude-sdk joined the four of F-185-T03.
    assert.deepEqual(RUNNERS, ['claude', 'claude-sdk', 'antigravity', 'codex', 'opencode-local']);
    for (const r of RUNNERS) assert.equal(runnerModels(r)[0], 'default');
    assert.ok(runnerModels('claude').includes('claude-opus-5-5'));
    // Owner 2026-12-12: "Codex chatgpt": the ChatGPT models the installed codex CLI lists.
    assert.deepEqual(runnerModels('codex'), ['default', 'gpt-6-luna', 'gpt-5.6-luna']);
  });

  it('names each refusal as a problem the + Queue form says in English and Italian', () => {
    const problem = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof QueueRunError ? e.problem : 'not a QueueRunError';
      }
      return 'no error';
    };
    const run = { runner: 'claude', model: 'default', start: 'now' };
    assert.deepEqual(
      [
        problem(() => parseQueueRuns([{ ...run, extra: 1 }])),
        problem(() => parseQueueRuns([{ ...run, runner: 'gemini' }])),
        problem(() => parseQueueRuns([{ ...run, model: 1 }])),
        problem(() => modelChoice('codex', [], 'gpt-9')),
        problem(() => parseQueueRuns([{ ...run, start: Number.NaN }])),
        problem(() => parseQueueRuns([{ ...run, until: { steps: 0 } }])),
        problem(() => parseQueueRuns(Array.from({ length: 9 }, () => run))),
        problem(() => addRun({ queues: 8 }, { runner: 'claude', model: 'default', start: 'now' })),
      ],
      ['shape', 'runner', 'model', 'model', 'start', 'until', 'runs', 'parallel'],
    );
    for (const language of ['en', 'it'] as const)
      for (const p of ['shape', 'runner', 'model', 'start', 'until', 'runs', 'parallel', 'cap'] as const)
        assert.ok(messages[language][QueueRunError.keys[p]], `${language} ${p}`);
  });

  it('offers Antigravity its three Gemini tiers by the ids agy models prints, Carbon at High (owner 2026-12-13, F-185-T24)', () => {
    assert.deepEqual(runnerModels('antigravity'), [
      'default',
      'gemini-4-hydrogen-medium',
      'gemini-4-neon-medium',
      'gemini-4-carbon-high',
    ]);
  });

  it('picks the model the runner used last, else its default; refuses a model the runner does not offer, with the list', () => {
    const runs = [
      { runner: 'claude' as const, model: 'claude-sonnet-5-5', start: 'now' as const },
      { runner: 'codex' as const, model: 'default', start: AT },
    ];
    assert.equal(modelChoice('claude', runs), 'claude-sonnet-5-5');
    assert.equal(modelChoice('antigravity', runs), 'default');
    assert.equal(modelChoice('claude', runs, 'claude-haiku-5-5'), 'claude-haiku-5-5');
    assert.throws(() => modelChoice('antigravity', runs, 'gemini-neon-4'), /antigravity offers: default/);
  });

  it('takes runs in their shape and refuses anything else', () => {
    const good = [
      { runner: 'claude', model: 'default', start: 'now' },
      { runner: 'antigravity', model: 'default', start: AT, until: { steps: 10 } },
      { runner: 'opencode-local', model: 'default', start: AT, until: { at: AT + 3_600_000 } },
    ];
    assert.deepEqual(parseQueueRuns(good), good);
    for (const bad of [
      null,
      {},
      [{ runner: 'gemini', model: 'default', start: 'now' }],
      [{ runner: 'claude', model: 'gpt-9', start: 'now' }],
      [{ runner: 'claude', model: 'default', start: 'later' }],
      [{ runner: 'claude', model: 'default', start: -1 }],
      [{ runner: 'claude', model: 'default', start: 'now', until: { steps: 0 } }],
      [{ runner: 'claude', model: 'default', start: 'now', until: { steps: 2, at: AT } }],
      [{ runner: 'claude', model: 'default', start: AT, until: { at: AT } }],
      [{ runner: 'claude', model: 'default', start: 'now', extra: 1 }],
      [{ runner: 'claude', model: 'default', start: 'now', queue: 0 }],
      [{ runner: 'claude', model: 'default', start: 'now', queue: 9 }],
      [{ runner: 'claude', model: 'default', start: AT, queue: 2 }],
      [1, 1].map((queue) => ({ runner: 'claude', model: 'default', start: 'now', queue })),
      Array.from({ length: 9 }, () => ({ runner: 'claude', model: 'default', start: 'now' })),
    ])
      assert.throws(() => parseQueueRuns(bad), Error, JSON.stringify(bad));
  });

  it('are kept with the forecast settings', () => {
    const runs = [{ runner: 'codex', model: 'default', start: AT }];
    assert.deepEqual(parseForecastSettings({ queues: 2, runs }), { queues: 2, runs });
    assert.throws(() => parseForecastSettings({ runs: [{ runner: 'x' }] }));
  });

  it('a queue added now joins the queues in parallel; one added for later waits as a planned queue', () => {
    const now = AT - 3_600_000;
    const added = addRun({ queues: 2 }, { runner: 'claude', model: 'default', start: 'now' });
    assert.equal(added.queues, 3);
    // B-479 (changed on purpose): a run added now names the queue it is for.
    assert.deepEqual(added.runs, [{ runner: 'claude', model: 'default', start: 'now', queue: 3 }]);
    const later = addRun(added, { runner: 'antigravity', model: 'default', start: AT });
    assert.equal(later.queues, 3);
    assert.deepEqual(laterRuns(later, now), [{ runner: 'antigravity', model: 'default', start: AT }]);
    // Its time passed and no agent was started (F-185-T04): it is no longer drawn as waiting.
    assert.deepEqual(laterRuns(later, AT + 1), []);
    assert.throws(() => addRun({ queues: 8 }, { runner: 'claude', model: 'default', start: 'now' }), /8 queues/);
  });
});

describe('F-181-T39 a later queue removed from its queue head menu', () => {
  it('removes the later queue at that place, keeping the queues now and the other runs', () => {
    const now = AT - 3_600_000;
    const first = { runner: 'claude', model: 'default', start: AT } as const;
    const second = { runner: 'codex', model: 'default', start: AT + 7_200_000 } as const;
    const nowRun = { runner: 'antigravity', model: 'default', start: 'now' } as const;
    const passed = { runner: 'opencode-local', model: 'default', start: now - 1 } as const;
    const settings = { queues: 3, hoursPerDay: 4, runs: [first, nowRun, passed, second] };
    const out = removeLaterRun(settings, now, 1);
    assert.deepEqual(out, { queues: 3, hoursPerDay: 4, runs: [first, nowRun, passed] });
    assert.deepEqual(laterRuns(out, now), [first]);
    assert.deepEqual(removeLaterRun(settings, now, 0).runs, [nowRun, passed, second]);
  });

  it('refuses a place that names no later queue', () => {
    const now = AT - 3_600_000;
    const settings = { queues: 1, runs: [{ runner: 'claude', model: 'default', start: AT } as const] };
    for (const bad of [-1, 1, 0.5, Number.NaN]) assert.throws(() => removeLaterRun(settings, now, bad), /later queue/);
    assert.throws(() => removeLaterRun({ queues: 1 }, now, 0), /later queue/);
  });
});

describe('F-181-T17 the Run block rows', () => {
  it('runs the queues in parallel now, the ones + Queue added last with their runner; then each later queue', () => {
    const now = AT - 3600_000;
    const added = { runner: 'claude' as const, model: 'claude-opus-5-5', start: 'now' as const, until: { at: AT } };
    const later = { runner: 'antigravity' as const, model: 'default', start: AT };
    const past = { runner: 'codex' as const, model: 'default', start: now - 1 };
    assert.deepEqual(runRows({ queues: 3, runs: [added, later, past] }, now), [
      {
        start: 'now',
        agents: [
          { queue: 1, run: null },
          { queue: 2, run: null },
          { queue: 3, run: added },
        ],
      },
      { start: AT, agents: [{ queue: 4, run: later }] },
    ]);
  });

  it('gives a queue a run only while the queues in parallel count it', () => {
    const run = { runner: 'codex' as const, model: 'default', start: 'now' as const };
    assert.deepEqual(runRows({ queues: 1, runs: [run, run] }, AT), [{ start: 'now', agents: [{ queue: 1, run }] }]);
    assert.deepEqual(runRows({}, AT), [{ start: 'now', agents: [{ queue: 1, run: null }] }]);
  });
});

describe('queueName', () => {
  it('B-448: names queues Q-01 to Q-08, the one name a person reads', () => {
    assert.deepEqual([1, 2, 3, MAX_QUEUES].map(queueName), ['Q-01', 'Q-02', 'Q-03', 'Q-08']);
  });

  it('B-448: the River head and the batch notice both show Q-01, in English and Italian', () => {
    for (const language of ['en', 'it'] as const) {
      assert.equal(messages[language].rvQueue.replace('{n}', queueName(1)), 'Q-01');
    }
    assert.match(batchBrief({ queue: 1, batch: 1, steps: [] }), /^Q-01, batch 1: read this brief/);
  });

  it('B-448: the CLI takes 1, Q-01 and q-1 as the same queue and refuses anything else', () => {
    assert.deepEqual(['1', 'Q-01', 'q-1', 'Q-1', '01'].map(parseQueueArg), [1, 1, 1, 1, 1]);
    for (const bad of ['0', '9', 'Q-09', 'A', 'queue 1', '', 'Q-', '-1', '1.5']) {
      assert.throws(() => parseQueueArg(bad), /is not a queue: use 1 to 8, or Q-01 to Q-08/, bad);
    }
    assert.throws(() => parseQueueArg(undefined), /is not a queue/);
  });
});

// B-368-T01: the queue head names the runner that actually ran its batch, never only the one + Queue set: the agent it
// reported (nerv queue N start), else the newest NERV coding job on one of the batch's steps; null with neither.
describe('B-368: the runner that ran a batch', () => {
  const job = (stepId: string | null, agent: string, started: string) => ({ repoId: 'alpha', stepId, agent, started });
  const steps = ['alpha:F-001-T01', 'alpha:F-001-T02'];
  it('names the reported agent first, else the newest job on a batch step, else none', () => {
    const jobs = [
      job('F-001-T01', 'codex', '2030-01-08T09:00:00Z'),
      job('F-001-T02', 'claude', '2030-01-08T10:00:00Z'),
      job('F-009-T01', 'antigravity', '2030-01-08T11:00:00Z'),
      job(null, 'opencode-local', '2030-01-08T12:00:00Z'),
    ];
    assert.equal(batchRunner(steps, jobs, 'antigravity'), 'antigravity');
    assert.equal(batchRunner(steps, jobs, null), 'claude');
    assert.equal(batchRunner(steps, [jobs[2]!, jobs[3]!], null), null);
  });
});

describe('F-185-T04: the runner a queue job uses', () => {
  it('runnerAgent: each runner to its coding job agent; antigravity has none', () => {
    assert.deepEqual(
      RUNNERS.map((r) => [r, runnerAgent(r)]),
      [
        ['claude', 'claude'],
        ['claude-sdk', 'claude-sdk'],
        ['antigravity', null],
        ['codex', 'codex'],
        ['opencode-local', 'opencode'],
      ],
    );
  });

  it('queueRunner is checked: an unknown runner, a model the runner does not offer, other keys are refused', () => {
    assert.deepEqual(DEFAULT_QUEUE_RUNNER, { runner: 'claude', model: 'default' });
    assert.deepEqual(validateQueueRunner({ runner: 'codex', model: 'gpt-6-luna' }), {
      runner: 'codex',
      model: 'gpt-6-luna',
    });
    assert.throws(() => validateQueueRunner({ runner: 'gemini', model: 'default' }), /queueRunner: runner is one of/);
    assert.throws(() => validateQueueRunner({ runner: 'codex', model: 'claude-opus-5-5' }), /codex offers/);
    assert.throws(() => validateQueueRunner({ runner: 'claude', model: 'default', extra: 1 }), /queueRunner takes/);
    assert.throws(() => validateQueueRunner('claude'), /queueRunner takes/);
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-runner-'));
    const base = { port: 4317, language: 'en', timeZone: 'Europe/Rome' };
    try {
      writeFileSync(join(home, 'config.json'), JSON.stringify(base));
      assert.equal(readConfig(home).queueRunner, undefined);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ ...base, queueRunner: { runner: 'codex', model: 'default' } }),
      );
      assert.deepEqual(readConfig(home).queueRunner, { runner: 'codex', model: 'default' });
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ ...base, queueRunner: { runner: 'claude', model: 'gpt-6-luna' } }),
      );
      assert.throws(() => readConfig(home), /claude offers/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// F-181-T38 (the approved mock's Run panel): a row's one line, "Run 2 agents", or a later run with its queue,
// "Start 1 agent at tomorrow 01:00 · Queue C".
describe('F-181-T38 run row summary', () => {
  const w = messages.en;
  const words = { now: w.rvRunNow, nowOne: w.rvRunNowOne, later: w.rvRunLater, queue: w.rvQueue };
  it('says the agents that run now, and a later run with its time and queue', () => {
    const rows = runRows({ queues: 2, runs: [{ runner: 'claude', model: 'default', start: AT + 3_600_000 }] }, AT);
    const when = (at: number) => (at === AT + 3_600_000 ? 'tomorrow 01:00' : 'never');
    assert.deepEqual(
      rows.map((r) => runRowSummary(r, words, when)),
      ['Run 2 agents', 'Start 1 agent at tomorrow 01:00 · Q-03'],
    );
    assert.equal(runRowSummary(runRows({ queues: 1 }, AT)[0]!, words, when), 'Run 1 agent');
  });
});

// F-181-T32 (owner 2026-12-13, "2 ok"): while a batch panel takes the right column, one line keeps the runs and the
// queues in parallel in words: "Run · 2 queues in parallel · Start 1 agent at tomorrow 01:00 · Queue C".
describe('F-181-T32 run line', () => {
  const words = (lang: 'en' | 'it') => {
    const w = messages[lang];
    return {
      now: w.rvRunNow,
      nowOne: w.rvRunNowOne,
      later: w.rvRunLater,
      queue: w.rvQueue,
      title: w.rvRun,
      queues: w.rvRunQueues,
      queuesOne: w.rvRunQueuesOne,
    };
  };
  const when = () => 'tomorrow 01:00';
  it('says the queues in parallel, then each later run', () => {
    const rows = runRows({ queues: 2, runs: [{ runner: 'claude', model: 'default', start: AT + 3_600_000 }] }, AT);
    assert.equal(
      runLine(rows, words('en'), when),
      'Run · 2 queues in parallel · Start 1 agent at tomorrow 01:00 · Q-03',
    );
    assert.equal(runLine(runRows({ queues: 1 }, AT), words('en'), when), 'Run · 1 queue');
    assert.equal(runLine(runRows({ queues: 3 }, AT), words('it'), when), 'Esecuzione · 3 code in parallelo');
  });
  it('B-435-T02: counts only the queues not stopped', () => {
    assert.equal(runLine(runRows({ queues: 3 }, AT), words('en'), when, new Set([3])), 'Run · 2 queues in parallel');
  });
});

// F-181-T30: each run row asks Misato about its agents: the chat opens with the row and its agents as its About line.
describe('F-181-T30 run about', () => {
  it('names the row and each of its agents', () => {
    assert.equal(
      runAbout('Run 2 agents', ['Q-01 · claude · A·1, F-001-T04 now', 'Q-02 · antigravity']),
      'Run 2 agents: Q-01 · claude · A·1, F-001-T04 now; Q-02 · antigravity',
    );
  });
});

describe('F-185-T24 the queue menu: change the model, pause, resume, stop', () => {
  const now = AT - 3_600_000;
  const a = { runner: 'claude' as const, model: 'default', start: 'now' as const };
  const b = { runner: 'antigravity' as const, model: 'default', start: 'now' as const };
  const c = { runner: 'codex' as const, model: 'default', start: AT };
  const settings: RunSettings & { hoursPerDay: number } = { queues: 2, hoursPerDay: 4, runs: [a, b, c] };

  it('changes the model of a queue running now or set for later, keeping every other run', () => {
    const out = changeQueueModel(settings, 2, 'gemini-4-neon-medium', now);
    assert.deepEqual(out.runs, [a, { ...b, model: 'gemini-4-neon-medium' }, c]);
    assert.deepEqual(changeQueueModel(settings, 3, 'gpt-6-luna', now).runs, [a, b, { ...c, model: 'gpt-6-luna' }]);
  });

  it('refuses a model the queue’s runner does not offer, with the list, and a queue with no run of its own', () => {
    assert.throws(
      () => changeQueueModel(settings, 1, 'gpt-6-luna', now),
      (e: unknown) => e instanceof QueueRunError && e.problem === 'model' && e.values.runner === 'claude',
    );
    assert.throws(() => changeQueueModel({ queues: 2 }, 1, 'default', now), /no runner of its own/);
  });

  it('F-185-T33 changes the runner and model of a queue, keeping its start and every other run', () => {
    const out = changeQueueAgent(settings, 1, 'codex', 'gpt-6-luna', now);
    assert.deepEqual(out.runs, [{ ...a, runner: 'codex', model: 'gpt-6-luna' }, b, c]);
    assert.deepEqual(changeQueueAgent(settings, 3, 'claude', 'default', now).runs, [a, b, { ...c, runner: 'claude' }]);
    assert.throws(
      () => changeQueueAgent(settings, 1, 'codex', 'opus', now),
      (e: unknown) => e instanceof QueueRunError && e.problem === 'model' && e.values.runner === 'codex',
    );
    assert.throws(() => changeQueueAgent(settings, 1, 'gpt' as never, 'default', now), QueueRunError);
    assert.throws(() => changeQueueAgent({ queues: 2 }, 1, 'codex', 'default', now), /no runner of its own/);
  });

  it('F-185-T44 changes how long a queue runs, keeping its agent, its start and every other run', () => {
    assert.deepEqual(changeQueueLength(settings, 1, { steps: 30 }, now).runs, [{ ...a, until: { steps: 30 } }, b, c]);
    const limited = { ...settings, runs: [a, { ...b, until: { steps: 6 }, steps: ['F-001-T12'] }, c] };
    assert.deepEqual(changeQueueLength(limited, 2, { at: AT }, now).runs![1], {
      ...b,
      until: { at: AT },
      steps: ['F-001-T12'],
    });
    assert.deepEqual(changeQueueLength(limited, 2, undefined, now).runs![1], { ...b, steps: ['F-001-T12'] });
    // A queue set for later ends after its start.
    assert.deepEqual(changeQueueLength(settings, 3, { at: AT + 1 }, now).runs![2], { ...c, until: { at: AT + 1 } });
  });

  it('F-185-T44 refuses a length out of range, a time gone by, and a queue with no run of its own', () => {
    const wrong = (e: unknown) => e instanceof QueueRunError && e.problem === 'until';
    for (const until of [{ steps: 0 }, { steps: 1001 }, { steps: 1.5 }, { at: now }, { at: NaN }])
      assert.throws(() => changeQueueLength(settings, 1, until, now), wrong, JSON.stringify(until));
    assert.throws(() => changeQueueLength(settings, 3, { at: AT }, now), wrong, 'at its start');
    assert.throws(() => changeQueueLength({ queues: 2 }, 1, { steps: 3 }, now), /no runner of its own/);
  });

  // F-185-T24 reworked onto F-164-T93 (owner 2026-12-16, "1800 lowers"): Pause, Resume and Stop are the queue's one
  // stored control (/api/queues/controls); a stopped queue lowers the queue count the forecast uses, a paused one stays
  // counted. Requirement changed on purpose: the menu no longer keeps its own `paused` list in the forecast settings.
  it('a stopped queue lowers the queue count the forecast uses; a paused one stays counted', () => {
    assert.equal(forecastQueues(3, []), 3);
    assert.equal(forecastQueues(3, [{ queue: 3, control: 'stopped' }]), 2);
    assert.equal(forecastQueues(3, [{ queue: 2, control: 'paused' }]), 3);
    assert.equal(
      forecastQueues(3, [
        { queue: 2, control: 'stopped' },
        { queue: 3, control: 'stopped' },
      ]),
      1,
    );
    assert.equal(forecastQueues(2, [{ queue: 5, control: 'stopped' }]), 2, 'a queue past the count is not counted');
  });

  it('says which controls each queue offers, from the stored controls', () => {
    assert.deepEqual(queueControls(settings, 1, now, []), {
      later: false,
      models: runnerModels('claude'),
      control: null,
      stop: false,
      remove: true,
    });
    assert.deepEqual(queueControls(settings, 2, now, [{ queue: 2, control: 'paused' }]), {
      later: false,
      models: runnerModels('antigravity'),
      control: 'paused',
      stop: true,
      remove: true,
    });
    // Stopped, it offers Resume and no second Stop; the queue before it is then the last one running and may stop.
    const stopped = [{ queue: 2, control: 'stopped' as const }];
    assert.equal(queueControls(settings, 2, now, stopped).control, 'stopped');
    assert.equal(queueControls(settings, 2, now, stopped).stop, false);
    assert.equal(queueControls(settings, 1, now, stopped).stop, false, 'the only queue left running never stops');
    assert.equal(queueControls({ ...settings, queues: 3 }, 2, now, [{ queue: 3, control: 'stopped' }]).stop, true);
    // B-434 (review of #1862): with queue 1 stopped of 3, Stop stays on the last queue still running (3), not on 2.
    const firstStopped = [{ queue: 1, control: 'stopped' as const }];
    assert.equal(queueControls({ ...settings, queues: 3 }, 2, now, firstStopped).stop, false);
    assert.equal(queueControls({ ...settings, queues: 3 }, 3, now, firstStopped).stop, true);
    assert.deepEqual(queueControls(settings, 3, now, []), {
      later: true,
      models: runnerModels('codex'),
      control: null,
      stop: false,
      remove: false,
    });
    assert.deepEqual(queueControls({ queues: 2 }, 1, now, []).models, []);
  });

  // F-185-T43: Remove on any queue with nothing running, while another one is left on the River.
  it('offers Remove on a queue with no job running while another queue is left', () => {
    const gone = [{ queue: 1, control: 'stopped' as const, removed: true as const }];
    assert.equal(queueControls(settings, 1, now, [], false, true).remove, false, 'its job runs');
    assert.equal(queueControls(settings, 2, now, gone).remove, false, 'the only queue left');
    assert.equal(queueControls({ ...settings, queues: 3 }, 2, now, gone).remove, true);
    assert.equal(queueControls(settings, 5, now, [], true).remove, true, 'above the number (B-612)');
    assert.equal(queueControls(settings, 5, now, [], true, true).remove, false);
  });

  it('keeps no paused list in the forecast settings', () => {
    assert.throws(() => parseForecastSettings({ queues: 2, paused: [1] }), /Forecast settings take/);
  });
});

describe('F-213-T06 a claude-sdk queue takes a total dollar cap', () => {
  // Review of #2176 (requirement changed): a cap names when it was set (capSince), so a run counts only its own spend,
  // and it is at least $1, as the form's minimum says.
  it('keeps the cap in cents on a claude-sdk run and refuses it elsewhere or out of range', () => {
    const run = { runner: 'claude-sdk', model: 'default', start: 'now', capUsd: 20.004, capSince: 1_766_000_000_000 };
    assert.equal(parseQueueRuns([run])[0]!.capUsd, 20);
    assert.equal(parseQueueRuns([run])[0]!.capSince, 1_766_000_000_000);
    for (const bad of [
      { ...run, capUsd: 0 },
      { ...run, capUsd: 0.99 },
      { ...run, capSince: undefined },
      { ...run, capSince: 'now' },
      { ...run, capUsd: 1001 },
      { ...run, capUsd: '5' },
      { ...run, runner: 'claude' },
    ])
      assert.throws(() => parseQueueRuns([bad]), /capUsd/);
    assert.equal(parseQueueRuns([{ runner: 'claude-sdk', model: 'default', start: 'now' }])[0]!.capUsd, undefined);
    assert.throws(
      () => parseQueueRuns([{ runner: 'claude-sdk', model: 'default', start: 'now', capSince: 1 }]),
      /capSince/,
    );
  });

  it('finds the cap a queue shows in every Run row, a later run included', () => {
    const now = 1_766_000_000_000;
    const capped = { runner: 'claude-sdk' as const, model: 'default', capUsd: 5, capSince: now - 1000 };
    const settings: RunSettings = {
      queues: 2,
      runs: [
        { ...capped, start: 'now' },
        { ...capped, start: now + 3_600_000, capUsd: 7 },
      ],
    };
    assert.deepEqual(queueCap(settings, now, 2), { capUsd: 5, since: now - 1000 });
    assert.deepEqual(queueCap(settings, now, 3), { capUsd: 7, since: now - 1000 });
    assert.equal(queueCap(settings, now, 1), undefined);
  });

  it('a capped queue changed to another runner from its ⋯ menu drops the cap, and the result parses', () => {
    const now = 1_766_000_000_000;
    const settings: RunSettings = {
      queues: 1,
      runs: [{ runner: 'claude-sdk', model: 'default', start: 'now', capUsd: 5, capSince: now - 1000 }],
    };
    const changed = changeQueueAgent(settings, 1, 'claude', 'default', now);
    const [run] = parseQueueRuns(changed.runs);
    assert.equal(run!.runner, 'claude');
    assert.equal(run!.capUsd, undefined);
    assert.equal(run!.capSince, undefined);
    // Back to claude-sdk keeps nothing: a new cap is set with the + Queue form.
    assert.equal(parseQueueRuns(changeQueueAgent(changed, 1, 'claude-sdk', 'default', now).runs)[0]!.capUsd, undefined);
    // Another claude-sdk model keeps the cap.
    const sdk = changeQueueAgent(settings, 1, 'claude-sdk', 'default', now);
    assert.deepEqual(queueCap(sdk, now, 1), { capUsd: 5, since: now - 1000 });
  });
});

describe('F-185-T26 a queue takes the steps the owner names', () => {
  const run = { runner: 'claude', model: 'default', start: 'now' };
  it('keeps the named steps in their order, bare IDs or repo:ID', () => {
    assert.deepEqual(parseQueueRuns([{ ...run, steps: ['F-191-T15', 'nerv:B-350-T01'] }])[0]!.steps, [
      'F-191-T15',
      'nerv:B-350-T01',
    ]);
  });
  it('refuses steps that are not a list of 1 to 20 different step IDs', () => {
    for (const steps of [
      [],
      'F-191-T15',
      ['F-191'],
      ['soon'],
      ['F-191-T15', 'F-191-T15'],
      Array.from({ length: 21 }, (_, i) => `F-001-T${String(i).padStart(2, '0')}`),
    ])
      assert.throws(
        () => parseQueueRuns([{ ...run, steps }]),
        (e: unknown) => e instanceof QueueRunError && e.problem === 'steps',
        JSON.stringify(steps),
      );
  });
});
