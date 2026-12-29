import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, mock } from 'node:test';
import {
  ApiCreditSpend,
  createClaudeSdkRunner,
  SDK_MODELS,
  type SdkQuery,
  creditBackAt,
} from '../src/claude-sdk-runner.ts';
import { JOB_TOOLS } from '../src/job-tools.ts';
import { validateApiCredit } from '../src/config.ts';
import { JOB_RULES, jobSystemRules } from '../src/job-commands.ts';

/** An invented key: never a real one, never sent anywhere (the SDK below is a fake). */
const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';

type Call = Parameters<SdkQuery>[0];

/** A fake Agent SDK: records what it was given, says something, then ends with the result `result` builds. */
function fakeSdk(result: (call: Call) => Record<string, unknown>, ...said: string[]) {
  const calls: Call[] = [];
  const query: SdkQuery = (call) => {
    calls.push(call);
    return (async function* () {
      for (const text of said.length ? said : ['Working on it.'])
        yield { type: 'assistant', message: { content: [{ type: 'text', text }] } } as never;
      yield { type: 'result', ...result(call) } as never;
    })();
  };
  return { query, calls };
}

const success = (cost = 0.12) => ({
  subtype: 'success',
  is_error: false,
  result: 'Committed the change.',
  total_cost_usd: cost,
  session_id: 's1',
  modelUsage: {
    'claude-sonnet-5-5': {
      inputTokens: 100,
      outputTokens: 50,
      cacheReadInputTokens: 1000,
      cacheCreationInputTokens: 10,
    },
  },
});

/** The per-job token the fake credit hands out: what the SDK sees instead of the key. */
const JOB_TOKEN = 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN';

/** A fake API-credit proxy: grants a token with the budget asked, reports the cost the proxy would have counted. */
function fakeCredit(key: string | undefined, cost: number) {
  const grants: { budgetUsd: number; revoked: boolean }[] = [];
  return {
    grants,
    key: () => key,
    grant: async (budgetUsd: number) => {
      const g = { budgetUsd, revoked: false };
      grants.push(g);
      return {
        baseUrl: 'http://127.0.0.1:9',
        token: JOB_TOKEN,
        usage: () => ({ tokens: 1160, costUsd: cost }),
        idle: async () => {},
        revoke: () => void (g.revoked = true),
      };
    },
  };
}

function setup(
  opts: { key?: string | undefined; caps?: { jobUsd: number; dayUsd: number }; spent?: number; cost?: number } = {},
) {
  const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
  if (opts.spent) spend.settle(spend.reserve('2026-12-13', opts.spent), opts.spent);
  const credit = fakeCredit('key' in opts ? opts.key : FAKE_KEY, opts.cost ?? 0.12);
  return {
    spend,
    credit,
    deps: {
      credit,
      caps: opts.caps ?? { jobUsd: 1, dayUsd: 5 },
      spend,
      today: () => '2026-12-13',
      timeoutMs: 10_000,
      env: { PATH: '/usr/bin', HOME: '/home/owner', NERV_TOKEN: 'nerv-secret-token-000000000000', OTHER: 'x' },
    },
  };
}

describe('F-213-T02: a queue step on the Claude Agent SDK, billed to the API credit', () => {
  it('runs in the worktree with the chosen model, the key only in the SDK environment, the coding tools only', async () => {
    const sdk = fakeSdk(() => success());
    const { deps, credit } = setup();
    const out = await createClaudeSdkRunner({ ...deps, model: 'claude-haiku-5-5', query: sdk.query })(
      '/tmp/wt',
      'Work on step X',
      new AbortController().signal,
    );
    const { prompt, options } = sdk.calls[0]!;
    assert.equal(prompt, 'Work on step X');
    assert.equal(options.cwd, '/tmp/wt');
    assert.equal(options.model, 'claude-haiku-5-5');
    // The proxy holds the key: the SDK and its CLI get only the proxy's address and this job's token.
    assert.equal(options.env?.ANTHROPIC_API_KEY, JOB_TOKEN);
    assert.equal(options.env?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:9');
    assert.ok(!JSON.stringify(options).includes(FAKE_KEY));
    assert.equal(options.env?.NERV_TOKEN, undefined, "NERV's own secrets never reach the agent");
    assert.equal(options.env?.OTHER, undefined);
    // Review of #1587: the CLI strips Anthropic and cloud credentials from its tool subprocesses only with this set,
    // and then runs in the default mode whatever is asked, so edits are allowed by canUseTool inside the worktree.
    assert.equal(options.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, '1');
    assert.equal(options.permissionMode, 'default');
    // B-385: no settings file is loaded, neither the repository's (a step cannot widen its limits) nor the owner's (their
    // hooks, plugins and MCP servers are not the job's, and a failing user hook ended job coding-f-104-t02-ff022e81).
    assert.deepEqual(options.settingSources, []);
    assert.deepEqual(options.tools, [...JOB_TOOLS]);
    // B-614: with no server of NERV's own too: one that a file names would be started outside the sandbox.
    assert.equal(options.strictMcpConfig, true);
    assert.equal(options.mcpServers, undefined);
    assert.ok(!(JOB_TOOLS as readonly string[]).includes('EnterWorktree'));
    assert.equal(options.maxBudgetUsd, 1);
    assert.deepEqual(out, {
      testPassed: true,
      testSummary: 'Committed the change.',
      // B-467-T06 (requirement changed: the whole last message is kept, for the PR's text).
      report: 'Committed the change.',
      tokens: 1160,
      costUsd: 0.12,
    });
    assert.deepEqual(credit.grants, [{ budgetUsd: 1, revoked: true }], 'the token is revoked when the job ends');
  });

  it('defaults to Sonnet and refuses a model outside the pick list', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    assert.equal(sdk.calls[0]!.options.model, 'claude-sonnet-5-5');
    assert.deepEqual([...SDK_MODELS], ['claude-sonnet-5-5', 'claude-haiku-5-5']);
    assert.throws(
      () => createClaudeSdkRunner({ ...deps, model: 'claude-opus-5-5', query: sdk.query }),
      /Sonnet or Haiku/,
    );
  });

  it('denies every tool call the permission mode does not already allow', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    const decision = await sdk.calls[0]!.options.canUseTool!('WebFetch', {}, {
      signal: new AbortController().signal,
      toolUseID: 't',
      requestId: 'r',
    } as never);
    assert.equal(decision?.behavior, 'deny');
  });

  it('B-437-T01: a queue job gets only the nerv-queue server, its tools allowed and no other MCP tool', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    const queueMcp = { command: '/usr/bin/node', args: ['cli.ts', 'mcp-queue', '--queue', '2', '--home', '/h'] };
    await createClaudeSdkRunner({ ...deps, query: sdk.query, queueMcp })('/tmp/wt', 'p', new AbortController().signal);
    const { options } = sdk.calls[0]!;
    assert.deepEqual(options.mcpServers, { 'nerv-queue': { type: 'stdio', ...queueMcp } });
    assert.equal(options.strictMcpConfig, true);
    const ask = (tool: string) =>
      options.canUseTool!(tool, {}, { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as never);
    assert.equal((await ask('mcp__nerv-queue__queue_progress'))?.behavior, 'allow');
    assert.equal((await ask('mcp__nerv-queue__queue_report'))?.behavior, 'allow');
    assert.equal((await ask('mcp__other__anything'))?.behavior, 'deny');
  });

  it("B-523-T01: the SDK's system prompt appends jobSystemRules for the worktree (no setting source loads AGENTS.md)", async () => {
    const wt = mkdtempSync(join(tmpdir(), 'nerv-b523-sdk-'));
    try {
      writeFileSync(join(wt, 'AGENTS.md'), 'planted\n');
      const sdk = fakeSdk(() => success());
      const { deps } = setup();
      await createClaudeSdkRunner({ ...deps, query: sdk.query })(wt, 'p', new AbortController().signal);
      const { options } = sdk.calls[0]!;
      assert.deepEqual(options.settingSources, []);
      assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', append: jobSystemRules(wt) });
      assert.doesNotMatch(jobSystemRules(wt), /planted/, 'outside a running job no folder AGENTS.md is read');
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it('B-437-T01: a job outside a queue gets no MCP server', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    assert.equal(sdk.calls[0]!.options.mcpServers, undefined);
  });

  it('allows edits inside the worktree only; reads, commands and the rest go to the permission rules, else denied', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    const ask = (tool: string, input: Record<string, unknown>) =>
      sdk.calls[0]!.options.canUseTool!(tool, input, {
        signal: new AbortController().signal,
        toolUseID: 't',
        requestId: 'r',
      } as never);
    assert.equal((await ask('Edit', { file_path: '/tmp/wt/src/a.ts' }))?.behavior, 'allow');
    assert.equal((await ask('Write', { file_path: 'docs/b.md' }))?.behavior, 'allow');
    assert.equal((await ask('Edit', { file_path: '/tmp/wt/../elsewhere/a.ts' }))?.behavior, 'deny');
    assert.equal((await ask('Write', { file_path: '/tmp/wt-other/a.ts' }))?.behavior, 'deny');
    assert.equal((await ask('Edit', {}))?.behavior, 'deny');
    assert.equal((await ask('Bash', { command: 'env' }))?.behavior, 'deny');
    assert.equal((await ask('Read', { file_path: '/home/owner/.nerv/seat-keys/api-credit' }))?.behavior, 'deny');
  });

  it('B-375: every Bash call passes the job command check before the permission rules, inside the sandbox', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    const { options } = sdk.calls[0]!;
    const matcher = options.hooks?.PreToolUse?.[0];
    assert.equal(matcher?.matcher, 'Bash');
    assert.equal(matcher?.onFailure, 'block', 'a hook that fails blocks the command');
    const decide = async (command: string) => {
      const out = (await matcher!.hooks[0]!(
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never,
        't',
        { signal: new AbortController().signal },
      )) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
      return out.hookSpecificOutput;
    };
    assert.equal((await decide('npm test'))?.permissionDecision, 'allow');
    assert.equal((await decide('git commit -m "Fix it"'))?.permissionDecision, 'allow');
    const push = await decide('git push origin v1.0.0');
    assert.equal(
      push?.permissionDecision,
      'deny',
      "the owner's allow rule for git push origin v* does not reach a job",
    );
    assert.match(push?.permissionDecisionReason ?? '', /NERV pushes/);
    for (const refused of ['curl https://example.invalid', 'cd ..', 'npm test && git push', 'node a.mjs /etc/hosts'])
      assert.equal((await decide(refused))?.permissionDecision, 'deny', refused);
    const ask = (command: string) =>
      options.canUseTool!('Bash', { command }, {
        signal: new AbortController().signal,
        toolUseID: 't',
        requestId: 'r',
      } as never);
    assert.equal((await ask('npm test'))?.behavior, 'allow');
    assert.equal((await ask('git push'))?.behavior, 'deny');
    // The code a command runs is confined too: no network but loopback, no command outside the sandbox.
    // The job rules (who commits, who pushes, which commands run) go with the system prompt; the task prompt is unchanged.
    assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', append: JOB_RULES });
    assert.match(JOB_RULES, /git commit/);
    assert.match(JOB_RULES, /AUTO_MERGE.*the commit landed.*git log -1/); // B-452-T05
    assert.match(JOB_RULES, /NERV pushes the branch and opens the PR after the owner approves/);
    assert.equal(options.sandbox?.enabled, true);
    assert.equal(options.sandbox?.failIfUnavailable, true);
    assert.equal(options.sandbox?.allowUnsandboxedCommands, false);
    assert.deepEqual(options.sandbox?.network?.allowedDomains, []);
    assert.equal(options.sandbox?.network?.allowLocalBinding, true);
  });

  // B-377-T01: whatever allow rules exist, a job reads only inside its worktree: a PreToolUse hook for Read, Glob, Grep.
  it('B-377: Read, Glob and Grep outside the worktree are refused by a hook before any allow rule', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup();
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    const matcher = sdk.calls[0]!.options.hooks?.PreToolUse?.find((m) => m.matcher === 'Read|Glob|Grep');
    assert.ok(matcher, 'a hook for Read, Glob and Grep');
    assert.equal(matcher.onFailure, 'block');
    const decide = async (tool_name: string, tool_input: Record<string, unknown>) =>
      (
        (await matcher.hooks[0]!({ hook_event_name: 'PreToolUse', tool_name, tool_input } as never, 't', {
          signal: new AbortController().signal,
        })) as { hookSpecificOutput?: { permissionDecision?: string } }
      ).hookSpecificOutput?.permissionDecision;
    assert.equal(await decide('Read', { file_path: '/tmp/wt/src/a.ts' }), 'allow');
    assert.equal(await decide('Read', { file_path: '/home/owner/.npmrc' }), 'deny');
    assert.equal(await decide('Glob', { pattern: 'src/**/*.ts' }), 'allow');
    assert.equal(await decide('Glob', { pattern: '~/**/.env' }), 'deny');
    assert.equal(await decide('Glob', { pattern: '*.ts', path: '/home/owner' }), 'deny');
    assert.equal(await decide('Grep', { pattern: 'key', path: '/tmp/wt/src' }), 'allow');
    assert.equal(await decide('Grep', { pattern: 'key', glob: '../**' }), 'deny');
  });

  it('denies an edit through a symbolic link that leaves the worktree', async () => {
    const { mkdtempSync, mkdirSync, symlinkSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-link-'));
    try {
      const wt = join(root, 'wt');
      mkdirSync(join(wt, 'src'), { recursive: true });
      symlinkSync(root, join(wt, 'up'));
      const sdk = fakeSdk(() => success());
      const { deps } = setup();
      await createClaudeSdkRunner({ ...deps, query: sdk.query })(wt, 'p', new AbortController().signal);
      const ask = (input: Record<string, unknown>) =>
        sdk.calls[0]!.options.canUseTool!('Write', input, {
          signal: new AbortController().signal,
          toolUseID: 't',
          requestId: 'r',
        } as never);
      assert.equal((await ask({ file_path: join(wt, 'src', 'new.ts') }))?.behavior, 'allow');
      assert.equal((await ask({ file_path: join(wt, 'up', 'pwned.txt') }))?.behavior, 'deny');
      assert.equal((await ask({ file_path: 'up/deeper/pwned.txt' }))?.behavior, 'deny');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('gives the reservation back when the proxy cannot grant a token', async () => {
    const { deps, spend } = setup({ spent: 1 });
    const credit = { ...deps.credit, grant: async () => Promise.reject(new Error('port in use')) };
    await assert.rejects(
      createClaudeSdkRunner({ ...deps, credit, query: fakeSdk(() => success()).query })(
        '/tmp/wt',
        'p',
        new AbortController().signal,
      ),
      /port in use/,
    );
    assert.equal(spend.spentOn('2026-12-13'), 1);
  });

  it('reserves the job budget for the day while it runs, then settles it to the cost', async () => {
    const { deps, spend } = setup({ spent: 1, cost: 0.4 });
    let during = -1;
    const query: SdkQuery = () =>
      (async function* () {
        during = spend.spentOn('2026-12-13');
        yield { type: 'result', ...success(0.4) } as never;
      })();
    await createClaudeSdkRunner({ ...deps, query })('/tmp/wt', 'p', new AbortController().signal);
    assert.equal(during, 2);
    assert.equal(spend.spentOn('2026-12-13'), 1.4);
  });

  it('B-387: a job that ends without a result settles its reservation to what the proxy counted', async () => {
    // Requirement changed (B-387): the reservation used to stay at the job budget; it now settles to real usage.
    const { deps, spend } = setup({ cost: 0.3 });
    const query: SdkQuery = () =>
      (async function* () {
        yield* [] as never[];
        throw new Error('network down');
      })();
    await assert.rejects(createClaudeSdkRunner({ ...deps, query })('/tmp/wt', 'p', new AbortController().signal));
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 0.3, held: 0 });
  });

  it('B-383, B-387: requests still in flight after the 15 s wait leave the reservation unsettled', async () => {
    const { deps, spend, credit } = setup({ cost: 0.3 });
    const grant = credit.grant;
    // A request that never ends: the proxy never goes idle.
    credit.grant = async (budgetUsd: number) => ({
      ...(await grant(budgetUsd)),
      idle: () => new Promise<void>(() => {}),
    });
    const query: SdkQuery = () =>
      (async function* () {
        yield* [] as never[];
        throw new Error('network down');
      })();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const run = createClaudeSdkRunner({ ...deps, query })('/tmp/wt', 'p', new AbortController().signal);
      const failed = assert.rejects(run, (e: Error & { spend?: unknown }) => {
        assert.deepEqual(e.spend, { tokens: 1160, costUsd: 0.3, unsettledUsd: 1 });
        return true;
      });
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setImmediate(r));
        mock.timers.tick(15_000);
      }
      await failed;
    } finally {
      mock.timers.reset();
    }
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 1, held: 0 });
  });

  it('B-408: a job that ends with a result after a reply was cut keeps the reservation, the short count beside it', async () => {
    const { deps, spend } = setup({ cost: 0.3 });
    const credit = deps.credit;
    const grant = credit.grant;
    // The proxy marked a reply cut mid-stream (a dropped connection the SDK retried): its count holds the input only.
    credit.grant = async (budgetUsd: number) => ({
      ...(await grant(budgetUsd)),
      usage: () => ({ tokens: 1160, costUsd: 0.3, cut: true }),
    });
    const db = (spend as unknown as { db: DatabaseSync }).db;
    const out = await createClaudeSdkRunner({ ...deps, query: fakeSdk(() => success(0.3)).query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
    assert.equal(out.testPassed, true);
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 1, held: 0 });
    assert.deepEqual(
      { ...db.prepare('SELECT usd, counted_usd, settled FROM api_credit_spend').get() },
      {
        usd: 1,
        counted_usd: 0.3,
        settled: 0,
      },
    );
  });

  it('B-387: a timed-out job settles its reservation to its real usage, zero when none is known', async () => {
    const { deps, spend } = setup({ cost: 0 });
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        await new Promise((r) => options.abortController!.signal.addEventListener('abort', r));
        yield* [] as never[];
      })();
    await assert.rejects(
      createClaudeSdkRunner({ ...deps, timeoutMs: 20, query })('/tmp/wt', 'p', new AbortController().signal),
      /timed out/,
    );
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 0, held: 0 });
  });

  it('B-387: the cap counts settled spend, live reservations and in full those of a process that is gone', () => {
    const db = new DatabaseSync(':memory:');
    const spend = new ApiCreditSpend(db, (pid) => pid === process.pid);
    spend.settle(spend.reserve('2026-12-13', 1.25), 1.25);
    spend.reserve('2026-12-13', 2);
    db.prepare('INSERT INTO api_credit_spend(day, usd, holder) VALUES(?, ?, ?)').run('2026-12-13', 20, 999_999_999);
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 21.25, held: 2 });
    assert.equal(spend.spentOn('2026-12-13'), 23.25);
  });

  it('B-387: a spend table from before keeps its rows as settled spend', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL)');
    db.prepare('INSERT INTO api_credit_spend(day, usd) VALUES(?, ?)').run('2026-12-13', 1);
    assert.deepEqual(new ApiCreditSpend(db).usedOn('2026-12-13'), { settled: 1, held: 0 });
  });

  it('B-383: adds the counted cost and the settled mark to a spend table from before them', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      "CREATE TABLE api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL); INSERT INTO api_credit_spend VALUES('2026-12-13', 1)",
    );
    const spend = new ApiCreditSpend(db);
    new ApiCreditSpend(db); // a second open changes nothing
    spend.settle(spend.reserve('2026-12-13', 1), 0.25);
    spend.leaveUnsettled(spend.reserve('2026-12-13', 1), 0.4);
    assert.deepEqual(
      db
        .prepare('SELECT usd, counted_usd, settled FROM api_credit_spend ORDER BY rowid')
        .all()
        .map((r) => ({ ...r })),
      [
        { usd: 1, counted_usd: null, settled: null },
        { usd: 0.25, counted_usd: 0.25, settled: 1 },
        { usd: 1, counted_usd: 0.4, settled: 0 },
      ],
    );
    assert.equal(spend.spentOn('2026-12-13'), 2.25);
  });

  it('B-387, F-223-T03: adds the holder and the lane to a spend table from B-383, its rows spent and in no lane', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL, counted_usd REAL, settled INTEGER);' +
        "INSERT INTO api_credit_spend VALUES('2026-12-13', 1, 0.4, 0), ('2026-12-13', 0.25, 0.25, 1)",
    );
    const spend = new ApiCreditSpend(db, () => true);
    new ApiCreditSpend(db); // a second open changes nothing
    const held = spend.reserve('2026-12-13', 2, 'L-1');
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 1.25, held: 2 });
    assert.equal(spend.laneUsed('L-1'), 2);
    spend.settle(held, 0.5);
    assert.deepEqual(spend.usedOn('2026-12-13'), { settled: 1.75, held: 0 });
    assert.equal(spend.laneUsed('L-1'), 0.5);
    assert.deepEqual(
      db
        .prepare('SELECT usd, counted_usd, settled, holder, lane_id FROM api_credit_spend ORDER BY rowid')
        .all()
        .map((r) => ({ ...r })),
      [
        { usd: 1, counted_usd: 0.4, settled: 0, holder: null, lane_id: null },
        { usd: 0.25, counted_usd: 0.25, settled: 1, holder: null, lane_id: null },
        { usd: 0.5, counted_usd: 0.5, settled: 1, holder: null, lane_id: 'L-1' },
      ],
    );
  });

  it('B-426: each spend row records when it was written, and a job once the day reaches the cap is refused', async () => {
    const { deps, spend } = setup({ caps: { jobUsd: 2, dayUsd: 5 }, cost: 2 });
    const db = (spend as unknown as { db: DatabaseSync }).db;
    const sdk = fakeSdk(() => success(2));
    const run = createClaudeSdkRunner({ ...deps, query: sdk.query });
    const before = new Date().toISOString();
    for (let i = 0; i < 3; i++) await run('/tmp/wt', 'p', new AbortController().signal);
    // $2 + $2 + the $1 left of the day, settled at the $2 the proxy counted: the day is past its cap.
    assert.equal(sdk.calls.length, 3);
    const out = await run('/tmp/wt', 'p', new AbortController().signal);
    assert.equal(sdk.calls.length, 3, 'the fourth job never starts');
    assert.equal(out.testPassed, false);
    assert.match(
      out.testSummary,
      /daily API-credit cap of \$5\.00 is reached \(\$6\.00 spent today, \$0\.00 held by running jobs\)/,
    );
    const rows = db.prepare('SELECT at FROM api_credit_spend ORDER BY rowid').all() as { at: string | null }[];
    assert.equal(rows.length, 3);
    for (const { at } of rows) {
      assert.match(String(at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.ok(at! >= before && at! <= new Date().toISOString());
    }
  });

  it('B-426: spend rows from before the timestamp still load and count, without a time', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      "CREATE TABLE api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL, counted_usd REAL, settled INTEGER); INSERT INTO api_credit_spend VALUES('2026-12-13', 1, 1, 1)",
    );
    const spend = new ApiCreditSpend(db);
    new ApiCreditSpend(db); // a second open changes nothing
    spend.reserve('2026-12-13', 0.5);
    const rows = db.prepare('SELECT usd, at FROM api_credit_spend ORDER BY rowid').all() as {
      usd: number;
      at: string | null;
    }[];
    assert.equal(rows[0]!.at, null);
    assert.match(String(rows[1]!.at), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(spend.spentOn('2026-12-13'), 1.5);
  });

  it('two jobs started together share what is left of the day, never both the same', async () => {
    const { deps } = setup({ spent: 4.5 });
    const budgets: number[] = [];
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        budgets.push(options.maxBudgetUsd!);
        await new Promise((r) => setTimeout(r, 20));
        yield { type: 'result', ...success(0.1) } as never;
      })();
    const run = createClaudeSdkRunner({ ...deps, query });
    const [a, b] = await Promise.all([
      run('/tmp/wt1', 'p', new AbortController().signal),
      run('/tmp/wt2', 'p', new AbortController().signal),
    ]);
    assert.deepEqual(budgets, [0.5]);
    assert.equal(a.testPassed, true);
    assert.match(b.testSummary, /daily API-credit cap of \$5\.00 is reached/);
  });

  it('records each job cost for the day', async () => {
    const sdk = fakeSdk(() => success(0.4));
    const { deps, spend } = setup({ spent: 1, cost: 0.4 });
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    assert.equal(spend.spentOn('2026-12-13'), 1.4);
  });

  it('gives the job only what is left of the day cap', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup({ spent: 4.7, caps: { jobUsd: 1, dayUsd: 5 } });
    await createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal);
    assert.ok(Math.abs(sdk.calls[0]!.options.maxBudgetUsd! - 0.3) < 1e-9);
  });

  it('stops before starting when the day cap is reached, with the reason in words', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup({ spent: 5 });
    const out = await createClaudeSdkRunner({ ...deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
    assert.equal(sdk.calls.length, 0);
    assert.equal(out.testPassed, false);
    assert.equal(out.notStarted, true);
    assert.equal(out.cut, 'day');
    // Requirement changed (B-387): the refusal names settled spend and held reservations separately.
    assert.match(
      out.testSummary,
      /daily API-credit cap of \$5\.00 is reached \(\$5\.00 spent today, \$0\.00 held by running jobs\)/,
    );
  });

  it('a job stopped at its cap says so in words and keeps its cost', async () => {
    const sdk = fakeSdk(() => ({
      subtype: 'error_max_budget_usd',
      is_error: true,
      errors: [],
      total_cost_usd: 1.02,
      session_id: 's1',
      modelUsage: {},
    }));
    const { deps, spend } = setup({ cost: 1.02 });
    const out = await createClaudeSdkRunner({ ...deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
    assert.equal(out.testPassed, false);
    assert.match(out.testSummary, /Stopped: the job reached its API-credit cap of \$1\.00 \(spent \$1\.02\)/);
    assert.equal(out.costUsd, 1.02);
    // B-582: the queue reads the limit from this, never from the words.
    assert.equal(out.reachedLimit, true);
    assert.equal(spend.spentOn('2026-12-13'), 1.02);
  });

  // Review of #2511: the rest of the day's credit says nothing about the job, so its step is not left out for it.
  it('a job stopped by what was left of the day did not reach its own limit', async () => {
    const sdk = fakeSdk(() => ({
      subtype: 'error_max_budget_usd',
      is_error: true,
      errors: [],
      total_cost_usd: 0.05,
      session_id: 's1',
      modelUsage: {},
    }));
    const { deps } = setup({ spent: 4.95, cost: 0.05 });
    const out = await createClaudeSdkRunner({ ...deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
    assert.match(out.testSummary, /Stopped: the job reached its API-credit cap of \$0\.05/);
    assert.equal(out.reachedLimit, undefined);
    assert.equal(out.cut, 'day', 'F-268-T05: its step waits for the credit');
  });

  it('F-268-T05: a full job’s credit is back tomorrow, or as soon as the day has room for one', () => {
    const { spend } = setup({ spent: 4.5 });
    const now = new Date('2026-12-13T12:00:00.000Z');
    const back = (dayUsd: number) => creditBackAt(spend, { jobUsd: 1, dayUsd }, now, 'Europe/Rome');
    assert.equal(back(5), '2026-12-13T23:00:00.000Z', 'the next local midnight');
    assert.equal(back(5.5), null, 'room for a whole job');
  });

  it('with no key set it starts nothing and names the command that sets it', async () => {
    const sdk = fakeSdk(() => success());
    const { deps } = setup({ key: undefined });
    await assert.rejects(
      createClaudeSdkRunner({ ...deps, query: sdk.query })('/tmp/wt', 'p', new AbortController().signal),
      /setup: no API-credit key: run nerv job key/,
    );
    assert.equal(sdk.calls.length, 0);
  });

  it('F-216-T07: a token split over two messages shows in neither half', async () => {
    const sdk = fakeSdk(() => success(), 'Found ghp_inve12', 'nted0123456789ABCDEF is it');
    let output = '';
    await createClaudeSdkRunner({ ...setup().deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
      (chunk) => (output += chunk),
    );
    assert.equal(output, 'Found [redacted]\n[redacted] is it\n');
  });

  it('F-216-T22: the end result, which repeats the last message, hides the half of a split token too', async () => {
    const sdk = fakeSdk(
      () => ({ ...success(), result: 'nted0123456789ABCDEF is it' }),
      'Found ghp_inve12',
      'nted0123456789ABCDEF is it',
    );
    const out = await createClaudeSdkRunner({ ...setup().deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
    assert.equal(out.testSummary, '[redacted] is it');
    assert.equal(out.report, '[redacted] is it', 'B-467-T06: the report goes in a PR');
  });

  it('the key never reaches the live output or the summary, even when the agent prints it', async () => {
    const sdk = fakeSdk(
      () => ({ ...success(), result: `done; key was ${FAKE_KEY}, token ${JOB_TOKEN}` }),
      `echo ${FAKE_KEY} and ANTHROPIC_API_KEY=${JOB_TOKEN}`,
    );
    const { deps } = setup();
    const chunks: string[] = [];
    const out = await createClaudeSdkRunner({ ...deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
      (c) => chunks.push(c),
    );
    assert.ok(chunks.join('').length > 0);
    assert.ok(!chunks.join('').includes(FAKE_KEY));
    assert.ok(!out.testSummary.includes(FAKE_KEY));
    assert.ok(!chunks.join('').includes(JOB_TOKEN) && !out.testSummary.includes(JOB_TOKEN));
  });

  it('hides any slice of the key of 12 characters or more, whatever its prefix', async () => {
    const slice = FAKE_KEY.slice(14, 30);
    const sdk = fakeSdk(() => ({ ...success(), result: `tail ${FAKE_KEY.slice(-12)}` }), `part ${slice} end`);
    const { deps } = setup();
    const chunks: string[] = [];
    const out = await createClaudeSdkRunner({ ...deps, query: sdk.query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
      (c) => chunks.push(c),
    );
    assert.equal(chunks.join(''), 'part [redacted] end\n');
    assert.equal(out.testSummary, 'tail [redacted]');
  });

  it('cancel aborts the SDK run', async () => {
    let seen: AbortController | undefined;
    const query: SdkQuery = ({ options }) => {
      seen = options.abortController;
      return (async function* () {
        await new Promise((r) => setTimeout(r, 20));
        yield* [] as never[];
        throw new Error('aborted');
      })();
    };
    const { deps, spend, credit } = setup();
    const ac = new AbortController();
    const run = createClaudeSdkRunner({ ...deps, query })('/tmp/wt', 'p', ac.signal);
    ac.abort();
    await assert.rejects(run, /claude-sdk cancelled/);
    assert.equal(seen?.signal.aborted, true);
    // Requirement changed (B-387): a cancelled job settles to the proxy's count (0.12 here), not its whole budget.
    assert.equal(spend.spentOn('2026-12-13'), 0.12, 'a cancelled job settles to its real usage');
    assert.equal(credit.grants[0]?.revoked, true, 'a cancelled job loses its token');
  });
});

describe('F-213-T02: apiCredit caps in config.json', () => {
  it('reads small positive caps', () => {
    assert.deepEqual(validateApiCredit({ jobUsd: 2, dayUsd: 10 }), { jobUsd: 2, dayUsd: 10 });
  });
  for (const bad of [
    null,
    [],
    { jobUsd: 0, dayUsd: 5 },
    { jobUsd: 1 },
    { jobUsd: 6, dayUsd: 5 },
    { jobUsd: 1, dayUsd: 5, x: 1 },
    { jobUsd: '1', dayUsd: 5 },
    { jobUsd: 1, dayUsd: 1000 },
  ])
    it(`refuses ${JSON.stringify(bad)}`, () => assert.throws(() => validateApiCredit(bad), /Invalid apiCredit/));
});

describe('F-213-T02: the API-credit key and the agent name', () => {
  it("is kept in NERV's private key store and its status says only whether it is set", async () => {
    const { mkdtempSync, statSync, readdirSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { apiCreditKeyStatus, readApiCreditKey, writeApiCreditKey } = await import('../src/claude-sdk-runner.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-api-credit-'));
    try {
      assert.equal(apiCreditKeyStatus(home), 'API-credit key: not set');
      writeApiCreditKey(home, FAKE_KEY);
      assert.equal(readApiCreditKey(home), FAKE_KEY);
      assert.equal(apiCreditKeyStatus(home), 'API-credit key: set');
      assert.ok(!apiCreditKeyStatus(home).includes(FAKE_KEY.slice(0, 12)));
      const file = join(home, 'seat-keys', readdirSync(join(home, 'seat-keys'))[0]!);
      assert.throws(() => writeApiCreditKey(home, 'short'), /does not look like an API key/);
      // POSIX modes only: Windows has no owner, group and other bits (as test/seat-pool.test.ts).
      if (process.platform !== 'win32') {
        assert.equal(statSync(file).mode & 0o077, 0, 'readable only by the owner');
        // A folder or file left readable by others is made private again before the key is written.
        const { chmodSync } = await import('node:fs');
        chmodSync(join(home, 'seat-keys'), 0o755);
        chmodSync(file, 0o644);
        writeApiCreditKey(home, FAKE_KEY);
        assert.equal(statSync(join(home, 'seat-keys')).mode & 0o777, 0o700);
        assert.equal(statSync(file).mode & 0o777, 0o600);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('nerv job key reads the key at a hidden prompt and never prints it; job key status says only set or not', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { tryRunCliCommand } = await import('../src/cli-commands.ts');
    const { readApiCreditKey } = await import('../src/claude-sdk-runner.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-api-credit-cli-'));
    const printed: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void printed.push(a.join(' '));
    const prompts: string[] = [];
    const ctx = {
      readSecret: async (prompt: string) => (prompts.push(prompt), FAKE_KEY),
      openPage: () => Promise.reject(new Error('not used')),
      reloadIfRunning: () => Promise.reject(new Error('not used')),
      flag: () => undefined,
    };
    try {
      assert.equal(await tryRunCliCommand('job', ['key', 'status'], home, ctx), true);
      assert.equal(await tryRunCliCommand('job', ['key'], home, ctx), true);
      assert.equal(await tryRunCliCommand('job', ['key', 'status'], home, ctx), true);
    } finally {
      console.log = log;
    }
    try {
      assert.equal(prompts.length, 1);
      assert.match(prompts[0]!, /not shown/);
      assert.equal(readApiCreditKey(home), FAKE_KEY);
      assert.equal(printed[0], 'API-credit key: not set');
      assert.equal(printed.at(-1), 'API-credit key: set');
      assert.ok(!printed.join('\n').includes(FAKE_KEY.slice(0, 12)));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a chat request "with claude-sdk" names the SDK agent, not the Claude CLI', async () => {
    const { parseCodingJobRequest } = await import('../src/coding-job-start.ts');
    const r = parseCodingJobRequest('start F-213-T02 in nerv with claude-sdk model claude-haiku-5-5', ['nerv']);
    assert.equal(r?.kind, 'start');
    assert.equal(r?.kind === 'start' && r.args.agent, 'claude-sdk');
    assert.equal(r?.kind === 'start' && r.args.model, 'claude-haiku-5-5');
  });
});

describe('F-213-T02: a coding job on claude-sdk, end to end with a fake SDK', () => {
  it('B-387: a job the day cap refuses is stored as not started, never as completed', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { CodingJobs } = await import('../src/coding-job-runner.ts');
    const { EvaJobs } = await import('../src/eva-jobs.ts');
    const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-refused-'));
    const db = new DatabaseSync(':memory:');
    try {
      const repo = join(root, 'sample');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), '1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      const sdk = fakeSdk(() => success());
      const { deps } = setup({ spent: 5 });
      const inbox: string[] = [];
      const jobs = new CodingJobs({
        db,
        allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        runnerFor: () => createClaudeSdkRunner({ ...deps, query: sdk.query }),
        notify: (m) => inbox.push(m),
      });
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude-sdk', prompt: 'Work on F-001-T01' }, 's1');
      const res = await jobs.settled(jobId);
      assert.equal(sdk.calls.length, 0);
      assert.equal(res?.status, 'not_started');
      assert.equal(jobs.list()[0]!.state, 'not_started');
      assert.equal(new EvaJobs(db).receipt(`coding-${jobId}`)?.state, 'not_started');
      assert.match(inbox[0]!, /did not start\. Not started: the daily API-credit cap/);
      assert.doesNotMatch(inbox[0]!, /completed/);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B-387-T02: a job the day cap refuses leaves no worktree and no branch behind', async () => {
    const { execFileSync } = await import('node:child_process');
    const { existsSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { CodingJobs } = await import('../src/coding-job-runner.ts');
    const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-refused-wt-'));
    const db = new DatabaseSync(':memory:');
    try {
      const repo = join(root, 'sample');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), '1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      const sdk = fakeSdk(() => success());
      const { deps } = setup({ spent: 5 });
      const jobs = new CodingJobs({
        db,
        allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        runnerFor: () => createClaudeSdkRunner({ ...deps, query: sdk.query }),
        notify: () => {},
      });
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude-sdk', prompt: 'Work on F-001-T01' }, 's1');
      assert.equal((await jobs.settled(jobId))?.status, 'not_started');
      assert.equal(existsSync(join(root, 'sample.worktrees', `job-${jobId}`)), false, 'no worktree');
      assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', 'coding/*'], { encoding: 'utf8' }).trim(), '');
      assert.equal(
        execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).match(/^worktree /gm)
          ?.length,
        1,
      );
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('names its model and the API-credit billing, runs in its worktree and keeps the key out of its output', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { CodingJobs } = await import('../src/coding-job-runner.ts');
    const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-job-'));
    const db = new DatabaseSync(':memory:');
    try {
      const repo = join(root, 'sample');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), '1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      const sdk = fakeSdk(() => success(0.2), `key ${FAKE_KEY}`);
      const { deps } = setup({ cost: 0.2 });
      const inbox: string[] = [];
      const jobs = new CodingJobs({
        db,
        allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        runnerFor: (agent, model) => {
          assert.equal(agent, 'claude-sdk');
          return createClaudeSdkRunner({ ...deps, ...(model ? { model } : {}), query: sdk.query });
        },
        notify: (m) => inbox.push(m),
      });
      assert.throws(
        () => jobs.start({ repoId: 'sample', agent: 'claude-sdk', prompt: 'p', model: 'claude-opus-5-5' }, 's1'),
        /Sonnet or Haiku/,
      );
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude-sdk', prompt: 'Work on F-001-T01' }, 's1');
      await jobs.settled(jobId);
      const [summary] = jobs.list();
      assert.equal(summary!.model, 'claude-sonnet-5-5');
      assert.equal(summary!.billing, 'api-credit');
      assert.equal(summary!.state, 'completed');
      assert.match(sdk.calls[0]!.options.cwd!, /sample\.worktrees/);
      assert.match(inbox[0]!, /claude-sdk claude-sonnet-5-5, API credit\) completed/);
      assert.match(inbox[0]!, /\$0\.20/);
      const out = jobs.output(jobId, 0)!;
      assert.ok(!JSON.stringify(out).includes(FAKE_KEY));
      assert.ok(!inbox.join('').includes(FAKE_KEY));
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('F-213-T06: a total dollar cap per queue', () => {
  it("refuses a new step once the queue's runs together reach its cap, naming the cap and the spend", async () => {
    const sdk = fakeSdk(() => success(0.6));
    const { deps, spend } = setup({ caps: { jobUsd: 1, dayUsd: 50 }, cost: 0.6 });
    const run = createClaudeSdkRunner({ ...deps, queue: { id: 1, capUsd: 1.2 }, query: sdk.query });
    const first = await run('/tmp/wt', 'one', new AbortController().signal);
    assert.equal(first.costUsd, 0.6);
    assert.equal(spend.queueUsed(1), 0.6);
    // Another queue's spend does not count against this one.
    spend.settle(spend.reserve('2026-12-13', 5, undefined, 2), 5);
    assert.equal(spend.queueUsed(1), 0.6);
    // The second step starts with only what is left of the cap, not the whole job cap.
    await run('/tmp/wt', 'two', new AbortController().signal);
    assert.equal(sdk.calls[1]!.options.maxBudgetUsd, 0.6);
    assert.equal(spend.queueUsed(1), 1.2);
    const third = await run('/tmp/wt', 'three', new AbortController().signal);
    assert.equal(third.notStarted, true);
    assert.match(third.testSummary, /Q-01 reached its cap of \$1\.20 \(\$1\.20 used\)/);
    assert.equal(sdk.calls.length, 2, 'no third SDK call');
  });
});

describe('F-213-T06 review: the cap counts only the current run of a queue', () => {
  it('a second run on the same queue number starts at $0, not at the earlier run’s spend', async () => {
    const sdk = fakeSdk(() => success(0.6));
    const { deps, spend } = setup({ caps: { jobUsd: 1, dayUsd: 50 }, cost: 0.6 });
    // The earlier Q-01 run spent its whole cap.
    spend.settle(spend.reserve('2026-12-13', 1.2, undefined, 1), 1.2);
    await new Promise((done) => setTimeout(done, 5));
    const since = new Date().toISOString();
    assert.equal(spend.queueUsed(1, since), 0);
    const run = createClaudeSdkRunner({ ...deps, queue: { id: 1, capUsd: 1.2, since }, query: sdk.query });
    const first = await run('/tmp/wt', 'one', new AbortController().signal);
    assert.equal(first.notStarted, undefined, first.testSummary);
    assert.equal(sdk.calls[0]!.options.maxBudgetUsd, 1, 'the whole job cap: the new run has spent nothing');
    assert.equal(spend.queueUsed(1, since), 0.6);
  });
});
