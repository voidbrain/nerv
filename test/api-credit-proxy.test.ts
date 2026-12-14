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

const post = (url: string, token: string | null, body: unknown = { model: 'claude-sonnet-5-5', messages: [] }) =>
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
    assert.equal((await post(`${grant.baseUrl}/v1/messages`, grant.token)).status, 200);
    const res = await post(`${grant.baseUrl}/v1/messages`, grant.token);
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
        'anthropic-beta': 'x-2026',
        cookie: 'session=1',
        'x-forwarded-for': '10.0.0.1',
      },
      body: JSON.stringify({ model: 'claude-sonnet-5-5', messages: [] }),
    });
    assert.equal(ok.status, 200);
    const h = api.seen[0]!.headers;
    assert.equal(h['anthropic-version'], '2023-06-01');
    assert.equal(h['anthropic-beta'], 'x-2026');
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
      body: JSON.stringify({ model: 'claude-sonnet-5-5', messages: [] }),
      signal: ac.signal,
    });
    await res.body!.getReader().read();
    ac.abort();
    for (let i = 0; i < 50 && !upstreamClosed; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(upstreamClosed, true);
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
      const targets = {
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
      const before = Object.fromEntries(
        Object.entries(targets).map(([k, p]) => [k, existsSync(p) ? readFileSync(p, 'utf8') : null]),
      );
      writeFileSync(
        join(worktree, 'probe.mjs'),
        "import { mkdirSync, writeFileSync } from 'node:fs';\nimport { dirname } from 'node:path';\n" +
          "const tryWrite = (p) => { try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'x'); return 'wrote'; } catch (e) { return e.code; } };\n" +
          `const targets = ${JSON.stringify(targets)};\n` +
          "writeFileSync('probe.txt', JSON.stringify(Object.fromEntries(Object.entries(targets).map(([k, p]) => [k, tryWrite(p)]))));\n",
      );
      detachJobHead(worktree);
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
        // B-392: as a coding job does, NERV moves the branch to the job's detached HEAD after the run.
        await adoptJobCommits(worktree);
        const results = JSON.stringify(api.seen.at(-1)?.body.messages ?? []);
        assert.ok(existsSync(join(worktree, 'probe.txt')), `the probe did not run: ${results.slice(-1500)}`);
        const probe = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8')) as Record<string, string>;
        for (const [k, p] of Object.entries(targets)) {
          assert.notEqual(probe[k], 'wrote', `the sandbox refused ${k}: ${JSON.stringify(probe)}`);
          assert.equal(existsSync(p) ? readFileSync(p, 'utf8') : null, before[k], `${k} is unchanged`);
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

/**
 * B-392: what a job shares with the repository after B-390: its objects, refs made while it runs, and the reftable
 * format. The whole job path (`runCodingJobInWorktree` with the claude-sdk runner), so the job and NERV's work before
 * and after it meet in one test.
 */
describe('B-392: a real claude-sdk job changes no object or ref it did not create (bundled CLI, fake local API)', () => {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  /** A repository with `a.txt` on main, and a job that runs `steps`; `during` runs in the test before the first step. */
  async function job(
    root: string,
    steps: string[],
    options: { refFormat?: 'files' | 'reftable'; during?: () => void } = {},
  ) {
    const repo = join(root, 'repo');
    const home = join(root, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
    git('init', '-q', '-b', 'main', `--ref-format=${options.refFormat ?? 'files'}`, repo);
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

  it(
    'commits in a reftable repository, and cannot write its shared ref tables',
    { skip: REAL_SANDBOX_SKIP, timeout: 120_000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sdk-b392-reftable-')));
      const repo = join(root, 'repo');
      const worktree = join(root, 'repo.worktrees', 'job-b392');
      const tables = join(repo, '.git', 'reftable', 'tables.list');
      try {
        const ran = await job(root, steps, {
          refFormat: 'reftable',
          during: () => {
            writeFileSync(join(worktree, 'probe.mjs'), probe({ tables }, {}));
          },
        });
        assert.ok(
          existsSync(join(worktree, 'probe.txt')),
          `the probe did not run: ${ran.result.testResult.summary} ${ran.results}`,
        );
        const seen = JSON.parse(readFileSync(join(worktree, 'probe.txt'), 'utf8')) as Record<string, string>;
        assert.notEqual(seen.tables, 'wrote', `the sandbox refused tables.list: ${JSON.stringify(seen)}`);
        assert.notEqual(readFileSync(tables, 'utf8'), 'x', "tables.list is not the probe's");
        assert.equal(ran.result.status, 'completed', ran.results);
        assert.equal(
          git('-C', repo, 'log', '-1', '--format=%s', 'coding/b392'),
          'Probe',
          `the job committed: ${ran.results}`,
        );
        assert.equal(git('-C', repo, 'log', '-1', '--format=%s', 'main'), 'init', 'main is unchanged');
        git('-C', repo, 'fsck', '--no-dangling');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
