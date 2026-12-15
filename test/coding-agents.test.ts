import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { toolDirs } from '../src/coding-job.ts';
import { JOB_RULES } from '../src/job-commands.ts';
import { buildAgentCommand, createAgentRunner, parseAgentOutput, scrubAgentEnv } from '../src/coding-agents.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake agent binary: records its argv, cwd and environment, prints `stdout`, then exits or sleeps. */
const fakeAgent = (stdout: string, opts: { exit?: number; sleepMs?: number } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-fake-agent-'));
  dirs.push(dir);
  const bin = join(dir, 'agent');
  const record = join(dir, 'record.json');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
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
      'json',
      '--permission-mode',
      'acceptEdits',
      '--setting-sources=',
      '--settings',
      JSON.stringify(settings),
      '--append-system-prompt',
      JOB_RULES,
      '--max-budget-usd',
      '2',
      '--model',
      'opus',
    ]);
    const codex = buildAgentCommand('codex', { prompt: 'do X', worktree: '/w' });
    assert.deepEqual(codex.args, ['exec', '--json', '-C', '/w', '--sandbox', 'workspace-write', 'do X']);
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
    // F-166-T27: the usage delta for the work-usage store comes with the result (input includes the cache counts).
    assert.deepEqual(out, {
      ok: true,
      text: 'Done: 3 tests pass',
      tokens: 125,
      costUsd: 0.42,
      sessionId: 's-1',
      usage: [
        { inputTokens: 105, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: null, reasoningTokens: null },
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
    // F-166-T27: one usage delta per turn for the work-usage store.
    assert.deepEqual(out, {
      ok: true,
      text: 'final answer',
      tokens: 25,
      costUsd: null,
      sessionId: null,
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
      usage: [],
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
        tokens: 7,
        costUsd: 0.1,
        usage: [
          { inputTokens: 3, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
        ],
      });
      const rec = fake.recorded();
      assert.equal(rec.cwd, (await import('node:fs')).realpathSync(fake.work));
      assert.equal(rec.argv[1], 'fix it');
      assert.equal(rec.env.NERV_SECRET, undefined);
    },
  );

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

  it('stops on timeout and on cancel', { skip: !unix && 'process groups are POSIX-only' }, async () => {
    const slow = fakeAgent('', { sleepMs: 30000 });
    const t0 = Date.now();
    await assert.rejects(
      createAgentRunner('opencode', { bin: slow.bin, model: 'm', timeoutMs: 300 })(
        slow.work,
        'p',
        new AbortController().signal,
      ),
      /timed out after 300 ms/,
    );
    const ac = new AbortController();
    const p = createAgentRunner('opencode', { bin: slow.bin, model: 'm', timeoutMs: 60000 })(slow.work, 'p', ac.signal);
    setTimeout(() => ac.abort(), 200);
    await assert.rejects(p, /cancelled/);
    assert.ok(Date.now() - t0 < 10000);
  });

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

  it('refuses to run on Windows with a named setup error', async () => {
    await assert.rejects(
      createAgentRunner('claude', { timeoutMs: 1000 }, 'win32')('/w', 'p', new AbortController().signal),
      /setup: coding jobs run on macOS and Linux bases, not Windows/,
    );
  });
});
