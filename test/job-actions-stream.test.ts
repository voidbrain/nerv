// F-216-T02: a coding job's actions as they happen, across the real runner (a fake `claude` that prints an invented
// stream-json run), the job store and the HTTP stream the Coding page reads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createAgentRunner } from '../src/coding-agents.ts';
import { JobOutput, readOutputEvents } from '../src/coding-job-output.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { JobEventParser, JobEvents, type JobAction, type JobActionsRead } from '../src/job-events.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const SECRET = 'ghp_inventedINVENTED0123456789ABCD';
const root = mkdtempSync(join(tmpdir(), 'nerv-job-actions-'));
after(() => rmSync(root, { recursive: true, force: true }));
const posix = { skip: process.platform === 'win32' && 'coding jobs run on macOS and Linux bases' };

const use = (id: string, name: string, input: unknown) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const res = (id: string, content: string, is_error = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] },
});
const text = (t: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
const result = (over: object = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Done: 2 tests pass',
  session_id: 's-1',
  total_cost_usd: 0.42,
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 },
  ...over,
});

let n = 0;
/** A `claude` that prints the first part, waits for `go()`, prints the rest and exits. */
function fakeClaude(first: object[], rest: object[], exit = 0) {
  const dir = mkdtempSync(join(root, `bin-${n++}-`));
  const gate = join(dir, 'go');
  const bin = join(dir, 'claude');
  const lines = (l: object[]) => JSON.stringify(l.map((x) => JSON.stringify(x) + '\n').join(''));
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('node:fs');
fs.writeSync(1, ${lines(first)});
const t = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(gate)})) return;
  clearInterval(t);
  // Split inside a character, as a pipe may.
  const b = Buffer.from(${lines(rest)});
  const cut = b.indexOf(0xc3) + 1;
  fs.writeSync(1, b.subarray(0, cut));
  setTimeout(() => { fs.writeSync(1, b.subarray(cut)); process.exitCode = ${exit}; }, 50);
}, 20);
`,
  );
  chmodSync(bin, 0o755);
  return { bin, go: () => writeFileSync(gate, '') };
}
const run = (bin: string, seen: { messages: unknown[]; output: string }) =>
  createAgentRunner('claude', { bin, timeoutMs: 20_000 })(
    mkdtempSync(join(root, 'work-')),
    'p',
    new AbortController().signal,
    (chunk) => (seen.output += chunk),
    (message) => seen.messages.push(message),
  );

describe('F-216-T02: the claude runner streams its messages', posix, () => {
  it('hands on each message, shows its words, and reads the end result as before', async () => {
    const fake = fakeClaude([{ type: 'system', subtype: 'init' }, text('Looking')], [text('Perché no'), result()]);
    const seen = { messages: [] as unknown[], output: '' };
    fake.go();
    const out = await run(fake.bin, seen);
    assert.deepEqual(out, {
      testPassed: true,
      testSummary: 'Done: 2 tests pass',
      // B-467-T06 (requirement changed: the whole last message is kept, for the PR's text).
      report: 'Done: 2 tests pass',
      tokens: 125,
      costUsd: 0.42,
      usage: [{ inputTokens: 105, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 0, reasoningTokens: null }],
    });
    assert.deepEqual(seen.messages, [
      { type: 'system', subtype: 'init' },
      text('Looking'),
      text('Perché no'),
      result(),
    ]);
    assert.equal(seen.output, 'Looking\nPerché no\n');
  });

  it('reads a usage limit from the last message, also with an error code', async () => {
    const at = Math.floor(Date.now() / 1000) + 3600;
    const limit = result({ is_error: true, result: `Claude AI usage limit reached|${at}` });
    const fake = fakeClaude([text('Looking')], [limit], 1);
    fake.go();
    const out = await run(fake.bin, { messages: [], output: '' });
    assert.equal(out.testPassed, false);
    assert.deepEqual(out.limit, { sessionId: 's-1', resetAt: at * 1000 });
  });

  it('a run that ends without a result is not passed', async () => {
    const fake = fakeClaude([text('Looking')], []);
    fake.go();
    const out = await run(fake.bin, { messages: [], output: '' });
    assert.equal(out.testPassed, false);
    assert.match(out.testSummary, /claude output could not be read/);
  });

  it('a message of an unexpected shape is passed over, and the result still read', async () => {
    const odd = [
      { type: 'assistant', message: { content: [null, { type: 'text', text: 7 }, { type: 'text', text: 'Looking' }] } },
      { type: 'user', message: { content: [null, { type: 'tool_result', tool_use_id: 'r', content: [null] }] } },
    ];
    const fake = fakeClaude([use('r', 'Read', { file_path: 'a.txt' }), ...odd], [result()]);
    fake.go();
    const parser = new JobEventParser();
    const seen: string[] = [];
    const out = await createAgentRunner('claude', { bin: fake.bin, timeoutMs: 20_000 })(
      mkdtempSync(join(root, 'work-')),
      'p',
      new AbortController().signal,
      () => {},
      (message) => {
        seen.push(...parser.feedMessage(message).map((e) => e.title));
        // Whatever goes wrong in a reader of one message, the run goes on.
        throw new Error('invented');
      },
    );
    assert.equal(out.testSummary, 'Done: 2 tests pass');
    assert.deepEqual(seen, ['Looking', 'Read a.txt']);
  });

  it('a failed run with no result says what went to stderr, not a message cut in the middle', async () => {
    const bin = join(mkdtempSync(join(root, 'cut-')), 'claude');
    const cut = JSON.stringify(res('r', 'rate limit 429')).slice(0, -4);
    writeFileSync(
      bin,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(cut)}); process.stderr.write('Please run /login\\n'); process.exitCode = 1;\n`,
    );
    chmodSync(bin, 0o755);
    const out = await run(bin, { messages: [], output: '' });
    assert.equal(out.testSummary, 'claude exit 1: Please run /login');
  });

  it('a failed run with no result keeps its own words beside a warning on stderr', async () => {
    const bin = join(mkdtempSync(join(root, 'said-')), 'claude');
    writeFileSync(
      bin,
      `#!${process.execPath}\nprocess.stdout.write('Invalid API key · Please run /login'); process.stderr.write('(node:1) Warning: something deprecated\\n'); process.exitCode = 1;\n`,
    );
    chmodSync(bin, 0o755);
    const out = await run(bin, { messages: [], output: '' });
    assert.equal(
      out.testSummary,
      'claude exit 1: Invalid API key · Please run /login\n(node:1) Warning: something deprecated',
    );
  });

  it('F-216-T16: a long stderr does not push the words of a failed run out of what is kept', async () => {
    const bin = join(mkdtempSync(join(root, 'both-')), 'claude');
    writeFileSync(
      bin,
      `#!${process.execPath}\nprocess.stdout.write('Invalid API key · Please run /login'); process.stderr.write('warning '.repeat(200) + 'last'); process.exitCode = 1;\n`,
    );
    chmodSync(bin, 0o755);
    const { testSummary } = await run(bin, { messages: [], output: '' });
    assert.match(testSummary, /^claude exit 1: Invalid API key · Please run \/login\n….*warning last$/);
    assert.ok(testSummary.length < 640, String(testSummary.length));
  });

  it('one line of 40 MB is passed over at once, and the result after it read', async () => {
    const bin = join(mkdtempSync(join(root, 'long-')), 'claude');
    writeFileSync(
      bin,
      `#!${process.execPath}\nconst fs = require('node:fs'); const b = Buffer.alloc(1 << 20, 'x');
const all = (d) => { for (let at = 0; at < d.length; ) try { at += fs.writeSync(1, d, at); } catch (e) { if (e.code !== 'EAGAIN') throw e; } };
all(Buffer.from('{"type":"user","text":"')); for (let i = 0; i < 40; i++) all(b);
all(Buffer.from('"}\\n' + ${JSON.stringify(JSON.stringify(result()))} + '\\n'));\n`,
    );
    chmodSync(bin, 0o755);
    const seen = { messages: [] as unknown[], output: '' };
    const before = process.cpuUsage();
    const out = await run(bin, seen);
    const used = process.cpuUsage(before);
    assert.equal(out.testSummary, 'Done: 2 tests pass');
    assert.deepEqual(seen, { messages: [result()], output: '' });
    assert.ok(
      used.user + used.system < 3_000_000,
      `${Math.round((used.user + used.system) / 1000)} ms of processor time`,
    );
  });
});

describe('F-216-T02: the stored actions read from a cursor', () => {
  const action = (title: string, end?: string) => ({
    kind: 'command' as const,
    title,
    start: 't0',
    ...(end ? { end } : {}),
    foldKey: 'command',
  });
  it('an action that ends keeps its number and is read again; nothing else is', () => {
    const events = new JobEvents();
    events.add(action('one'), 'a');
    events.add(action('two', 't1'));
    const first = events.since(0);
    assert.deepEqual(
      first.actions.map((a) => [a.seq, a.title, a.end]),
      [
        [1, 'one', undefined],
        [2, 'two', 't1'],
      ],
    );
    assert.deepEqual(events.since(first.cursor).actions, []);
    events.add(action('one', 't2'), 'a');
    const next = events.since(first.cursor);
    assert.deepEqual(
      next.actions.map((a) => [a.seq, a.title, a.end]),
      [[1, 'one', 't2']],
    );
    assert.equal(events.read().events.length, 2);
  });

  it('the dropped actions are those numbered up to `earlier`', () => {
    const events = new JobEvents({ maxCount: 3 });
    for (let i = 1; i <= 5; i++) events.add(action(`n${i}`, 't'));
    const { actions, earlier } = events.since(0);
    assert.equal(earlier, 2);
    assert.deepEqual(
      actions.map((a) => a.seq),
      [3, 4, 5],
    );
  });

  it('a long list comes in parts, and one huge action is cut to size', () => {
    const events = new JobEvents();
    const long = 'x'.repeat(1_000_000);
    events.add({ ...action(long, 't'), details: { command: long, outputTail: long, files: [long] } });
    for (let i = 0; i < 200; i++) events.add({ ...action(`n${i}`, 't'), details: { outputTail: 'y'.repeat(900) } });
    const all: JobAction[] = [];
    let cursor = 0;
    let parts = 0;
    for (let more = true; more; parts++) {
      const read = events.since(cursor);
      assert.ok(JSON.stringify(read).length < 64 * 1024, 'one part fits the reader on the page');
      all.push(...read.actions);
      ({ cursor, more } = read);
    }
    assert.ok(parts > 1);
    assert.equal(all.length, 201);
  });
});

describe('F-216-T02: what is kept of an action', () => {
  it('hides and cuts the fold key like the rest, also of a call that never ended', () => {
    const events = new JobEvents();
    const parser = new JobEventParser(undefined, (e, id) => events.add(e, id));
    parser.feedMessage(use('a', 'Read', { file_path: `/x/${SECRET}/${'y'.repeat(200_000)}` }));
    parser.feedMessage(res('a', 'text'));
    parser.feedMessage(use('b', `tool ${SECRET}`, {}));
    parser.finish();
    const kept = JSON.stringify(events.since(0));
    assert.doesNotMatch(kept, /INVENTED/);
    assert.ok(kept.length < 5000, `${kept.length} characters`);
  });

  it('a part fits between the processes whatever its characters', () => {
    const events = new JobEvents();
    const odd = (c: string) => ({
      kind: 'test' as const,
      title: c.repeat(300),
      details: { command: c.repeat(1000), outputTail: c.repeat(1000), files: Array(20).fill(c.repeat(300)) },
      result: { exitCode: 1, failing: Array(20).fill({ name: c.repeat(300), message: c.repeat(300) }) },
      start: 't0',
      end: 't1',
      foldKey: c.repeat(300),
    });
    for (let i = 0; i < 40; i++)
      events.add({ ...odd('界'), result: undefined, details: { outputTail: '界'.repeat(1000) } });
    events.add(odd('\u0001'));
    let count = 0;
    for (let cursor = 0, more = true; more;) {
      const read = events.since(cursor);
      count += read.actions.length;
      assert.ok(read.actions.length);
      assert.ok(Buffer.byteLength(JSON.stringify(read)) < 60_000, `${Buffer.byteLength(JSON.stringify(read))} bytes`);
      ({ cursor, more } = read);
    }
    assert.equal(count, 41);
  });
});

describe('F-216-T02: the join, from the runner to the page', posix, () => {
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);

  async function served(agent: 'claude' | 'codex', bin: string) {
    const store = new Store(join(mkdtempSync(join(root, 'db-')), 'nerv.db'));
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => createAgentRunner(agent, { bin, timeoutMs: 20_000 }),
      notify: () => {},
    });
    const token = 'j'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = store.codingJobs.start({ repoId: 'sample', agent, prompt: 'p' }, sortie);
    // The job view's own data comes from the worktree and GitHub (F-090-T11); only what the server adds matters here.
    Object.assign(store, { codingJobView: (id: string) => ({ jobId: id }) });
    const job = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/coding/jobs/${jobId}`;
    const headers = { authorization: 'Bearer ' + token };
    const view = async () => (await (await fetch(job, { headers })).json()) as { actions?: unknown };
    const url = `${job}/output`;
    const abort = new AbortController();
    const open = async () => {
      const response = await fetch(url, { headers, signal: abort.signal });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      let wire = '';
      const reads: JobActionsRead[] = [];
      const actions = new Map<number, JobAction>();
      const until = async (pred: () => boolean) => {
        while (!pred()) {
          const next = await reader.read();
          if (next.done) return;
          const chunk = decoder.decode(next.value, { stream: true });
          wire += chunk;
          const r = readOutputEvents(pending, chunk);
          pending = r.pending;
          for (const e of r.events)
            if (e.event === 'actions') {
              reads.push(e.data as JobActionsRead);
              for (const a of (e.data as JobActionsRead).actions) actions.set(a.seq, a);
            }
        }
      };
      return { until, reads, actions, wire: () => wire };
    };
    const close = async () => {
      abort.abort();
      await store.codingJobs!.settled(jobId)?.catch(() => {});
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    };
    const settled = () => store.codingJobs!.settled(jobId);
    return { open, view, close, settled, store };
  }

  it('an action shows while it runs, then its result in the same place; a reconnect reads them all; no secret', async () => {
    const fake = fakeClaude(
      [
        use('r', 'Read', { file_path: 'a.txt' }),
        res('r', '1'),
        use('t', 'Bash', { command: `API_KEY=${SECRET} npm test` }),
      ],
      [res('t', `not ok 1 - perché\n  error: ${SECRET}\n# pass 1\n# fail 1`, true), text('One fails'), result()],
    );
    const s = await served('claude', fake.bin);
    try {
      const live = await s.open();
      await live.until(() => live.actions.size === 2);
      const [read, running] = [...live.actions.values()];
      assert.equal(read!.kind, 'read');
      assert.ok(read!.end);
      assert.equal(running!.kind, 'test');
      assert.equal(running!.end, undefined);
      assert.equal(running!.result, undefined);
      fake.go();
      await live.until(() => false);
      assert.deepEqual(
        [...live.actions.values()].map((a) => [a.seq, a.kind]),
        [
          [1, 'read'],
          [2, 'test'],
          [3, 'message'],
        ],
      );
      const test = live.actions.get(2)!;
      assert.ok(test.end);
      assert.equal(test.result?.testsFailed, 1);
      assert.equal(test.result?.failing?.[0]?.name, 'perché');
      assert.match(live.wire(), /event: end/);
      const again = await s.open();
      await again.until(() => false);
      assert.deepEqual([...again.actions.values()], [...live.actions.values()]);
      assert.doesNotMatch(live.wire() + again.wire(), /INVENTED/);
      assert.deepEqual((await s.view()).actions, { parsed: true });
    } finally {
      fake.go();
      await s.close();
    }
  });

  it('a failed read of the actions leaves the words and the end', async () => {
    const fake = fakeClaude([text('Looking')], [text('Perché no'), result()]);
    const s = await served('claude', fake.bin);
    try {
      Object.assign(s.store, { codingJobActions: () => Promise.reject(new Error('invented')) });
      const live = await s.open();
      fake.go();
      await live.until(() => false);
      assert.match(live.wire(), /Looking[^]*Perché no[^]*event: end/);
    } finally {
      fake.go();
      await s.close();
    }
  });

  it('actions that cannot be read as the job ends are asked for again before its end is said', async () => {
    const fake = fakeClaude([text('Looking')], [text('Perché no'), result()]);
    const s = await served('claude', fake.bin);
    try {
      fake.go();
      await s.settled();
      let failures = 2;
      Object.assign(s.store, {
        codingJobActions: (id: string, after: number) => {
          if (failures-- > 0) throw new Error('invented');
          return s.store.codingJobs!.actions(id, after);
        },
      });
      const live = await s.open();
      await live.until(() => false);
      assert.equal(live.actions.size, 2);
      assert.match(live.wire(), /event: actions[^]*event: end/);
    } finally {
      fake.go();
      await s.close();
    }
  });

  it('a runner whose stream is not parsed says so', async () => {
    const fake = fakeClaude([], [{ type: 'turn.completed', usage: {} }]);
    const s = await served('codex', fake.bin);
    try {
      const live = await s.open();
      await live.until(() => live.reads.length > 0);
      assert.equal(live.reads[0]!.reason, 'actions not parsed for this runner');
      assert.deepEqual(live.reads[0]!.actions, []);
      assert.deepEqual((await s.view()).actions, { parsed: false, reason: 'actions not parsed for this runner' });
    } finally {
      fake.go();
      await s.close();
    }
  });
});

it('F-216-T02: the serving process reads the actions from the nervous process', async () => {
  const home = mkdtempSync(join(root, 'home-'));
  writeFileSync(join(home, 'config.json'), '{}');
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    assert.equal(await runtime.codingJobActions('job-unknown', 0), undefined);
  } finally {
    await runtime.close();
  }
  assert.ok(existsSync(join(home, 'nerv.sqlite')));
});

// F-216-T07: each text message of a claude job is a line of its raw output and an action of its own, so a secret cut in
// two between them was hidden by no pattern. Invented values only.
describe('F-216-T07: a secret split over two text messages', posix, () => {
  const X = 'inventedINVENTED0123456789';
  /** What the raw output and the actions' titles show of these messages. */
  async function shown(...messages: string[]) {
    const fake = fakeClaude([{ type: 'system', subtype: 'init' }, ...messages.map(text)], [result()]);
    fake.go();
    const seen = { messages: [] as unknown[], output: '' };
    await run(fake.bin, seen);
    const output = new JobOutput();
    output.append(seen.output);
    output.end();
    const parser = new JobEventParser();
    const events = new JobEvents();
    for (const m of seen.messages) for (const e of parser.feedMessage(m)) events.add(e);
    return {
      raw: output.read(0).text,
      titles: events.read().events.map((e) => e.title),
    };
  }

  for (const [what, before, one, two] of [
    ['a token, cut early', 'Found ', 'ghp_inve', X.slice(4)],
    ['a token, cut late', 'Found ', `ghp_${X}`, '0a1b2c3d4e'],
    ['a token cut within its first letters', 'Found ', 'gh', `p_${X}`],
    ['a token after its name', 'token: ', 'ghp_inve', X.slice(4)],
    ['a value with no form of its own, after its name', 'token: ', 'inve12', 'nted3456'],
    ['a value that starts the second message', 'password:', '', 'inve12nted'],
    ['a bearer value', 'Authorization: Bearer ', 'inve12', X],
    ['an sk- key', 'Found ', 'sk-inve12', X],
    ['a signed web token', 'Found ', 'eyJinvented12', '34.eyJinvented1234.inve12'],
    ['the password of a web address', 'Remote ', 'https://user:inve12', 'nted34@host.invalid/x'],
    ['a value in JSON', '{"api_key": ', '"inve12', 'nted34"}'],
  ] as const)
    it(what, async () => {
      const { raw, titles } = await shown(`${before}${one}`, `${two} is it`);
      const first = one.replace(/^"|https:\/\/user:/, '');
      const second = two.replace(/"\}$|@host.*$/, '');
      for (const [where, said] of [
        ['raw output', raw],
        ['titles', titles.join('\n')],
      ] as const) {
        if (first.length > 2) assert.ok(!said.includes(first), `${where}: ${said}`);
        assert.ok(!said.includes(second), `${where}: ${said}`);
        assert.match(said, /is it/, 'what follows it stays');
      }
    });

  it('a secret over three messages', async () => {
    const { raw, titles } = await shown('Found ghp_inve12', 'nted3456', `${X} is it`);
    for (const said of [raw, titles.join('\n')]) assert.doesNotMatch(said, /inve/);
  });

  it('a private key over two messages, and a quoted password of two words', async () => {
    const line = 'MIIinventedINVENTED0123456789abcdefABCDEF0123456789inventedABCD01';
    const begin = `-----BEGIN ${'PRIVATE'} KEY-----`;
    for (const [one, two] of [
      [`${begin}\n${line}\n${line.slice(0, 30)}`, `${line.slice(30)}\n${line}\n-----END ${'PRIVATE'} KEY-----`],
      ['password: "inve12 one', 'inve34 two" is it'],
    ] as const) {
      const { raw, titles } = await shown(one, two);
      for (const said of [raw, titles.join('\n')]) assert.doesNotMatch(said, /inve|INVE|MII/);
    }
  });

  it('F-216-T22: the end result, which repeats the last message, hides the half of a split token too', async () => {
    const last = 'nted0123456789ABCDEF is it';
    const fake = fakeClaude([text('Found ghp_inve12'), text(last)], [result({ result: last })]);
    fake.go();
    const out = await run(fake.bin, { messages: [], output: '' });
    assert.equal(out.testSummary, '[redacted] is it');
    assert.equal(out.report, '[redacted] is it', 'B-467-T06: the report goes in a PR');
  });

  it('ordinary words stay, whatever the message before ends with', async () => {
    for (const [one, two] of [
      ['It imports sk-learn', 'and numpy, both installed.'],
      ['The page is at http://localhost:4396', 'Next, the tests.'],
      ['Next: the token', 'count is wrong.'],
      ['Two files changed.', 'Now the tests.'],
      ['Send it with the header Bearer', 'and a value.'],
    ] as const) {
      const { raw, titles } = await shown(one, two);
      assert.equal(raw, `${one}\n${two}\n`);
      assert.deepEqual(titles, [one, two]);
    }
    // The secret is whole in the first message: the next one starts with a word, not with the rest of it.
    for (const one of [`Found ghp_${X}`, 'I set password: inve12', 'password: inve12']) {
      const { raw, titles } = await shown(one, 'Now the 2 tests.');
      assert.match(raw, /\nNow the 2 tests\.\n$/);
      assert.equal(titles[1], 'Now the 2 tests.');
      assert.doesNotMatch(raw + titles.join(), /inve/);
    }
  });
});
