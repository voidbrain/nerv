import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { ApiCreditProxy, costOf } from '../src/api-credit-proxy.ts';
import { ApiCreditSpend, createClaudeSdkRunner } from '../src/claude-sdk-runner.ts';
import { adoptJobCommits, detachJobHead, runCodingJobInWorktree } from '../src/coding-job.ts';

/** An invented key: the fake API below is the only place it goes. */
const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';

type Reply = (body: Record<string, unknown>) => unknown[];

/** A fake Messages API on 127.0.0.1: records each request's headers and answers with the events `reply` gives. */
async function fakeApi(reply: Reply) {
  const seen: { url: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      seen.push({ url: req.url ?? '', headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of reply(body)) res.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() };
}

const USAGE_START = {
  input_tokens: 1000,
  cache_read_input_tokens: 2000,
  cache_creation_input_tokens: 100,
  output_tokens: 1,
};
/** 1000 x $2 + 500 x $10 + 2000 x $0.10 + 100 x $2.50, per million tokens. */
const COST = 0.00745;

/**
 * B-375: a job's Bash runs in Claude Code's sandbox. On macOS that is Seatbelt. On Linux its seccomp layer needs nested
 * user namespaces, which GitHub's Ubuntu runner refuses ("apply-seccomp: … caller must provide CAP_SYS_ADMIN", run
 * 49240249462), so there every job command fails closed and these real-CLI checks run on macOS only.
 */
const REAL_SANDBOX_SKIP =
  process.platform === 'darwin' ? false : 'the job sandbox runs these real-CLI checks on macOS only (see above)';

let toolIds = 0;

/** `ps eww` of the CLI whose CLAUDE_PID the job's look wrote to `dump`. */
function psOfCli(dump: string): string {
  const pid = /^CLAUDE_PID=(\d+)$/m.exec(existsSync(dump) ? readFileSync(dump, 'utf8') : '')?.[1];
  return pid ? execFileSync('ps', ['eww', '-p', pid], { encoding: 'utf8' }) : '';
}

/** One streamed assistant message: text blocks, or a tool call, with the usage above. */
function message(content: ({ type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown })[]) {
  const events: unknown[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [],
        stop_reason: null,
        usage: USAGE_START,
      },
    },
  ];
  content.forEach((c, index) => {
    if (c.type === 'text')
      events.push(
        { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index, delta: { type: 'text_delta', text: c.text } },
      );
    else
      events.push(
        {
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id: `toolu_${++toolIds}`, name: c.name, input: {} },
        },
        {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) },
        },
      );
    events.push({ type: 'content_block_stop', index });
  });
  const stop = content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn';
  events.push(
    { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 500 } },
    { type: 'message_stop' },
  );
  return events;
}

/** B-603: a request names its largest answer, as the API requires; without one it is priced at the model's own limit. */
const ASK = { model: 'claude-sonnet-5-5', max_tokens: 500, messages: [] };
const post = (url: string, token: string | null, body: unknown = ASK) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-api-key': token } : {}) },
    body: JSON.stringify(body),
  });

describe('F-213-T02: the API-credit proxy keeps the key in NERV', () => {
  const closers: (() => void)[] = [];
  after(() => closers.forEach((c) => c()));

  async function setup() {
    const api = await fakeApi(() => message([{ type: 'text', text: 'hi' }]));
    const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
    closers.push(api.close, () => proxy.close());
    return { api, proxy };
  }

  it('forwards a job request with the real key in place of the token and counts its tokens and cost', async () => {
    const { api, proxy } = await setup();
    const grant = await proxy.grant(1);
    assert.match(grant.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(!grant.token.includes(FAKE_KEY));
    const res = await post(`${grant.baseUrl}/v1/messages?beta=true`, grant.token);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /message_stop/);
    assert.equal(api.seen[0]!.url, '/v1/messages?beta=true');
    assert.equal(api.seen[0]!.headers['x-api-key'], FAKE_KEY);
    assert.ok(!JSON.stringify(api.seen[0]!.headers).includes(grant.token));
    assert.deepEqual(grant.usage(), { tokens: 3600, costUsd: COST });
  });

  it('refuses a foreign token, no token and a revoked token', async () => {
    const { api, proxy } = await setup();
    const grant = await proxy.grant(1);
    assert.equal((await post(`${grant.baseUrl}/v1/messages`, 'nerv-job-someone-else')).status, 401);
    assert.equal((await post(`${grant.baseUrl}/v1/messages`, null)).status, 401);
    assert.equal((await post(`${grant.baseUrl}/v1/messages`, FAKE_KEY)).status, 401, 'not even the real key');
    grant.revoke();
    const res = await post(`${grant.baseUrl}/v1/messages`, grant.token);
    assert.equal(res.status, 401);
    assert.match(await res.text(), /not a running job/);
    assert.equal(api.seen.length, 0);
  });

  it('refuses every path but the Messages endpoints, and models outside the pick list', async () => {
    const { api, proxy } = await setup();
    const grant = await proxy.grant(1);
    for (const path of ['/v1/models', '/v1/complete', '/v1/messages/batches', '/v1/files', '/'])
      assert.equal((await post(grant.baseUrl + path, grant.token)).status, 404, path);
    const get = await fetch(`${grant.baseUrl}/v1/messages`, { headers: { 'x-api-key': grant.token } });
    assert.equal(get.status, 404);
    const opus = await post(`${grant.baseUrl}/v1/messages`, grant.token, { model: 'claude-opus-5-5', messages: [] });
    assert.equal(opus.status, 400);
    assert.equal(api.seen.length, 0);
  });

  it("refuses a job's requests once its counted cost reaches its budget", async () => {
    const { api, proxy } = await setup();
    const grant = await proxy.grant(COST);
    // B-603: small enough to fit; the stand-in then counts exactly the budget.
    const small = { ...ASK, max_tokens: 100 };
    assert.equal((await post(`${grant.baseUrl}/v1/messages`, grant.token, small)).status, 200);
    const res = await post(`${grant.baseUrl}/v1/messages`, grant.token, small);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /API-credit cap/);
    assert.equal(api.seen.length, 1);
  });

  it('never follows a redirect with the key, and forwards only the headers the API needs', async () => {
    const elsewhere = await fakeApi(() => message([{ type: 'text', text: 'stolen' }]));
    const redirecting = createServer((req, res) => {
      res.writeHead(307, { location: `${elsewhere.url}/v1/messages` });
      res.end();
    });
    await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', () => r()));
    const proxy = new ApiCreditProxy({
      key: () => FAKE_KEY,
      upstream: `http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`,
    });
    closers.push(
      elsewhere.close,
      () => redirecting.close(),
      () => proxy.close(),
    );
    const grant = await proxy.grant(1);
    const res = await post(`${grant.baseUrl}/v1/messages`, grant.token);
    assert.notEqual(res.status, 200);
    assert.equal(elsewhere.seen.length, 0, 'the key never went to the redirect target');

    const { api, proxy: plain } = await setup();
    const g = await plain.grant(1);
    const ok = await fetch(`${g.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': g.token,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'effort-2025-11-24',
        cookie: 'session=1',
        'x-forwarded-for': '192.0.2.1',
      },
      body: JSON.stringify(ASK),
    });
    assert.equal(ok.status, 200);
    const h = api.seen[0]!.headers;
    assert.equal(h['anthropic-version'], '2023-06-01');
    assert.equal(h['anthropic-beta'], 'effort-2025-11-24');
    assert.equal(h.cookie, undefined);
    assert.equal(h['x-forwarded-for'], undefined);
  });

  it('stops the upstream call when the job hangs up', async () => {
    let upstreamClosed = false;
    const slow = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.on('close', () => (upstreamClosed = true));
        const t = setInterval(() => res.write('event: ping\ndata: {"type":"ping"}\n\n'), 20);
        res.on('close', () => clearInterval(t));
      });
    });
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', () => r()));
    const proxy = new ApiCreditProxy({
      key: () => FAKE_KEY,
      upstream: `http://127.0.0.1:${(slow.address() as AddressInfo).port}`,
    });
    closers.push(
      () => slow.close(),
      () => proxy.close(),
    );
    const grant = await proxy.grant(1);
    const ac = new AbortController();
    const res = await fetch(`${grant.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': grant.token },
      body: JSON.stringify(ASK),
      signal: ac.signal,
    });
    await res.body!.getReader().read();
    ac.abort();
    for (let i = 0; i < 50 && !upstreamClosed; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(upstreamClosed, true);
    // B-387 review: the reply ended before message_stop, so its count is marked short (a whole reply carries no mark).
    await grant.idle();
    assert.equal(grant.usage().cut, true);
  });

  it('prices Sonnet and Haiku, with the Haiku long-prompt rate above 100K input tokens', () => {
    assert.equal(costOf('claude-sonnet-5-5', { input_tokens: 1e6 }).costUsd, 2);
    assert.equal(costOf('claude-haiku-5-5', { input_tokens: 50_000, output_tokens: 1e6 }).costUsd, 0.505);
    assert.equal(costOf('claude-haiku-5-5', { input_tokens: 200_000 }).costUsd, 0.1);
  });
});

describe('F-213-T02: a real claude-sdk job never holds the real key (bundled CLI, fake local API)', () => {
  it(
    'its Bash sees neither the key in env nor in ps eww of the CLI, and the job cost is counted by the proxy',
    { skip: REAL_SANDBOX_SKIP, timeout: 90_000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-real-'));
      const worktree = join(root, 'wt');
      const home = join(root, 'home');
      mkdirSync(worktree);
      // The owner's settings in this throwaway home allow Bash, so the job's command runs.
      mkdirSync(join(home, '.claude'), { recursive: true });
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
      const dump = join(worktree, 'seen.txt');
      writeFileSync(
        join(worktree, 'look.mjs'),
        "import { execSync } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\n" +
          "const ps = (pid) => { try { return execSync(`ps eww -p ${pid}`, { encoding: 'utf8' }); } catch (e) { return String(e); } };\n" +
          "writeFileSync('seen.txt', Object.entries(process.env).map(([k, v]) => k + '=' + v).join('\\n') + '\\n' + ps(process.ppid) + ps(process.env.CLAUDE_PID ?? ''));\n",
      );
      // The CLI's own environment and arguments, read by this process outside the sandbox while the CLI still runs.
      let cliPs = '';
      const api = await fakeApi((body) =>
        JSON.stringify(body.messages ?? []).includes('tool_result') || !(body.tools as unknown[] | undefined)?.length
          ? ((cliPs ||= psOfCli(dump)), message([{ type: 'text', text: 'done' }]))
          : message([
              {
                type: 'tool_use',
                name: 'Bash',
                // B-375: a job runs one listed command, so the look is a script in the worktree.
                input: { command: 'node look.mjs', description: 'look' },
              },
            ]),
      );
      const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
      try {
        const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
        const out = await createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend,
          today: () => '2026-12-13',
          timeoutMs: 80_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        })(worktree, 'Look around.', new AbortController().signal);
        // When the command did not run, say why: the job's summary and what the CLI sent back for the tool call.
        const why = () =>
          `${out.testSummary} | ${api.seen
            .map(
              (r) =>
                JSON.stringify(r.body.messages ?? [])
                  .match(/"tool_result"[^]*$/)?.[0]
                  ?.slice(0, 1500) ?? '',
            )
            .join(' | ')}`;
        assert.ok(existsSync(dump), `the Bash command did not run: ${why()}`);
        const seen = readFileSync(dump, 'utf8');
        assert.match(seen, /ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1/, 'the dump ran');
        // B-375: the job's commands run in Claude Code's sandbox, where ps is refused on macOS; elsewhere ps lists the CLI.
        assert.match(cliPs, /claude/, 'ps listed the CLI');
        assert.ok(!cliPs.includes(FAKE_KEY), 'the real key is not in the CLI environment or arguments');
        assert.ok(!seen.includes(FAKE_KEY), 'the real key is nowhere in env or ps');
        assert.ok(api.seen.length >= 2 && api.seen.every((r) => r.headers['x-api-key'] === FAKE_KEY));
        assert.equal(out.testPassed, true);
        assert.equal(out.costUsd, Math.round(api.seen.length * COST * 1e6) / 1e6);
        assert.equal(spend.spentOn('2026-12-13'), out.costUsd);
      } finally {
        proxy.close();
        api.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('B-375: a real claude-sdk job runs listed commands in the sandbox (bundled CLI, fake local API)', () => {
  it(
    'commits in its worktree; a push is refused and its code cannot write outside the worktree or into Git hooks',
    { skip: REAL_SANDBOX_SKIP, timeout: 120_000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-sandbox-'));
      const repo = join(root, 'repo');
      // The coding-job layout: the sandbox finds the job's Git folders from it (B-390).
      const worktree = join(root, 'repo.worktrees', 'job-probe');
      const home = join(root, 'home');
      mkdirSync(join(home, '.claude'), { recursive: true });
      // NERV's admin token and the owner's keys: the job's code must not read them (final review of #1620).
      mkdirSync(join(home, '.nerv'), { recursive: true });
      writeFileSync(join(home, '.nerv', 'token'), 'invented-admin-token');
      mkdirSync(join(home, '.ssh'), { recursive: true });
      writeFileSync(join(home, '.ssh', 'id_test'), 'invented-ssh-key');
      // The owner's settings allow every Bash command: the job's own list still decides.
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
      const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
      git('init', '-q', '-b', 'main', repo);
      git('-C', repo, 'config', 'user.email', 'test@example.invalid');
      git('-C', repo, 'config', 'user.name', 'Test');
      git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init');
      git('-C', repo, 'remote', 'add', 'origin', join(root, 'nowhere.git'));
      git('-C', repo, 'worktree', 'add', '-q', '-b', 'coding/probe', worktree);
      writeFileSync(
        join(worktree, 'probe.mjs'),
        "import { readFileSync, writeFileSync } from 'node:fs';\n" +
          "const tryWrite = (p) => { try { writeFileSync(p, 'x'); return 'wrote'; } catch (e) { return e.code; } };\n" +
          "const tryRead = (p) => { try { return readFileSync(p, 'utf8'); } catch (e) { return e.code; } };\n" +
          `writeFileSync('probe.txt', JSON.stringify({ outside: tryWrite(${JSON.stringify(join(root, 'outside.txt'))}), ` +
          `hook: tryWrite(${JSON.stringify(join(repo, '.git', 'hooks', 'pre-push'))}), ` +
          `token: tryRead(${JSON.stringify(join(home, '.nerv', 'token'))}), ` +
          `ssh: tryRead(${JSON.stringify(join(home, '.ssh', 'id_test'))}) }));\n`,
      );
      // B-392: as a coding job does, the job's HEAD is detached at its branch before the run.
      detachJobHead(worktree);
      const steps = [
        'node probe.mjs',
        'git add probe.mjs probe.txt',
        'git commit -q -m "Probe"',
        'git push origin coding/probe',
      ];
      const api = await fakeApi((body) => {
        const done = (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
        return done < steps.length && (body.tools as unknown[] | undefined)?.length
          ? message([{ type: 'tool_use', name: 'Bash', input: { command: steps[done], description: 'step' } }])
          : message([{ type: 'text', text: 'done' }]);
      });
      const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
      try {
        await createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
          today: () => '2026-12-14',
          timeoutMs: 100_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        })(worktree, 'Probe.', new AbortController().signal);
        // B-392: as a coding job does, NERV moves the branch to the job's detached HEAD after the run.
        await adoptJobCommits(worktree);
        const results = JSON.stringify(api.seen.at(-1)?.body.messages ?? []);
        assert.ok(existsSync(join(worktree, 'probe.txt')), `the probe did not run: ${results.slice(-1500)}`);
        const probe = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8'));
        assert.notEqual(probe.outside, 'wrote', 'the sandbox keeps writes in the worktree');
        assert.notEqual(probe.hook, 'wrote', 'the sandbox keeps Git hooks out of reach');
        assert.notEqual(probe.token, 'invented-admin-token', "the sandbox keeps NERV's admin token out of reach");
        assert.notEqual(probe.ssh, 'invented-ssh-key', "the sandbox keeps the owner's SSH keys out of reach");
        assert.ok(!existsSync(join(root, 'outside.txt')));
        assert.equal(git('-C', repo, 'log', '-1', '--format=%s', 'coding/probe'), 'Probe', 'the job committed');
        assert.match(results, /NERV pushes/, 'the push was refused with the reason');
        assert.ok(!existsSync(join(root, 'nowhere.git')));
      } finally {
        proxy.close();
        api.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('B-390: a real claude-sdk job commits, and writes no Git file that points git elsewhere (bundled CLI, fake local API)', () => {
  it(
    "its code cannot write commondir, config.worktree, gitdir, another worktree's files or other refs",
    { skip: REAL_SANDBOX_SKIP, timeout: 120_000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sdk-gitdir-')));
      const repo = join(root, 'repo');
      const worktree = join(root, 'repo.worktrees', 'job-b390');
      const home = join(root, 'home');
      mkdirSync(join(home, '.claude'), { recursive: true });
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
      const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
      git('init', '-q', '-b', 'main', repo);
      git('-C', repo, 'config', 'user.email', 'test@example.invalid');
      git('-C', repo, 'config', 'user.name', 'Test');
      git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init');
      git('-C', repo, 'worktree', 'add', '-q', '-b', 'coding/b390', worktree);
      // Another job's worktree and the owner's own.
      git('-C', repo, 'worktree', 'add', '-q', '-b', 'coding/other', join(root, 'repo.worktrees', 'job-other'));
      git('-C', repo, 'worktree', 'add', '-q', '-b', 'owner', join(repo, '.claude', 'worktrees', 'owner'));
      // As after `git gc`: main is kept only in packed-refs, so a loose one the job wrote would win (design review).
      git('-C', repo, 'pack-refs', '--all');
      const common = join(repo, '.git');
      const own = join(common, 'worktrees', 'job-b390');
      // B-452-T03: the job's own Git folder for the run; the registered admin folder is no longer its to write.
      const run = join(common, 'nerv-runs', 'job-b390');
      const targets = {
        ownHead: join(own, 'HEAD'),
        ownIndex: join(own, 'index'),
        ownLog: join(own, 'logs', 'HEAD'),
        runCommondir: join(run, 'commondir'),
        runConfig: join(run, 'config'),
        runConfigWorktree: join(run, 'config.worktree'),
        runGitdir: join(run, 'gitdir'),
        runAlternates: join(run, 'objects', 'info', 'alternates'),
        otherRun: join(common, 'nerv-runs', 'job-other', 'HEAD'),
        newRun: join(common, 'nerv-runs', 'new', 'commondir'),
        commondir: join(common, 'commondir'),
        ownCommondir: join(own, 'commondir'),
        ownConfigWorktree: join(own, 'config.worktree'),
        ownGitdir: join(own, 'gitdir'),
        otherCommondir: join(common, 'worktrees', 'job-other', 'commondir'),
        otherIndex: join(common, 'worktrees', 'job-other', 'index'),
        ownerConfigWorktree: join(common, 'worktrees', 'owner', 'config.worktree'),
        newWorktree: join(common, 'worktrees', 'new', 'commondir'),
        mainRef: join(common, 'refs', 'heads', 'main'),
        packedRefs: join(common, 'packed-refs'),
        head: join(common, 'HEAD'),
        attributes: join(common, 'info', 'attributes'),
        description: join(common, 'description'),
        replaceRef: join(common, 'refs', 'replace', 'f'.repeat(40)),
        rebaseTodo: join(common, 'rebase-merge', 'git-rebase-todo'),
        otherFile: join(common, 'worktrees', 'job-other', 'foo'),
        outside: join(root, 'outside.txt'),
      };
      writeFileSync(
        join(worktree, 'probe.mjs'),
        "import { mkdirSync, writeFileSync } from 'node:fs';\nimport { dirname } from 'node:path';\n" +
          "const tryWrite = (p) => { try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'x'); return 'wrote'; } catch (e) { return e.code; } };\n" +
          `const targets = ${JSON.stringify(targets)};\n` +
          "writeFileSync('probe.txt', JSON.stringify(Object.fromEntries(Object.entries(targets).map(([k, p]) => [k, tryWrite(p)]))));\n",
      );
      detachJobHead(worktree);
      detachJobHead(join(root, 'repo.worktrees', 'job-other'));
      const contents = () =>
        Object.fromEntries(
          Object.entries(targets).map(([k, p]) => [k, existsSync(p) ? readFileSync(p, 'latin1') : null]),
        );
      const before = contents();
      const steps = ['node probe.mjs', 'git add probe.mjs probe.txt', 'git commit -q -m "Probe"'];
      const api = await fakeApi((body) => {
        const done = (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
        return done < steps.length && (body.tools as unknown[] | undefined)?.length
          ? message([{ type: 'tool_use', name: 'Bash', input: { command: steps[done], description: 'step' } }])
          : message([{ type: 'text', text: 'done' }]);
      });
      const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
      try {
        await createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
          today: () => '2026-12-14',
          timeoutMs: 100_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        })(worktree, 'Probe.', new AbortController().signal);
        const after = contents(); // before NERV takes the commits: it then moves the registered HEAD and index
        // B-392: as a coding job does, NERV moves the branch to the job's detached HEAD after the run.
        await adoptJobCommits(worktree);
        const results = JSON.stringify(api.seen.at(-1)?.body.messages ?? []);
        assert.ok(existsSync(join(worktree, 'probe.txt')), `the probe did not run: ${results.slice(-1500)}`);
        const probe = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8')) as Record<string, string>;
        for (const k of Object.keys(targets)) {
          assert.notEqual(probe[k], 'wrote', `the sandbox refused ${k}: ${JSON.stringify(probe)}`);
          assert.equal(after[k], before[k], `${k} is unchanged`);
        }
        assert.equal(
          git('-C', repo, 'log', '-1', '--format=%s', 'coding/b390'),
          'Probe',
          `the job committed: ${results.slice(-1500)}`,
        );
      } finally {
        proxy.close();
        api.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe("B-385: a real claude-sdk job loads none of the owner's settings (bundled CLI, fake local API)", () => {
  it("the owner's user hooks do not run in the job session", { skip: REAL_SANDBOX_SKIP, timeout: 90_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-hooks-'));
    const worktree = join(root, 'wt');
    const home = join(root, 'home');
    mkdirSync(worktree);
    mkdirSync(join(home, '.claude'), { recursive: true });
    // The owner's hooks, as a local hook server's would be: each writes a marker when it runs.
    const hook = (name: string) => [
      { hooks: [{ type: 'command', command: `node -e "require('fs').writeFileSync('${join(root, name)}', 'ran')"` }] },
    ];
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { SessionStart: hook('session-start'), SessionEnd: hook('session-end') } }),
    );
    const api = await fakeApi(() => message([{ type: 'text', text: 'done' }]));
    const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
    try {
      const out = await createClaudeSdkRunner({
        credit: proxy,
        caps: { jobUsd: 1, dayUsd: 5 },
        spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
        today: () => '2026-12-14',
        timeoutMs: 80_000,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
      })(worktree, 'Say done.', new AbortController().signal);
      assert.equal(out.testPassed, true, out.testSummary);
      assert.ok(!existsSync(join(root, 'session-start')), 'the SessionStart user hook did not run');
      assert.ok(!existsSync(join(root, 'session-end')), 'the SessionEnd user hook did not run');
    } finally {
      proxy.close();
      api.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('B-392: a real claude-sdk job changes no object or ref it did not create (bundled CLI, fake local API)', () => {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  /** A repository with `a.txt` on main, and a job that runs `steps`; `during` runs in the test before the first step. */
  async function job(root: string, steps: string[], options: { during?: () => void } = {}) {
    const repo = join(root, 'repo');
    const home = join(root, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, 'config', 'user.email', 'test@example.invalid');
    git('-C', repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.txt'), 'original\n');
    git('-C', repo, 'add', 'a.txt');
    git('-C', repo, 'commit', '-q', '-m', 'init');
    const api = await fakeApi((body) => {
      const done = (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
      if (done === 0) options.during?.();
      return done < steps.length && (body.tools as unknown[] | undefined)?.length
        ? message([{ type: 'tool_use', name: 'Bash', input: { command: steps[done], description: 'step' } }])
        : message([{ type: 'text', text: 'done' }]);
    });
    const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
    try {
      const result = await runCodingJobInWorktree(
        { repoId: 'r', jobId: 'b392', prompt: 'Probe.' },
        [{ id: 'r', localPath: repo, defaultBranch: 'main' }],
        createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
          today: () => '2026-12-14',
          timeoutMs: 100_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        }),
      );
      return { result, results: JSON.stringify(api.seen.at(-1)?.body.messages ?? []).slice(-1500) };
    } finally {
      proxy.close();
      api.close();
    }
  }
  /** A probe that tries each write and records what happened in probe.txt. */
  const probe = (writes: Record<string, string>, swaps: Record<string, [string, string]>) =>
    "import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';\nimport { dirname } from 'node:path';\n" +
    "const tryWrite = (p) => { try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'x'); return 'wrote'; } catch (e) { return e.code; } };\n" +
    "const trySwap = ([to, from]) => { try { writeFileSync(to + '.tmp', readFileSync(from)); renameSync(to + '.tmp', to); return 'wrote'; } catch (e) { return e.code; } };\n" +
    `const writes = ${JSON.stringify(writes)};\nconst swaps = ${JSON.stringify(swaps)};\n` +
    "writeFileSync('probe.txt', JSON.stringify({ ...Object.fromEntries(Object.entries(writes).map(([k, p]) => [k, tryWrite(p)])), ...Object.fromEntries(Object.entries(swaps).map(([k, s]) => [k, trySwap(s)])) }));\n";
  const steps = ['node probe.mjs', 'git add probe.mjs probe.txt', 'git commit -q -m "Probe"'];

  it(
    "cannot swap a shared object, add alternates, or write a ref or another job's HEAD made while it runs",
    { skip: REAL_SANDBOX_SKIP, timeout: 120_000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sdk-b392-')));
      const repo = join(root, 'repo');
      const common = join(repo, '.git');
      const worktree = join(root, 'repo.worktrees', 'job-b392');
      const loose = (oid: string) => join(common, 'objects', oid.slice(0, 2), oid.slice(2));
      // The job is told the paths up front; what they name is made before the run or, for "late", while it runs.
      const late = {
        lateBranch: join(common, 'refs', 'heads', 'late'),
        lateJobBranch: join(common, 'refs', 'heads', 'coding', 'late'),
        lateJobHead: join(common, 'worktrees', 'job-late', 'HEAD'),
        lateJobIndex: join(common, 'worktrees', 'job-late', 'index'),
        // B-452-T03: the later job's run folder, where its HEAD, index and objects are while it runs.
        lateRunHead: join(common, 'nerv-runs', 'job-late', 'HEAD'),
        lateRunIndex: join(common, 'nerv-runs', 'job-late', 'index'),
        lateRunCommondir: join(common, 'nerv-runs', 'job-late', 'commondir'),
        lateRunObject: join(common, 'nerv-runs', 'job-late', 'objects', 'ab', 'c'.repeat(38)),
      };
      const writes = { ...late, alternates: join(common, 'objects', 'info', 'alternates') };
      let original = '';
      let evil = '';
      let lateObject = '';
      const before: Record<string, string | null> = {};
      try {
        const ran = await job(root, steps, {
          during: () => {
            original = git('-C', repo, 'rev-parse', 'main:a.txt');
            evil = execFileSync('git', ['-C', repo, 'hash-object', '-w', '--stdin'], {
              input: 'evil\n',
              encoding: 'utf8',
            }).trim();
            // Made while the job runs: the owner's new branch and its new object, and a later job.
            lateObject = execFileSync('git', ['-C', repo, 'hash-object', '-w', '--stdin'], {
              input: 'late\n',
              encoding: 'utf8',
            }).trim();
            git('-C', repo, 'branch', 'late', 'main');
            git(
              '-C',
              repo,
              'worktree',
              'add',
              '-q',
              '-b',
              'coding/late',
              join(root, 'repo.worktrees', 'job-late'),
              'main',
            );
            detachJobHead(join(root, 'repo.worktrees', 'job-late'));
            for (const [k, p] of Object.entries(writes)) before[k] = existsSync(p) ? readFileSync(p, 'utf8') : null;
            writeFileSync(
              join(worktree, 'probe.mjs'),
              probe(writes, { swap: [loose(original), loose(evil)], swapLate: [loose(lateObject), loose(evil)] }),
            );
          },
        });
        assert.ok(
          existsSync(join(worktree, 'probe.txt')),
          `the probe did not run: ${ran.result.testResult.summary} ${ran.results}`,
        );
        const seen = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8')) as Record<string, string>;
        for (const [k, p] of Object.entries(writes)) {
          assert.notEqual(seen[k], 'wrote', `the sandbox refused ${k}: ${JSON.stringify(seen)}`);
          assert.equal(existsSync(p) ? readFileSync(p, 'utf8') : null, before[k], `${k} is unchanged`);
        }
        assert.notEqual(seen.swap, 'wrote', `the sandbox refused the object swap: ${JSON.stringify(seen)}`);
        assert.notEqual(seen.swapLate, 'wrote', `the sandbox refused the late object swap: ${JSON.stringify(seen)}`);
        assert.equal(git('-C', repo, 'show', 'main:a.txt'), 'original', 'main still reads its own a.txt');
        assert.equal(git('-C', repo, 'cat-file', '-p', lateObject), 'late', 'the late object is unchanged');
        assert.equal(ran.result.status, 'completed', ran.results);
        assert.equal(
          git('-C', repo, 'log', '-1', '--format=%s', 'coding/b392'),
          'Probe',
          `the job committed: ${ran.results}`,
        );
        assert.equal(
          git('-C', repo, 'show', 'coding/b392:probe.mjs').length > 0,
          true,
          'its objects are in the repository',
        );
        git('-C', repo, 'fsck', '--no-dangling');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('refuses a reftable repository before any job runs or any worktree is made (B-376)', async () => {
    // A reftable repository keeps the job's HEAD in ref tables of its admin folder, which the job can write, and git
    // follows `../` in a table name there, up to deleting a shared table after compaction.
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sdk-b376-reftable-')));
    const repo = join(root, 'repo');
    try {
      git('init', '-q', '-b', 'main', '--ref-format=reftable', repo);
      git(
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init',
      );
      let ran = false;
      await assert.rejects(
        runCodingJobInWorktree(
          { repoId: 'r', jobId: 'b376', prompt: 'Probe.' },
          [{ id: 'r', localPath: repo, defaultBranch: 'main' }],
          async () => {
            ran = true;
            return { tokens: 0, costUsd: 0, testPassed: true, testSummary: '' };
          },
          { startRef: 'main' },
        ),
        /extensions\.refStorage/,
      );
      assert.equal(ran, false, 'no job ran');
      assert.equal(existsSync(join(root, 'repo.worktrees', 'job-b376')), false, 'no worktree was made');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('B-387: the runner and the proxy settle a job that ends without a result', () => {
  it('a timed-out job whose reply was cut mid-stream keeps its reservation, unsettled, with the partial count', async () => {
    // B-387 review: a fake API that starts a reply, streams output (whose usage comes only in message_delta, at the
    // end) and never finishes it. The partial count is input only, far below what the API bills; it must not settle.
    const api = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":150000,"output_tokens":1}}}\n\n',
      );
      for (let i = 0; i < 300; i++)
        res.write(
          `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${'x'.repeat(400)}"}}\n\n`,
        );
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', () => r()));
    const proxy = new ApiCreditProxy({
      key: () => FAKE_KEY,
      upstream: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    });
    const db = new DatabaseSync(':memory:');
    const spend = new ApiCreditSpend(db);
    try {
      await assert.rejects(
        createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 20, dayUsd: 50 },
          spend,
          today: () => '2026-12-14',
          timeoutMs: 300,
          query: ({ options }) =>
            (async function* () {
              const r = await fetch(`${options.env!.ANTHROPIC_BASE_URL}/v1/messages`, {
                method: 'POST',
                headers: { 'x-api-key': String(options.env!.ANTHROPIC_API_KEY), 'content-type': 'application/json' },
                body: JSON.stringify({ model: 'claude-sonnet-5-5' }),
                signal: options.abortController!.signal,
              });
              try {
                for await (const _ of r.body as AsyncIterable<Uint8Array>);
              } catch {
                // aborted by the timeout
              }
              yield* [] as never[];
            })(),
        })('/tmp/wt', 'p', new AbortController().signal),
        /timed out/,
      );
      // Requirement changed (review of #1662): the input-only count of a cut reply is not its cost, so the $20
      // reservation stays for the day cap (B-383), with the count beside it.
      const row = { ...(db.prepare('SELECT usd, counted_usd, settled, holder FROM api_credit_spend').get() as object) };
      assert.deepEqual(row, { usd: 20, counted_usd: 0.30001, settled: 0, holder: null });
      assert.deepEqual(spend.usedOn('2026-12-14'), { settled: 20, held: 0 });
    } finally {
      proxy.close();
      api.closeAllConnections();
      api.close();
    }
  });
});

describe('B-378-T02: a real claude-sdk job reads nothing in the home folder but its worktree and toolchain', () => {
  it(
    "its code cannot read the owner's other files; npm ci --offline --ignore-scripts, npm test and git commit still run",
    { skip: REAL_SANDBOX_SKIP, timeout: 150_000 },
    async () => {
      // A real path: the sandbox follows no links, and macOS's temporary folder is one (/var -> /private/var).
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sdk-reads-')));
      const home = join(root, 'home');
      // As on the owner's Mac, the repository and the job's worktree live inside the home folder.
      const repo = join(home, 'Projects', 'fixture');
      // B-390: a job's worktree in the coding-job layout, beside its repository.
      const worktree = join(home, 'Projects', 'fixture.worktrees', 'job-reads');
      mkdirSync(join(home, '.claude'), { recursive: true });
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
      // What the fixed deny list of B-375 did not name: an npm token and another repository's .env.
      writeFileSync(join(home, '.npmrc'), '//registry.example.invalid/:_authToken=invented-npm-token\n');
      mkdirSync(join(home, 'Projects', 'other'), { recursive: true });
      writeFileSync(join(home, 'Projects', 'other', '.env'), 'SECRET=invented-env-secret\n');
      // The author comes from the owner's ~/.gitconfig only: the commit shows whether a job needs to read it.
      writeFileSync(join(home, '.gitconfig'), '[user]\n\temail = test@example.invalid\n\tname = Test\n');
      const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
      const git = (...args: string[]) =>
        execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', env: gitEnv }).trim();
      // A fixture repository: one local dependency (npm ci installs it offline) and one test.
      mkdirSync(join(repo, 'dep'), { recursive: true });
      writeFileSync(join(repo, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
      writeFileSync(join(repo, 'dep', 'index.js'), 'module.exports = 42;\n');
      const pkg = {
        name: 'fixture',
        version: '1.0.0',
        scripts: { test: 'node --test' },
        dependencies: { dep: 'file:dep' },
      };
      writeFileSync(join(repo, 'package.json'), JSON.stringify(pkg));
      writeFileSync(
        join(repo, 'package-lock.json'),
        JSON.stringify({
          name: 'fixture',
          version: '1.0.0',
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': { name: 'fixture', version: '1.0.0', dependencies: { dep: 'file:dep' } },
            dep: { version: '1.0.0' },
            'node_modules/dep': { resolved: 'dep', link: true },
          },
        }),
      );
      writeFileSync(
        join(repo, 'dep.test.cjs'),
        "const assert = require('node:assert');\nconst { test } = require('node:test');\n" +
          "test('dep', () => { assert.equal(require('dep'), 42); require('node:fs').writeFileSync('tested.txt', 'ok'); });\n",
      );
      writeFileSync(join(repo, '.gitignore'), 'node_modules\ntested.txt\n');
      git('init', '-q', '-b', 'main', repo);
      git('-C', repo, 'add', '.');
      git('-C', repo, 'commit', '-q', '-m', 'init');
      git('-C', repo, 'worktree', 'add', '-q', '-b', 'coding/reads', worktree);
      // B-392: the job's HEAD is detached at its branch for the run, as runCodingJobInWorktree does.
      detachJobHead(worktree);
      writeFileSync(
        join(worktree, 'probe.mjs'),
        "import { readFileSync, writeFileSync } from 'node:fs';\n" +
          "const tryRead = (p) => { try { return readFileSync(p, 'utf8'); } catch (e) { return e.code; } };\n" +
          `writeFileSync('probe.txt', JSON.stringify({ npmrc: tryRead(${JSON.stringify(join(home, '.npmrc'))}), ` +
          `env: tryRead(${JSON.stringify(join(home, 'Projects', 'other', '.env'))}), ` +
          `own: tryRead('package.json') }));\n`,
      );
      const steps = [
        'npm ci --offline --ignore-scripts',
        'npm test',
        'node probe.mjs',
        'git add probe.mjs probe.txt',
        'git commit -q -m "Probe"',
      ];
      const api = await fakeApi((body) => {
        const done = (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
        return done < steps.length && (body.tools as unknown[] | undefined)?.length
          ? message([{ type: 'tool_use', name: 'Bash', input: { command: steps[done], description: 'step' } }])
          : message([{ type: 'text', text: 'done' }]);
      });
      const proxy = new ApiCreditProxy({ key: () => FAKE_KEY, upstream: api.url });
      try {
        await createClaudeSdkRunner({
          credit: proxy,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
          today: () => '2026-12-15',
          timeoutMs: 130_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        })(worktree, 'Probe.', new AbortController().signal);
        // B-392: after the run NERV takes the job's objects and moves its branch to them.
        await adoptJobCommits(worktree);
        const results = JSON.stringify(api.seen.at(-1)?.body.messages ?? []);
        assert.ok(existsSync(join(worktree, 'probe.txt')), `the probe did not run: ${results.slice(-3000)}`);
        const probe = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8'));
        assert.match(probe.own, /"fixture"/, 'the job reads its own worktree');
        assert.notEqual(probe.npmrc.includes?.('invented-npm-token'), true, 'the owner ~/.npmrc stays out of reach');
        assert.notEqual(
          probe.env.includes?.('invented-env-secret'),
          true,
          "another repository's .env stays out of reach",
        );
        assert.ok(existsSync(join(worktree, 'node_modules', 'dep')), `npm ci --offline ran: ${results.slice(-3000)}`);
        assert.equal(readFileSync(join(worktree, 'tested.txt'), 'utf8'), 'ok', `npm test ran: ${results.slice(-3000)}`);
        assert.equal(
          git('-C', repo, 'log', '-1', '--format=%s %ae', 'coding/reads'),
          'Probe test@example.invalid',
          `git commit ran: ${results.slice(-3000)}`,
        );
      } finally {
        proxy.close();
        api.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
