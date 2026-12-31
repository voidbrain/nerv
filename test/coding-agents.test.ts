import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingAgentError, toolDirs } from '../src/coding-job.ts';
import { claudeJobLimitUsd, validateQueueLimits } from '../src/queue-limits.ts';
import { JOB_RULES } from '../src/job-commands.ts';
import {
  buildAgentCommand,
  createAgentRunner,
  isLocalModel,
  parseAgentOutput,
  scrubAgentEnv,
} from '../src/coding-agents.ts';
import { fakeAgy, fakeHome } from './fixtures/fake-agy.ts';
import { LONG_LIMIT_MS, limitWhenSeen } from './fixtures/limit-when-seen.ts';

const NO_CODING_ON_WINDOWS = 'setup: coding jobs run on macOS and Linux bases, not Windows';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake agent binary: records its argv, cwd and environment, prints `stdout` after `startMs`, then exits or sleeps. */
const fakeAgent = (stdout: string, opts: { exit?: number; sleepMs?: number; startMs?: number } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-fake-agent-'));
  dirs.push(dir);
  const bin = join(dir, 'agent');
  const record = join(dir, 'record.json');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
${opts.startMs ? `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${opts.startMs});` : ''}
process.stdout.write(${JSON.stringify(stdout)});
setTimeout(() => process.exit(${opts.exit ?? 0}), ${opts.sleepMs ?? 0});
`,
  );
  chmodSync(bin, 0o755);
  const work = mkdtempSync(join(tmpdir(), 'nerv-fake-worktree-'));
  dirs.push(work);
  return {
    bin,
    work,
    recorded: () =>
      JSON.parse(readFileSync(record, 'utf8')) as { argv: string[]; cwd: string; env: Record<string, string> },
  };
};

const unix = process.platform !== 'win32';

describe('F-090-T06 coding agent adapters', () => {
  it('builds the exact command lines of the design, never a permission bypass', () => {
    const claude = buildAgentCommand('claude', { prompt: 'do X', worktree: '/w', model: 'opus', maxBudgetUsd: 2 });
    // B-385: no settings file; B-375: the job command check and sandbox passed as settings of their own.
    const settings = JSON.parse(claude.args[claude.args.indexOf('--settings') + 1]!);
    assert.equal(settings.sandbox.enabled, true);
    assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
    assert.deepEqual(settings.sandbox.network.allowedDomains, []);
    assert.equal(settings.hooks.PreToolUse[0].matcher, 'Bash');
    assert.deepEqual(claude.args, [
      '-p',
      'do X',
      '--output-format',
      // F-216-T02: the messages as they come, for the job panel (the command line asks for --verbose with it).
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--setting-sources=',
      '--disable-slash-commands',
      '--settings',
      JSON.stringify(settings),
      '--append-system-prompt',
      JOB_RULES,
      // B-614: no MCP server but NERV's own, and no other worktree to work in or to come back to.
      '--strict-mcp-config',
      '--disallowedTools',
      'EnterWorktree',
      // F-258-T05: a job whose step is unknown keeps the search helper and the web.
      '--tools',
      'Read,Edit,Write,Glob,Grep,Bash,Agent',
      '--max-budget-usd',
      '2',
      '--model',
      'opus',
    ]);
    const codex = buildAgentCommand('codex', { prompt: 'do X', worktree: '/w' });
    const closed = ['-c', 'sandbox_workspace_write.network_access=false'];
    assert.deepEqual(codex.args, ['exec', '--json', '-C', '/w', '--sandbox', 'workspace-write', ...closed, 'do X']);
    const opencode = buildAgentCommand('opencode', { prompt: 'do X', worktree: '/w', model: 'qwen3-coder:30b' });
    assert.deepEqual(opencode.args, ['run', '--model', 'ollama/qwen3-coder:30b', 'do X']);
    for (const c of [claude, codex, opencode])
      assert.ok(!c.args.some((a) => /bypass|dangerously|full-auto|yolo/i.test(a)), c.args.join(' '));
    assert.throws(() => buildAgentCommand('opencode', { prompt: 'x', worktree: '/w' }), /model/);
  });

  it(
    'B-375: the claude CLI hook runs the job command check on the Bash call it is given',
    { skip: process.platform === 'win32' },
    () => {
      const wt = mkdtempSync(join(tmpdir(), 'nerv-hook-wt-'));
      dirs.push(wt);
      const claude = buildAgentCommand('claude', { prompt: 'x', worktree: wt });
      const settings = JSON.parse(claude.args[claude.args.indexOf('--settings') + 1]!);
      const hook = settings.hooks.PreToolUse[0].hooks[0];
      assert.equal(hook.type, 'command');
      assert.equal(hook.onFailure, 'block');
      const decide = (command: string) =>
        JSON.parse(
          execFileSync('sh', ['-c', hook.command], {
            input: JSON.stringify({
              hook_event_name: 'PreToolUse',
              tool_name: 'Bash',
              tool_input: { command },
              cwd: wt,
            }),
            encoding: 'utf8',
          }),
        ).hookSpecificOutput;
      assert.equal(decide('npm test').permissionDecision, 'allow');
      assert.equal(decide('git push origin main').permissionDecision, 'deny');
      assert.match(decide('curl https://example.invalid').permissionDecisionReason, /not on/);
      assert.equal(decide('cat ../secret').permissionDecision, 'deny');
    },
  );

  // B-377-T01: a job reads only inside its worktree, whatever allow rules exist: Read, Glob and Grep pass a hook too.
  it(
    'B-377: the claude CLI hook keeps Read, Glob and Grep inside the worktree',
    { skip: process.platform === 'win32' },
    () => {
      const wt = mkdtempSync(join(tmpdir(), 'nerv-read-hook-wt-'));
      dirs.push(wt);
      const claude = buildAgentCommand('claude', { prompt: 'x', worktree: wt });
      const settings = JSON.parse(claude.args[claude.args.indexOf('--settings') + 1]!);
      const reads = settings.hooks.PreToolUse.find((m: { matcher: string }) => m.matcher === 'Read|Glob|Grep');
      assert.ok(reads, 'a hook for Read, Glob and Grep');
      const hook = reads.hooks[0];
      assert.equal(hook.onFailure, 'block');
      const decide = (tool_name: string, tool_input: Record<string, unknown>) =>
        JSON.parse(
          execFileSync('sh', ['-c', hook.command], {
            input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: wt }),
            encoding: 'utf8',
          }),
        ).hookSpecificOutput.permissionDecision;
      assert.equal(decide('Read', { file_path: join(wt, 'src/a.ts') }), 'allow');
      assert.equal(decide('Read', { file_path: join(tmpdir(), 'owner-home', '.npmrc') }), 'deny');
      assert.equal(decide('Glob', { pattern: '**/*.ts' }), 'allow');
      assert.equal(decide('Glob', { pattern: '/Users/**/.env' }), 'deny');
      assert.equal(decide('Grep', { pattern: 'token', path: '..' }), 'deny');
    },
  );

  // B-561-T01 (owner 2026-12-22): only Explore, the search helper, starts in a claude job. An allow-list: every other
  // type, a new or unknown one too, is refused, and so is Workflow, which starts helpers of its own.
  it(
    'B-561: the claude CLI hook lets a job start Explore and no other helper',
    { skip: process.platform === 'win32' },
    () => {
      const wt = mkdtempSync(join(tmpdir(), 'nerv-helper-hook-wt-'));
      dirs.push(wt);
      const { args } = buildAgentCommand('claude', { prompt: 'x', worktree: wt });
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
      const decide = (tool_name: string, tool_input: unknown) => {
        const entry = settings.hooks.PreToolUse.find((m: { matcher: string }) =>
          m.matcher.split('|').includes(tool_name),
        );
        assert.ok(entry, `a hook for ${tool_name}`);
        assert.equal(entry.hooks[0].onFailure, 'block');
        return JSON.parse(
          execFileSync('sh', ['-c', entry.hooks[0].command], {
            input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: wt }),
            encoding: 'utf8',
          }),
        ).hookSpecificOutput;
      };
      assert.equal(decide('Agent', { subagent_type: 'Explore', prompt: 'find x' }).permissionDecision, 'allow');
      for (const type of [
        'general-purpose',
        'Plan',
        'design-reviewer',
        'some-plugin:helper',
        'explore',
        'a-new-type',
        '',
        undefined,
        ['Explore'],
      ]) {
        const said = decide('Agent', { subagent_type: type, prompt: 'find x' });
        assert.equal(said.permissionDecision, 'deny', String(type));
        assert.match(said.permissionDecisionReason, /only the Explore helper/);
      }
      // The tool's name before Claude Code 2.1.63.
      assert.equal(decide('Task', { subagent_type: 'general-purpose' }).permissionDecision, 'deny');
      assert.equal(decide('Workflow', { script: 'x' }).permissionDecision, 'deny');
      assert.equal(decide('Workflow', { subagent_type: 'Explore' }).permissionDecision, 'deny');
      // Some built-in skills (code-review, review) run in a helper of their own, with no Agent call, and the call does not
      // say which: every skill is refused, in words of its own.
      const skill = decide('Skill', { skill: 'code-review' });
      assert.equal(skill.permissionDecision, 'deny');
      assert.match(skill.permissionDecisionReason, /^Skills cannot run in a NERV job/);
      assert.equal(decide('Skill', { skill: 'x', subagent_type: 'Explore' }).permissionDecision, 'deny');
      // Explore runs on the model it is given, and the ledger files its cost under the job's own: it may name none.
      const priced = decide('Agent', { subagent_type: 'Explore', prompt: 'find x', model: 'opus' });
      assert.equal(priced.permissionDecision, 'deny');
      assert.match(priced.permissionDecisionReason, /without a model/);
      // A prompt for later is no use to a job, and would be one more way to start something.
      for (const tool of ['CronCreate', 'ScheduleWakeup']) {
        const later = decide(tool, { cron: '* * * * *', delaySeconds: 60, prompt: '/code-review' });
        assert.equal(later.permissionDecision, 'deny', tool);
        assert.match(later.permissionDecisionReason, /schedules nothing/);
      }
    },
  );

  // A prompt such as "/code-review …" started a helper with Edit and Write and no job rules, with no Skill call for the
  // hook to see (claude 2.1.355, a fake API).
  it("B-561: a claude job's tokens include its helpers', which only modelUsage counts", () => {
    const out = parseAgentOutput(
      'claude',
      JSON.stringify({
        result: 'ok',
        usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 },
        modelUsage: {
          'model-a': { inputTokens: 10, outputTokens: 3, cacheReadInputTokens: 40, cacheCreationInputTokens: 5 },
          'model-b': { inputTokens: 100, outputTokens: 30, cacheReadInputTokens: 400, cacheCreationInputTokens: 50 },
        },
      }),
    );
    assert.equal(out.tokens, 638);
    assert.deepEqual(out.usage, [
      { inputTokens: 605, outputTokens: 33, cacheReadTokens: 440, cacheWriteTokens: 55, reasoningTokens: null },
    ]);
    // A count one model does not report stays unknown in the ledger, never a guess.
    const part = parseAgentOutput(
      'claude',
      JSON.stringify({ result: 'ok', usage: {}, modelUsage: { 'model-a': { inputTokens: 10, outputTokens: 3 } } }),
    );
    assert.deepEqual(part.usage, [
      { inputTokens: null, outputTokens: 3, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
    ]);
    // A model's entry with no count at all, or none: `usage` says at least what the main agent used.
    for (const entry of [{}, null, 'x', { costUSD: 1 }]) {
      const usage = { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 };
      const json = JSON.stringify({ result: 'ok', usage, modelUsage: { 'model-a': entry } });
      assert.equal(parseAgentOutput('claude', json).tokens, 58, JSON.stringify(entry));
    }
  });

  it('reads result, tokens, cost and session from Claude JSON', () => {
    const out = parseAgentOutput(
      'claude',
      JSON.stringify({
        type: 'result',
        is_error: false,
        result: 'Done: 3 tests pass',
        session_id: 's-1',
        total_cost_usd: 0.42,
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 },
      }),
    );
    assert.deepEqual(out, {
      ok: true,
      text: 'Done: 3 tests pass',
      tokens: 125,
      costUsd: 0.42,
      sessionId: 's-1',
      // F-166-T27: a count the agent did not report (the cache writes) makes the ledger's input unknown, never a guess.
      usage: [
        { inputTokens: null, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: null, reasoningTokens: null },
      ],
    });
    assert.equal(
      parseAgentOutput('claude', JSON.stringify({ type: 'result', is_error: true, result: 'limit' })).ok,
      false,
    );
  });

  it('reads the last message and summed usage from the Codex event stream; cost unknown', () => {
    const lines = [
      { type: 'item.completed', item: { type: 'agent_message', text: 'first' } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'final answer' } },
      { type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } },
    ];
    const out = parseAgentOutput('codex', lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
    assert.deepEqual(out, {
      ok: true,
      text: 'final answer',
      tokens: 25,
      costUsd: null,
      sessionId: null,
      // F-166-T27: each turn is its own delta.
      usage: [
        { inputTokens: 10, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
        { inputTokens: 7, outputTokens: 3, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
      ],
    });
  });

  it('keeps OpenCode text as the result, local cost 0', () => {
    assert.deepEqual(parseAgentOutput('opencode', 'patched and tested\n'), {
      ok: true,
      text: 'patched and tested',
      tokens: 0,
      costUsd: 0,
      sessionId: null,
    });
  });

  it('passes only allowlisted environment variables', () => {
    const env = scrubAgentEnv({
      PATH: '/bin',
      HOME: '/h',
      LANG: 'it_IT.UTF-8',
      NERV_TOKEN: 'secret',
      GH_TOKEN: 'x',
      ANTHROPIC_API_KEY: 'k',
      OPENAI_API_KEY: 'k',
    });
    assert.deepEqual(env, { PATH: '/bin', HOME: '/h', LANG: 'it_IT.UTF-8' });
  });

  it(
    'runs the agent in the worktree with a scrubbed environment and maps the result',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const fake = fakeAgent(
        JSON.stringify({
          type: 'result',
          is_error: false,
          result: 'ok',
          session_id: 's',
          total_cost_usd: 0.1,
          usage: { input_tokens: 3, output_tokens: 4 },
        }),
      );
      const run = createAgentRunner('claude', {
        bin: fake.bin,
        maxBudgetUsd: 2,
        timeoutMs: 10000,
        env: { PATH: process.env.PATH ?? '', HOME: '/h', NERV_SECRET: 'no' },
      });
      const out = await run(fake.work, 'fix it', new AbortController().signal);
      assert.deepEqual(out, {
        testPassed: true,
        testSummary: 'ok',
        // B-467-T06 (requirement changed: the whole last message is kept, for the PR's text).
        report: 'ok',
        tokens: 7,
        costUsd: 0.1,
        usage: [
          { inputTokens: null, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
        ],
      });
      const rec = fake.recorded();
      assert.equal(rec.cwd, (await import('node:fs')).realpathSync(fake.work));
      assert.equal(rec.argv[1], 'fix it');
      assert.equal(rec.env.NERV_SECRET, undefined);
    },
  );

  it(
    'B-582: a claude job stopped by its own limit says so, with the tokens and cost it used',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      // As claude 2.1 ends such a run (a real run, 2026-12-23): exit 1, no result text, its counts in modelUsage only.
      const fake = fakeAgent(
        JSON.stringify({
          type: 'result',
          subtype: 'error_max_budget_usd',
          is_error: true,
          session_id: 's',
          total_cost_usd: 3.0142,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          modelUsage: {
            'claude-invented': {
              inputTokens: 2,
              outputTokens: 74,
              cacheReadInputTokens: 12282,
              cacheCreationInputTokens: 8071,
            },
          },
          errors: ['Reached maximum budget ($3)'],
        }),
        { exit: 1 },
      );
      const out = await createAgentRunner('claude', { bin: fake.bin, maxBudgetUsd: 3, timeoutMs: 10000 })(
        fake.work,
        'p',
        new AbortController().signal,
      );
      assert.equal(out.reachedLimit, true);
      assert.equal(out.testPassed, false);
      assert.equal(out.testSummary, 'Stopped: it reached its limit of $3.00 (used $3.01).');
      assert.equal(out.tokens, 20429);
      assert.equal(out.costUsd, 3.0142);
      assert.equal(out.usage?.[0]?.outputTokens, 74);
    },
  );

  // Changed on purpose (owner 2026-12-31, "yes, build both limits"): the limit of the paid API credit is not this one.
  it('B-582: a claude job on the subscription stops at claudeJobUsd, or 6 dollars when none is set', () => {
    assert.equal(claudeJobLimitUsd({ claudeJobUsd: 4 }), 4);
    assert.equal(claudeJobLimitUsd({ apiCredit: { jobUsd: 3, dayUsd: 50 } } as object), 6);
    assert.equal(validateQueueLimits({ claudeJobUsd: 0.5 }).claudeJobUsd, 0.5);
    for (const bad of [0, -1, 101, '6', NaN])
      assert.throws(() => validateQueueLimits({ claudeJobUsd: bad }), /0 to 100/);
  });

  it(
    'reports a non-zero exit as not passed with the output tail',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const fake = fakeAgent('compile error in x.ts', { exit: 2 });
      const out = await createAgentRunner('opencode', { bin: fake.bin, model: 'm', timeoutMs: 10000 })(
        fake.work,
        'p',
        new AbortController().signal,
      );
      assert.equal(out.testPassed, false);
      assert.match(out.testSummary, /exit 2.*compile error/s);
    },
  );

  for (const [kind, limited] of [
    ['codex', true],
    ['opencode', true],
    ['claude', false],
  ] as const)
    it(
      `F-268-T05: at its time ${kind} ${limited ? 'reached its use limit, not measured' : 'timed out: its limit is in dollars'}`,
      { skip: !unix && 'process groups are POSIX-only' },
      async () => {
        const slow = fakeAgent('', { sleepMs: 30000 });
        const run = createAgentRunner(kind, { bin: slow.bin, model: 'm', timeoutMs: 300 })(
          slow.work,
          'p',
          new AbortController().signal,
        );
        if (!limited) return assert.rejects(run, /timed out after 300 ms/);
        const out = await run;
        assert.equal(out.reachedLimit, true);
        assert.equal(out.testPassed, false);
        assert.match(out.testSummary, /^Stopped: it reached its limit of \d+ minutes; its use was not measured\.$/);
        assert.equal(out.usage, undefined, 'unknown, never zero');
      },
    );

  it('F-268-T05: an agy job stopped at its time says what its steps used', { skip: !unix }, async () => {
    // Invented numbers in agy's shape: each step's own use; their sum is the end result's.
    const step = (input_tokens: number, output_tokens: number, cache_read_tokens: number) =>
      JSON.stringify({
        event: 'step_update',
        step_update: { usage: { input_tokens, output_tokens, cache_read_tokens } },
      });
    // B-493-T06: the sandbox self-check comes first, inside the time limit; the job then runs until it ends.
    const untilStopped = (printed: string[], options: Parameters<typeof fakeAgy>[0] = {}) => {
      const agy = fakeAgy({
        ...options,
        job: `process.stdout.write(${JSON.stringify(printed.join('\n'))}); setInterval(() => {}, 1000);`,
      });
      const home = fakeHome();
      const work = mkdtempSync(join(tmpdir(), 'nerv-agy-late-'));
      dirs.push(agy.dir, home, work);
      return createAgentRunner('antigravity', {
        bin: agy.bin,
        agySandbox: agy.sandbox,
        timeoutMs: 25_000,
        env: { PATH: process.env.PATH ?? '', HOME: home },
      })(work, 'p', new AbortController().signal);
    };
    const steps = [step(1000, 20, 0), '{"event":"step_update"}', step(300, 10, 700)];
    const [out, silent, changed] = await Promise.allSettled([
      untilStopped(steps),
      untilStopped([]),
      untilStopped(steps, { versionAfterJob: '1.7.0' }),
    ]);
    assert.ok(out.status === 'fulfilled', String((out as PromiseRejectedResult).reason));
    assert.equal(out.value.reachedLimit, true);
    // The steps' 2030 and the self-check's 110.
    assert.equal(out.value.tokens, 2140);
    assert.doesNotMatch(out.value.testSummary, /not measured/);

    assert.ok(silent.status === 'fulfilled', String((silent as PromiseRejectedResult).reason));
    assert.equal(silent.value.reachedLimit, true);
    assert.equal(silent.value.testPassed, false);
    assert.match(
      silent.value.testSummary,
      /^Stopped: it reached its limit of \d+ minutes; its use was not measured\.$/,
    );
    assert.equal(silent.value.usage, undefined, 'unknown, never zero');

    // agy changed meanwhile: refused as any run of an agy that was not checked, never a limit whose work is kept.
    assert.ok(changed.status === 'rejected');
    assert.ok(changed.reason instanceof CodingAgentError);
    assert.match(changed.reason.message, /^antigravity timed out after 25000 ms; antigravity: agy changed from/);
    assert.deepEqual(changed.reason.spend, { tokens: 2140, costUsd: 0 });
    assert.equal(changed.reason.answer, undefined);
  });

  it('stops on timeout and on cancel', { skip: !unix && 'process groups are POSIX-only' }, async () => {
    const slow = fakeAgent('', { sleepMs: 30000 });
    const t0 = Date.now();
    // Requirement changed (F-268-T05): opencode reports no use while it works, so its time is its use limit.
    const late = await createAgentRunner('opencode', { bin: slow.bin, model: 'm', timeoutMs: 300 })(
      slow.work,
      'p',
      new AbortController().signal,
    );
    assert.equal(late.reachedLimit, true);
    const ac = new AbortController();
    const p = createAgentRunner('opencode', { bin: slow.bin, model: 'm', timeoutMs: 60000 })(slow.work, 'p', ac.signal);
    setTimeout(() => ac.abort(), 200);
    await assert.rejects(p, /cancelled/);
    assert.ok(Date.now() - t0 < 10000);
  });

  // The second agent ends at once, but what it started, with no output to hold open, does not.
  for (const [what, trap, output] of [
    ['an agent that ignores the stop, with what it started', "trap '' TERM", ''],
    ['what an agent started that ignores the stop', '', '>/dev/null 2>&1'],
  ])
    it(`B-591: ends ${what}`, { skip: !unix && 'process groups are POSIX-only' }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-stop-'));
      dirs.push(dir);
      const bin = join(dir, 'agent');
      // Both end by themselves after 20 s, whatever the test does.
      const wait = 'for i in 1 2 3 4 5 6 7 8 9 10; do sleep 2; done';
      writeFileSync(
        bin,
        `#!/bin/sh\n${trap}\n(trap '' TERM; echo > '${dir}/up'; ${wait}) ${output} &\necho $! > '${dir}/child'\n${wait}\n`,
      );
      chmodSync(bin, 0o755);
      const from = Date.now();
      const stop = new AbortController();
      const p = createAgentRunner('claude', { bin, timeoutMs: 60_000 })(dir, 'p', stop.signal);
      while (!existsSync(join(dir, 'up')) || !existsSync(join(dir, 'child')))
        await new Promise((r) => setTimeout(r, 20));
      stop.abort();
      await assert.rejects(p, /cancelled/);
      assert.ok(Date.now() - from < 15_000, 'not at its own end');
      await new Promise((r) => setTimeout(r, 200));
      assert.throws(() => process.kill(Number(readFileSync(join(dir, 'child'), 'utf8')), 0), /ESRCH/);
    });

  /** Stops an agent that has started `command` (JavaScript, ended after 5 s at the latest) in a group of its own or not. */
  async function stopWith(command: string, own: boolean, stopGraceMs: number) {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-tree-'));
    dirs.push(dir);
    const bin = join(dir, 'agent');
    const script = `const fs = require('node:fs'); setTimeout(() => process.exit(), 5000); ${command} fs.writeFileSync('up', '');`;
    writeFileSync(
      bin,
      `#!${process.execPath}
const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(script)}], { detached: ${own}, stdio: 'ignore' });
require('node:fs').writeFileSync('child', String(child.pid));
setTimeout(() => process.exit(), 5000);
`,
    );
    chmodSync(bin, 0o755);
    const stop = new AbortController();
    const p = createAgentRunner('claude', { bin, timeoutMs: 60_000, stopGraceMs })(dir, 'p', stop.signal);
    while (!existsSync(join(dir, 'up'))) await new Promise((r) => setTimeout(r, 20));
    const pid = Number(readFileSync(join(dir, 'child'), 'utf8'));
    stop.abort();
    await assert.rejects(p, /cancelled/);
    const runs = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    // One left is not signalled here: it ends by itself.
    const left = runs();
    return { left, said: (file: string) => existsSync(join(dir, file)) };
  }

  // Claude Code runs each command in a process group of its own.
  it(
    'B-591: ends a command in a process group of its own',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const polite = await stopWith(
        "process.on('SIGTERM', () => { fs.writeFileSync('asked', ''); process.exit(); });",
        true,
        3000,
      );
      assert.deepEqual([polite.left, polite.said('asked')], [false, true]);
      assert.equal((await stopWith("process.on('SIGTERM', () => {});", true, 300)).left, false);
    },
  );

  it(
    'B-591: gives what the agent started its time to end, although the agent ended at once',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const slow =
        "process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync('done', ''); process.exit(); }, 700));";
      const { left, said } = await stopWith(slow, false, 4000);
      assert.deepEqual([left, said('done')], [false, true]);
    },
  );

  it(
    'B-591: a stopped job ends although a program NERV cannot find holds its output open',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-orphan-'));
      dirs.push(dir);
      const bin = join(dir, 'agent');
      // In a group of its own, and its parent has ended; it ends by itself after 12 s.
      const middle = `require('node:child_process').spawn(process.execPath, ['-e', "require('node:fs').writeFileSync('up', ''); setTimeout(() => {}, 12000)"], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();`;
      writeFileSync(
        bin,
        `#!${process.execPath}
require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(middle)}], { stdio: 'inherit' });
setTimeout(() => {}, 12000);
`,
      );
      chmodSync(bin, 0o755);
      const stop = new AbortController();
      const p = createAgentRunner('claude', { bin, timeoutMs: 60_000, stopGraceMs: 300 })(dir, 'p', stop.signal);
      while (!existsSync(join(dir, 'up'))) await new Promise((r) => setTimeout(r, 20));
      const from = Date.now();
      stop.abort();
      await assert.rejects(p, /cancelled/);
      assert.ok(Date.now() - from < 6000, 'not when that program ends');
    },
  );

  it(
    "B-493-T10: another program's orphan that came as the agent ended is not named, nor ended",
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-other-'));
      dirs.push(dir);
      const [bin, psPath, over] = [join(dir, 'agent'), join(dir, 'ps'), join(dir, 'over')];
      // It ends by itself after 20 s. In the table it comes with the agent's end, its own parent gone.
      const other = spawn('/bin/sleep', ['20'], { detached: true, stdio: 'ignore' });
      const pid = other.pid!;
      writeFileSync(bin, `#!/bin/sh\ntrap ": > '${over}'; exit" TERM\n: > up\nwhile :; do sleep 0.1; done\n`, {
        mode: 0o755,
      });
      writeFileSync(
        psPath,
        `#!/bin/sh\n[ -e '${over}' ] && row='s/^( *${pid} +)[0-9]+/\\11/' || row='/^ *${pid} /d'\n/bin/ps "$@" | sed -E "$row"\n`,
        { mode: 0o755 },
      );
      try {
        const stop = new AbortController();
        const options = { bin, psPath, timeoutMs: 60_000, stopGraceMs: 2000 };
        const p = createAgentRunner('claude', options)(dir, 'p', stop.signal);
        while (!existsSync(join(dir, 'up'))) await new Promise((r) => setTimeout(r, 20));
        stop.abort();
        const said = await p.then(
          () => assert.fail('it was stopped'),
          (e: Error) => e.message,
        );
        assert.doesNotMatch(said, /still run/);
        assert.equal(other.exitCode ?? other.signalCode, null, 'still running');
      } finally {
        other.kill('SIGKILL');
      }
    },
  );

  it(
    'B-493-T10: what the agent starts on SIGTERM as it ends, in a group of its own, is ended or named in the result',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-late-'));
      dirs.push(dir);
      const bin = join(dir, 'agent');
      // It ends by itself after 8 s.
      writeFileSync(
        bin,
        `#!${process.execPath}
process.on('SIGTERM', () => {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: true, stdio: 'ignore' });
  require('node:fs').writeFileSync('child', String(child.pid));
  process.exit();
});
require('node:fs').writeFileSync('up', '');
setTimeout(() => {}, 12000);
`,
      );
      chmodSync(bin, 0o755);
      const stop = new AbortController();
      const p = createAgentRunner('claude', { bin, timeoutMs: 60_000, stopGraceMs: 300 })(dir, 'p', stop.signal);
      while (!existsSync(join(dir, 'up'))) await new Promise((r) => setTimeout(r, 20));
      stop.abort();
      const said = await p.then(
        () => assert.fail('it was stopped'),
        (e: Error) => e.message,
      );
      const pid = Number(readFileSync(join(dir, 'child'), 'utf8'));
      let runs = true;
      try {
        process.kill(pid, 0);
      } catch {
        runs = false;
      }
      assert.match(said, /^claude cancelled/);
      if (runs) assert.match(said, new RegExp(`something it started may still run: pid .*\\b${pid}\\b`));
      else assert.doesNotMatch(said, /still run/);
    },
  );

  for (const [what, script] of [
    ['hangs', "#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 1; done\n"],
    ['cannot be started', undefined],
  ] as const)
    for (const limited of [false, true])
      it(
        `B-493-T10: with a ps that ${what}, a job that is ${limited ? 'at its limit' : 'cancelled'} settles in seconds and says that it could not check`,
        { skip: !unix && 'process groups are POSIX-only', timeout: 40_000 },
        async () => {
          const dir = mkdtempSync(join(tmpdir(), 'nerv-agent-no-ps-'));
          dirs.push(dir);
          const bin = join(dir, 'agent');
          // Below a file: as for one that may not be started (EPERM), Node throws instead of telling it later.
          const psPath = script ? join(dir, 'ps') : join(bin, 'ps');
          writeFileSync(bin, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
          if (script) writeFileSync(psPath, script, { mode: 0o755 });
          const stop = new AbortController();
          const options = { bin, psPath, stopGraceMs: 300, timeoutMs: limited ? 300 : 60_000 };
          const from = Date.now();
          const p = createAgentRunner('codex', options)(dir, 'p', stop.signal);
          if (!limited) stop.abort();
          const said = await p.then(
            (out) => out.testSummary,
            (e: Error) => e.message,
          );
          assert.ok(Date.now() - from < 15_000, `${Date.now() - from} ms`);
          assert.match(said, limited ? /^Stopped: it reached its limit/ : /^codex cancelled/);
          assert.match(said, /could not check whether something it started still runs/);
        },
      );

  it('names a missing binary as a setup error', { skip: !unix && 'process groups are POSIX-only' }, async () => {
    await assert.rejects(
      createAgentRunner('opencode', { bin: '/nonexistent/opencode', model: 'm', timeoutMs: 1000 })(
        '/tmp',
        'p',
        new AbortController().signal,
      ),
      /setup: opencode is not installed or not on PATH \(\/nonexistent\/opencode\)/,
    );
  });

  it('B-564-T02: only Linux looks for tools in /home, which macOS answers slowly', (t) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    t.after(() => Object.defineProperty(process, 'platform', platform));
    const inHome = (value: string) => {
      Object.defineProperty(process, 'platform', { ...platform, value });
      return toolDirs('/invented').filter((d) => d.startsWith('/home/'));
    };
    assert.deepEqual(inHome('darwin'), []);
    assert.deepEqual(inHome('linux'), ['/home/linuxbrew/.linuxbrew/bin']);
  });

  it(
    'B-199: finds the agent in a known user tool folder when the service PATH lacks it; a missing agent stays a setup message',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-b199-home-'));
      const work = mkdtempSync(join(tmpdir(), 'nerv-b199-work-'));
      try {
        const env = { PATH: '/usr/bin:/bin', HOME: home };
        const bin = join(home, '.local', 'bin');
        assert.deepEqual(toolDirs(home).slice(-2), [bin, join(home, '.opencode', 'bin')]);
        // Only the user folders, so a codex installed on this machine's system folders does not answer the missing case.
        const dirs = toolDirs(home).filter((d) => d.startsWith(home));
        await assert.rejects(
          createAgentRunner('codex', { timeoutMs: 10000, env, toolDirs: dirs })(
            work,
            'p',
            new AbortController().signal,
          ),
          /^Error: setup: codex is not installed or not on PATH \(codex\)$/,
        );
        (await import('node:fs')).mkdirSync(bin, { recursive: true });
        writeFileSync(
          join(bin, 'codex'),
          '#!/bin/sh\necho \'{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}\'\n',
        );
        chmodSync(join(bin, 'codex'), 0o755);
        const out = await createAgentRunner('codex', { timeoutMs: 10000, env, toolDirs: dirs })(
          work,
          'p',
          new AbortController().signal,
        );
        assert.equal(out.testPassed, true, out.testSummary);
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it(
    'B-512-T01: a codex run that ends on its usage limit fails with the limit named, not a completed exit 1',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-b512-home-'));
      const work = mkdtempSync(join(tmpdir(), 'nerv-b512-work-'));
      try {
        const bin = join(home, '.local', 'bin');
        (await import('node:fs')).mkdirSync(bin, { recursive: true });
        // An invented codex exec JSON stream: a thread, then the error and the failed turn.
        const events = [
          { type: 'thread.started', thread_id: 'invented' },
          { type: 'turn.started' },
          { type: 'error', message: 'You have hit your usage limit. Try again later.' },
          { type: 'turn.failed', error: { message: 'You have hit your usage limit. Try again later.' } },
        ];
        writeFileSync(
          join(bin, 'codex'),
          `#!/bin/sh\n${events.map((e) => `echo '${JSON.stringify(e)}'`).join('\n')}\nexit 1\n`,
        );
        chmodSync(join(bin, 'codex'), 0o755);
        const dirs = toolDirs(home).filter((d) => d.startsWith(home));
        await assert.rejects(
          createAgentRunner('codex', { timeoutMs: 10000, env: { PATH: '/usr/bin:/bin', HOME: home }, toolDirs: dirs })(
            work,
            'p',
            new AbortController().signal,
          ),
          /codex exit 1: usage limit/,
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it('refuses to run on Windows with a named setup error', async () => {
    await assert.rejects(
      createAgentRunner('claude', { timeoutMs: 1000 }, 'win32')('/w', 'p', new AbortController().signal),
      /setup: coding jobs run on macOS and Linux bases, not Windows/,
    );
  });
  it('B-556: every agent refuses there before a worktree is made, and none refuses elsewhere', () => {
    for (const kind of ['claude', 'codex', 'antigravity', 'opencode'] as const) {
      const options = { timeoutMs: 1000, model: 'm' };
      assert.equal(createAgentRunner(kind, options, 'win32').refusal?.(), NO_CODING_ON_WINDOWS, kind);
      assert.equal(createAgentRunner(kind, options, 'darwin').refusal?.(), undefined, kind);
    }
  });
});

/** F-232-T01: agy's stream-json, as `agy -p … --output-format stream-json` prints it (invented text and ids). */
const agyStream = (result: Record<string, unknown>) =>
  [
    { event: 'init', conversation_id: 'c-1', init: { model: 'gemini-4-neon-medium', cwd: '/w' } },
    { event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 1, state: 'ACTIVE', text_delta: 'Do' } },
    {
      event: 'step_update',
      step_update: {
        conversation_id: 'c-1',
        step_index: 1,
        state: 'DONE',
        text_delta: 'ne',
        usage: { input_tokens: 10, output_tokens: 2, thinking_tokens: 1, cache_read_tokens: 0, total_tokens: 12 },
      },
    },
    {
      event: 'result',
      result: {
        conversation_id: 'c-1',
        status: 'SUCCESS',
        response: 'Done',
        num_turns: 1,
        usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 300, total_tokens: 120 },
        ...result,
      },
    },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n') + '\n';

it('F-216-T09: a local model is any name Ollama gives one, also a long one from Hugging Face; never a -cloud tag', () => {
  const long = `hf.co/invented-team/${'Invented-Coder-30B-A3B-Instruct-'.repeat(2)}GGUF:UD-Q4_K_XL`;
  assert.ok(long.length > 60);
  for (const name of ['qwen3-coder:30b', 'team/coder:7b', long]) assert.equal(isLocalModel(name), true, name);
  for (const name of ['', 'two words', '-flag', 'x'.repeat(201), 'qwen3-coder:480b-cloud'])
    assert.equal(isLocalModel(name), false, name);
});

describe('F-232-T01 the agy (Antigravity) adapter', () => {
  it('runs agy in print mode with stream-json, its sandbox, workspace-only files and no allowed command; never a bypass', () => {
    const wt = mkdtempSync(join(tmpdir(), 'nerv-agy-wt-'));
    dirs.push(wt);
    const agy = buildAgentCommand('antigravity', { prompt: 'do X', worktree: wt, model: 'gemini-4-neon-medium' });
    assert.equal(agy.file, 'agy');
    const settings = JSON.parse(agy.args[agy.args.indexOf('--settings') + 1]!);
    assert.deepEqual(agy.args, [
      '-p',
      // B-523-T01 (review of #2344): agy is told to read AGENTS.md first, a deliberate change of this expectation.
      `${JOB_RULES}\n\nRead AGENTS.md in the working directory before anything else: its rules hold except where the job rules above replace them.\n\ndo X`,
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      // B-493-T06: no shared agy server, whose version and sandbox the self-check would not see.
      '--no-server',
      '--sandbox',
      '--mode',
      'accept-edits',
      '--settings',
      JSON.stringify(settings),
      '--model',
      'gemini-4-neon-medium',
    ]);
    // B-377: file tools stay in the worktree. B-493-T06 changed the requirement (it was the job commands of B-375): agy
    // lets a command allowed by rule leave its sandbox without asking, so none is allowed by rule.
    assert.equal(settings.allowNonWorkspaceAccess, false);
    assert.deepEqual(settings.permissions.allow, []);
    assert.ok(!agy.args.some((a) => /bypass|dangerously|full-auto|yolo/i.test(a)), agy.args.join(' '));
    // "default" (no model) leaves agy's own default.
    assert.ok(!buildAgentCommand('antigravity', { prompt: 'x', worktree: wt }).args.includes('--model'));
  });

  it('reads the result, its summed usage and conversation from the stream; subscription cost unknown', () => {
    assert.deepEqual(parseAgentOutput('antigravity', agyStream({})), {
      ok: true,
      text: 'Done',
      tokens: 420,
      costUsd: null,
      sessionId: 'c-1',
    });
  });

  it('a refused action fails the run and names it: headless agy cannot ask', () => {
    const out = parseAgentOutput(
      'antigravity',
      agyStream({ response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] }),
    );
    assert.equal(out.ok, false);
    assert.match(out.text, /agy refused: command \(Bash\)/);
    const failed = parseAgentOutput('antigravity', agyStream({ status: 'ERROR', response: '' }));
    assert.equal(failed.ok, false);
    assert.match(failed.text, /agy ended ERROR/);
  });

  it('a stream with no result is unreadable', () => {
    assert.throws(() => parseAgentOutput('antigravity', '{"event":"init"}\nnot json\n'), /no result/);
  });

  it(
    'runs a fake agy in the worktree with the job git objects of its own and maps its stream',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      // B-493-T06: the fake answers the sandbox self-check first; the job's run records its environment.
      const agy = fakeAgy({
        job: `fs.writeFileSync('env.json', JSON.stringify({ argv, env: process.env })); process.stdout.write(${JSON.stringify(agyStream({}))});`,
      });
      const home = fakeHome();
      const work = mkdtempSync(join(tmpdir(), 'nerv-fake-worktree-'));
      dirs.push(agy.dir, home, work);
      const out = await createAgentRunner('antigravity', {
        bin: agy.bin,
        agySandbox: agy.sandbox,
        timeoutMs: 40000,
        env: { PATH: process.env.PATH ?? '', HOME: home, NERV_SECRET: 'no' },
      })(work, 'fix it', new AbortController().signal);
      assert.deepEqual(out, { testPassed: true, testSummary: 'Done', report: 'Done', tokens: 530, costUsd: 0 });
      const rec = JSON.parse(readFileSync(join(work, 'env.json'), 'utf8')) as {
        argv: string[];
        env: Record<string, string>;
      };
      assert.equal(rec.argv[0], '-p');
      assert.ok(rec.argv[1]!.endsWith('fix it'));
      assert.equal(rec.env.NERV_SECRET, undefined);
    },
  );

  it('names a missing agy as a setup error', { skip: !unix && 'process groups are POSIX-only' }, async () => {
    await assert.rejects(
      createAgentRunner('antigravity', { bin: '/nonexistent/agy', timeoutMs: 1000 })(
        '/tmp',
        'p',
        new AbortController().signal,
      ),
      /setup: antigravity is not installed or not on PATH \(\/nonexistent\/agy\)/,
    );
  });

  it(
    'agy that stops because headless mode cannot ask says so in the job',
    { skip: !unix && 'process groups are POSIX-only' },
    async () => {
      const agy = fakeAgy({
        job: `console.error('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.'); process.exit(1);`,
      });
      const home = fakeHome();
      const work = mkdtempSync(join(tmpdir(), 'nerv-agy-refused-'));
      dirs.push(agy.dir, home, work);
      const out = await createAgentRunner('antigravity', {
        bin: agy.bin,
        agySandbox: agy.sandbox,
        timeoutMs: 40000,
        env: { PATH: process.env.PATH ?? '', HOME: home },
      })(work, 'p', new AbortController().signal);
      assert.equal(out.testPassed, false);
      assert.match(out.testSummary, /antigravity exit 1: .*headless mode cannot prompt/s);
    },
  );
});

describe('B-591-T02: a stopped agent keeps what it reported before the stop', { skip: !unix }, () => {
  const assistant = (id: string, usage: Record<string, unknown>, text = 'working') =>
    JSON.stringify({ type: 'assistant', message: { id, usage, content: [{ type: 'text', text }] } });

  /** Starts a fake agent that writes `stdout` and waits until stopped; cancels once `ready` matches the stream. */
  const cancelAfter = async (
    kind: 'claude' | 'codex' | 'opencode',
    stdout: string,
    ready: (seen: string) => boolean,
  ) => {
    const slow = fakeAgent(stdout, { sleepMs: 30_000 });
    const ac = new AbortController();
    let seen = '';
    const run = createAgentRunner(kind, {
      bin: slow.bin,
      ...(kind === 'opencode' ? { model: 'm' } : {}),
      timeoutMs: 60_000,
      stopGraceMs: 300,
    })(
      slow.work,
      'p',
      ac.signal,
      (chunk) => {
        seen += chunk;
        if (!ac.signal.aborted && ready(seen)) ac.abort();
      },
      (message) => {
        seen += JSON.stringify(message);
        if (!ac.signal.aborted && ready(seen)) ac.abort();
      },
    );
    let err: unknown;
    try {
      await run;
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof CodingAgentError, String(err));
    return err;
  };

  it('claude cancelled keeps each message once, never counts a block twice, and marks it incomplete', async () => {
    const first = {
      input_tokens: 100,
      output_tokens: 5,
      cache_read_input_tokens: 500,
      cache_creation_input_tokens: 50,
    };
    const second = { input_tokens: 200, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const printed = [
      assistant('m1', first, 'step one'),
      // Same message id with a later block: replaces the earlier count, never adds to it.
      assistant('m1', { ...first, output_tokens: 25 }, 'step one done'),
      assistant('m2', second, 'step two'),
      // Cut mid-JSON when the stop arrives: ignored, never estimated.
      '{"type":"assistant","message":{"id":"m3","usage":{"input_tokens":999',
    ].join('\n');
    const err = await cancelAfter('claude', printed, (seen) => seen.includes('step two'));
    assert.match(err.message, /^claude cancelled; reported usage may be incomplete$/);
    assert.equal(err.incomplete, true);
    assert.equal(err.spend.tokens, 885);
    assert.equal(err.spend.costUsd, 0);
    assert.equal(err.spend.costUnknown, true);
    assert.equal(err.spend.tokensUnknown, undefined);
    assert.deepEqual(err.spend.usage, [
      { inputTokens: 650, outputTokens: 25, cacheReadTokens: 500, cacheWriteTokens: 50, reasoningTokens: null },
      { inputTokens: 200, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null },
    ]);
  });

  it('claude cancelled after a result event uses that result without adding assistant messages', async () => {
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const printed =
      [
        assistant('m1', usage, 'hi'),
        JSON.stringify({ type: 'result', is_error: false, result: 'done', total_cost_usd: 0.15, usage }),
      ].join('\n') + '\n';
    const err = await cancelAfter('claude', printed, (seen) => seen.includes('"total_cost_usd"'));
    assert.match(err.message, /reported usage may be incomplete/);
    assert.equal(err.incomplete, true);
    assert.equal(err.spend.tokens, 120);
    assert.equal(err.spend.costUsd, 0.15);
    assert.equal(err.spend.costUnknown, undefined);
    assert.equal(err.spend.usage?.length, 1);
  });

  it('claude timed out keeps what it reported before the timeout and says it may be incomplete', async () => {
    const base = { input_tokens: 40, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 };
    const printed = [assistant('m1', base), assistant('m1', { ...base, output_tokens: 30 })].join('\n') + '\n';
    // As on a busy Mac: the agent is slow to start.
    const slow = fakeAgent(printed, { sleepMs: 30_000, startMs: 600 });
    let err: unknown;
    try {
      await limitWhenSeen(
        createAgentRunner('claude', { bin: slow.bin, timeoutMs: LONG_LIMIT_MS, stopGraceMs: 300 }),
        (seen) => seen.split('working').length > 2,
      )(slow.work, 'p', new AbortController().signal);
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof CodingAgentError, String(err));
    assert.match(err.message, /^claude timed out after \d+ ms; reported usage may be incomplete$/);
    assert.equal(err.incomplete, true);
    assert.equal(err.spend.tokens, 170);
    assert.equal(err.spend.costUsd, 0);
    assert.equal(err.spend.costUnknown, true);
    assert.deepEqual(err.spend.usage, [
      { inputTokens: 140, outputTokens: 30, cacheReadTokens: 100, cacheWriteTokens: 0, reasoningTokens: null },
    ]);
  });

  it('claude, codex and opencode that reported nothing before a stop record tokens as unknown, not 0', async () => {
    const claudeSilent = await cancelAfter(
      'claude',
      JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'ready' }] } }) + '\n',
      (seen) => seen.includes('ready'),
    );
    assert.match(claudeSilent.message, /^claude cancelled; no usage reported before the stop$/);
    assert.equal(claudeSilent.incomplete, false);
    assert.deepEqual(claudeSilent.spend, { tokens: 0, costUsd: 0, tokensUnknown: true, costUnknown: true });

    const codexSilent = await cancelAfter('codex', JSON.stringify({ type: 'turn.started' }) + '\n', (seen) =>
      seen.includes('turn.started'),
    );
    assert.match(codexSilent.message, /^codex cancelled; no usage reported before the stop$/);
    assert.equal(codexSilent.incomplete, false);
    assert.deepEqual(codexSilent.spend, { tokens: 0, costUsd: 0, tokensUnknown: true });

    const opencodeSilent = await cancelAfter('opencode', 'working\n', (seen) => seen.includes('working'));
    assert.match(opencodeSilent.message, /^opencode cancelled; no usage reported before the stop$/);
    assert.equal(opencodeSilent.incomplete, false);
    assert.deepEqual(opencodeSilent.spend, { tokens: 0, costUsd: 0, tokensUnknown: true });
  });

  it('codex cancelled and timed out keep completed turns and say the count may be incomplete', async () => {
    const turn = (usage: Record<string, number>) => JSON.stringify({ type: 'turn.completed', usage });
    const turns = [
      turn({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 }),
      turn({ input_tokens: 50, output_tokens: 10, reasoning_output_tokens: 3 }),
      '{"type":"turn.comp',
    ].join('\n');
    const cancelled = await cancelAfter('codex', turns, (seen) => seen.includes('{"type":"turn.comp'));
    assert.match(cancelled.message, /^codex cancelled; reported usage may be incomplete$/);
    assert.equal(cancelled.incomplete, true);
    assert.equal(cancelled.spend.tokens, 180);
    assert.equal(cancelled.spend.costUsd, 0);
    assert.equal(cancelled.spend.tokensUnknown, undefined);
    assert.deepEqual(cancelled.spend.usage, [
      { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: null, reasoningTokens: null },
      { inputTokens: 50, outputTokens: 10, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: 3 },
    ]);

    // As on a busy Mac: the agent is slow to start.
    const slow = fakeAgent(turns, { sleepMs: 30_000, startMs: 600 });
    const timedOut = await limitWhenSeen(
      createAgentRunner('codex', { bin: slow.bin, timeoutMs: LONG_LIMIT_MS, stopGraceMs: 300 }),
      (seen) => seen.endsWith('{"type":"turn.comp'),
    )(slow.work, 'p', new AbortController().signal);
    assert.equal(timedOut.reachedLimit, true);
    assert.equal(timedOut.testPassed, false);
    assert.equal(timedOut.tokens, 180);
    assert.equal(timedOut.tokensUnknown, undefined);
    assert.match(timedOut.testSummary, /may be incomplete/);
    assert.doesNotMatch(timedOut.testSummary, /not measured/);
    assert.deepEqual(timedOut.usage, cancelled.spend.usage);
  });

  it('agy cancelled keeps each step once or result without double-counting, and marks it incomplete', async () => {
    const step = (step_index: number, state: string, usage: Record<string, number>) =>
      JSON.stringify({ event: 'step_update', step_update: { step_index, state, usage } });
    const cancelAgy = async (lines: string[]) => {
      const marker = JSON.stringify({ event: 'step_update', step_update: { state: 'ACTIVE', text_delta: 'done' } });
      const printed = [...lines, marker].join('\n') + '\n';
      const agy = fakeAgy({
        job: `process.stdout.write(${JSON.stringify(printed)}); setInterval(() => {}, 1000);`,
      });
      const home = fakeHome();
      const work = mkdtempSync(join(tmpdir(), 'nerv-agy-cancel-'));
      dirs.push(agy.dir, home, work);
      const ac = new AbortController();
      let seen = '';
      let err: unknown;
      try {
        await createAgentRunner('antigravity', {
          bin: agy.bin,
          agySandbox: agy.sandbox,
          timeoutMs: 40_000,
          stopGraceMs: 300,
          env: { PATH: process.env.PATH ?? '', HOME: home },
        })(work, 'p', ac.signal, (chunk) => {
          seen += chunk;
          if (!ac.signal.aborted && seen.includes('"text_delta":"done"')) ac.abort();
        });
      } catch (e) {
        err = e;
      }
      assert.ok(err instanceof CodingAgentError, String(err));
      return err;
    };

    const repeated = await cancelAgy([
      step(1, 'ACTIVE', { input_tokens: 100, output_tokens: 5, cache_read_tokens: 0 }),
      step(1, 'DONE', { input_tokens: 100, output_tokens: 20, cache_read_tokens: 0 }),
      step(2, 'DONE', { input_tokens: 50, output_tokens: 10, cache_read_tokens: 300 }),
    ]);
    assert.match(repeated.message, /^antigravity cancelled; reported usage may be incomplete$/);
    assert.equal(repeated.incomplete, true);
    // Step 1 counted once (120) + step 2 (360) + self-check (110).
    assert.equal(repeated.spend.tokens, 590);
    assert.equal(repeated.spend.costUsd, 0);

    const usage = { input_tokens: 100, output_tokens: 20, cache_read_tokens: 300 };
    const withResult = await cancelAgy([
      step(1, 'DONE', { input_tokens: 100, output_tokens: 20, cache_read_tokens: 0 }),
      JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok', usage } }),
    ]);
    // Result (420) + self-check (110), never adding step_update on top of result.
    assert.equal(withResult.spend.tokens, 530);
    assert.equal(withResult.incomplete, true);
  });

  it('agy cancelled during its self-check before any usage records tokens as unknown', async () => {
    const agy = fakeAgy({ inside: 'hang' });
    const home = fakeHome();
    const work = mkdtempSync(join(tmpdir(), 'nerv-agy-check-cancel-'));
    dirs.push(agy.dir, home, work);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1200);
    let err: unknown;
    try {
      await createAgentRunner('antigravity', {
        bin: agy.bin,
        agySandbox: agy.sandbox,
        timeoutMs: 40_000,
        stopGraceMs: 300,
        env: { PATH: process.env.PATH ?? '', HOME: home },
      })(work, 'p', ac.signal);
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof CodingAgentError, String(err));
    assert.match(err.message, /antigravity cancelled/);
    assert.equal(err.incomplete, false);
    assert.deepEqual(err.spend, { tokens: 0, costUsd: 0, tokensUnknown: true });
  });
});
