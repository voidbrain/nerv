import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JobEvents, JobEventParser, parseRunnerEvents } from '../src/job-events.ts';

// F-216-T01: all fixtures are invented.
const use = (id: string, name: string, input: unknown) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id: string, content: string, isError = false) =>
  JSON.stringify({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
  });

test('tool_use and tool_result pair into one typed action per tool', () => {
  const p = new JobEventParser(() => '2026-12-21T10:00:00.000Z');
  const out = [
    ...p.feed(use('a', 'Read', { file_path: 'src/x.ts' })),
    ...p.feed(res('a', 'file text')),
    ...p.feed(use('b', 'Edit', { file_path: 'src/x.ts', old_string: 'a', new_string: 'b' })),
    ...p.feed(res('b', 'ok')),
    ...p.feed(use('c', 'Write', { file_path: 'src/y.ts', content: 'z' })),
    ...p.feed(res('c', 'ok')),
    ...p.feed(use('d', 'Grep', { pattern: 'foo' })),
    ...p.feed(res('d', 'src/x.ts:1')),
  ];
  assert.deepEqual(
    out.map((e) => e.kind),
    ['read', 'edit', 'write', 'search'],
  );
  assert.deepEqual(out[1]!.details?.files, ['src/x.ts']);
  assert.equal(out[0]!.start, '2026-12-21T10:00:00.000Z');
  assert.ok(out[0]!.foldKey);
});

test('a test run is recognised from the command and its output, with failing names and messages', () => {
  const p = new JobEventParser(() => 't');
  p.feed(use('t1', 'Bash', { command: 'npm test' }));
  const out = p.feed(
    res(
      't1',
      ['ok 1 - fine', 'not ok 2 - rejects bad input', '  error: expected 1 got 2', '# pass 1', '# fail 1'].join('\n'),
    ),
  );
  assert.equal(out[0]!.kind, 'test');
  assert.equal(out[0]!.result?.testsPassed, 1);
  assert.equal(out[0]!.result?.testsFailed, 1);
  assert.deepEqual(out[0]!.result?.failing, [{ name: 'rejects bad input', message: 'expected 1 got 2' }]);
});

// F-216-T02: seen in a real claude run on 2026-12-22: Node writes "ℹ pass 1" where nothing asks for TAP.
test("a test run's counts and failures are read from Node's own report, and from NERV's quiet one", () => {
  const run = (output: string) => {
    const p = new JobEventParser(() => 't');
    p.feed(use('t', 'Bash', { command: 'node --test a.test.mjs' }));
    return p.feed(res('t', output))[0]!.result;
  };
  const node = [
    '✔ pass 7 (0.4ms)',
    '✖ rejects bad input (0.453ms)',
    'ℹ tests 2',
    'ℹ pass 1',
    'ℹ fail 1',
    '',
    '✖ failing tests:',
    '',
    'test at a.test.mjs:1:80',
    '✖ rejects bad input (0.453ms)',
    '  AssertionError [ERR_ASSERTION]: 1 == 2',
    '      at Test.run (node:internal/test_runner/test:1446:25)',
  ];
  const failing = [{ name: 'rejects bad input', message: 'AssertionError [ERR_ASSERTION]: 1 == 2' }];
  assert.deepEqual(run(node.join('\n')), { exitCode: 0, testsPassed: 1, testsFailed: 1, failing });
  const quiet = [
    '✖ rejects bad input (a.test.mjs:1)',
    '  AssertionError [ERR_ASSERTION]: 1 == 2',
    '',
    '✖ tests 2, pass 1, fail 1, 214 ms',
  ];
  assert.deepEqual(run(quiet.join('\n')), {
    exitCode: 0,
    testsPassed: 1,
    testsFailed: 1,
    failing: [{ ...failing[0]!, name: 'rejects bad input (a.test.mjs:1)' }],
  });
  assert.deepEqual(run('all good'), { exitCode: 0, failing: [] }, 'a report with no count we know is not "0 passed"');
});

test("the job's own folder is left out of titles, files and commands", () => {
  const p = new JobEventParser(() => 't');
  const cwd = '/invented/sample.worktrees/job-1';
  p.feed(JSON.stringify({ type: 'system', subtype: 'init', cwd }));
  p.feed(use('a', 'Read', { file_path: `${cwd}/src/x.ts` }));
  const [read] = p.feed(res('a', 'text'));
  assert.equal(read!.title, 'Read src/x.ts');
  assert.deepEqual(read!.details?.files, ['src/x.ts']);
  p.feed(use('b', 'Bash', { command: `cat ${cwd}/src/x.ts` }));
  assert.equal(p.feed(res('b', 'text'))[0]!.title, 'cat src/x.ts');
  p.feed(use('c', 'Read', { file_path: '/elsewhere/y.ts' }));
  assert.equal(p.feed(res('c', 'text'))[0]!.title, 'Read /elsewhere/y.ts');
});

test('git, pr and plain commands; the pr number comes from the output', () => {
  const p = new JobEventParser(() => 't');
  p.feed(use('g', 'Bash', { command: 'git status' }));
  const g = p.feed(res('g', 'clean'));
  p.feed(use('r', 'Bash', { command: 'gh pr create --fill' }));
  const r = p.feed(res('r', 'https://github.com/o/r/pull/42'));
  p.feed(use('c', 'Bash', { command: 'ls' }));
  const c = p.feed(res('c', 'a', true));
  assert.equal(g[0]!.kind, 'git');
  assert.equal(r[0]!.kind, 'pr');
  assert.equal(r[0]!.result?.pr, 42);
  assert.equal(c[0]!.kind, 'command');
  assert.equal(c[0]!.result?.exitCode, 1);
});

test('assistant text is a message; a malformed line is skipped and counted, never fatal', () => {
  const p = new JobEventParser(() => 't');
  const out = p.feed(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }));
  assert.equal(out[0]!.kind, 'message');
  assert.deepEqual(p.feed('{not json'), []);
  assert.deepEqual(p.feed(JSON.stringify({ type: 'unknown' })), []);
  assert.equal(p.skipped, 1);
});

test('a tool call with no result by the end becomes an error action', () => {
  const p = new JobEventParser(() => 't');
  p.feed(use('x', 'Read', { file_path: 'a' }));
  const out = p.finish();
  assert.equal(out[0]!.kind, 'error');
});

test('claude and claude-sdk parse; the other runners keep raw output with the reason', () => {
  const line = use('a', 'Read', { file_path: 'a' });
  const lines = [line, res('a', 'x')];
  assert.equal(parseRunnerEvents('claude', lines).events.length, 1);
  assert.equal(parseRunnerEvents('claude-sdk', lines).events.length, 1);
  for (const agent of ['codex', 'antigravity', 'opencode-local']) {
    const r = parseRunnerEvents(agent, lines);
    assert.deepEqual(r.events, []);
    assert.equal(r.reason, 'actions not parsed for this runner');
  }
});

test('stored events are bounded: the oldest fold into an "N earlier actions" marker', () => {
  const store = new JobEvents({ maxCount: 3, maxBytes: 100_000 });
  const p = new JobEventParser(() => 't');
  for (let i = 0; i < 5; i++) {
    p.feed(use(`i${i}`, 'Read', { file_path: `f${i}` }));
    for (const e of p.feed(res(`i${i}`, 'x'))) store.add(e);
  }
  const view = store.read();
  assert.equal(view.earlier, 2);
  assert.equal(view.events.length, 3);
  assert.equal(view.marker, '2 earlier actions');
  const bytes = new JobEvents({ maxCount: 100, maxBytes: 300 });
  for (let i = 0; i < 10; i++) bytes.add({ kind: 'command', title: 'x'.repeat(60), start: 't', foldKey: `k${i}` });
  assert.ok(bytes.read().earlier > 0);
});

test('a secret in a command and in a tool result is redacted before it is stored', () => {
  const secret = 'sk-ant-abcdefghijklmnopqrstuvwx';
  const store = new JobEvents();
  const p = new JobEventParser(() => 't');
  p.feed(use('s', 'Bash', { command: `curl -H "x: Bearer ${secret}" https://example.test` }));
  for (const e of p.feed(res('s', `API_KEY=${secret}\nok`))) store.add(e);
  assert.ok(!JSON.stringify(store.read()).includes(secret));
});

test('B-550-T02: a secret cut by the shown tail or diff is hidden all the same', () => {
  const secret = 'inventedINVENTED0123456789';
  const key = `-----BEGIN PRIVATE KEY-----\n${`${secret}\n`.repeat(60)}-----END PRIVATE KEY-----\nend\n`;
  const shown = (name: string, input: Record<string, unknown>, output: string) => {
    const events = new JobEvents();
    const parser = new JobEventParser();
    for (const line of [use('b1', name, input), res('b1', output)]) for (const e of parser.feed(line)) events.add(e);
    return JSON.stringify(events.read());
  };
  assert.doesNotMatch(shown('Bash', { command: 'print it' }, key), /INVENTED/);
  for (let n = 0; n < 30; n++) {
    const pad = 'x '.repeat(5000);
    assert.doesNotMatch(shown('Bash', { command: 'print it' }, `${pad}ghp_${secret}${' '.repeat(1000 - n)}`), /\d789/);
    const edit = { file_path: 'a', old_string: `${'x'.repeat(1000 - 8 - n)} ghp_${secret}`, new_string: '' };
    assert.doesNotMatch(shown('Edit', edit, 'ok'), /ghp_inv/);
    const said = new JobEvents();
    const text = `${'x'.repeat(192 - n)} ghp_${secret}`;
    const message = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    for (const e of new JobEventParser().feed(message)) said.add(e);
    assert.doesNotMatch(JSON.stringify(said.read()), /ghp_inv/);
  }
});

test('F-216-T03: the tokens claude reports are counted once a message, however many blocks it comes in', () => {
  const p = new JobEventParser(() => 't');
  assert.equal(p.tokens, 0);
  const said = (id: string, usage: unknown) =>
    p.feedMessage({ type: 'assistant', message: { id, usage, content: [{ type: 'text', text: 'x' }] } });
  const first = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 5 };
  said('m1', first);
  said('m1', { ...first, output_tokens: 40 });
  assert.equal(p.tokens, 1250);
  said('m2', { input_tokens: 7, output_tokens: 3 });
  said('m3', undefined);
  said('m4', { input_tokens: 'many', output_tokens: -4 });
  assert.equal(p.tokens, 1260);
});

test('F-216-T03: a search carries where it looked and how many files it found, when claude says so', () => {
  const p = new JobEventParser(() => 't');
  p.feedMessage({ type: 'system', cwd: '/job/folder' });
  let n = 0;
  const search = (name: string, input: Record<string, string>, output: string) => {
    const id = `s${++n}`;
    p.feedMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const content = [{ type: 'tool_result', tool_use_id: id, content: output }];
    const [event] = p.feedMessage({ type: 'user', message: { content } });
    return [event!.title, event!.details?.files, event!.result];
  };
  const five = 'Found 5 files\nsrc/a.ts\nsrc/b.ts';
  assert.deepEqual(search('Grep', { pattern: 'dueDay', path: '/job/folder/src' }, five), [
    'Grep dueDay',
    ['src'],
    { files: 5 },
  ]);
  const counted = 'src/a.ts:2\n\nFound 12 total occurrences across 3 files.';
  assert.deepEqual(search('Grep', { pattern: 'x', path: '/job/folder', glob: '*.ts' }, counted), [
    'Grep x',
    ['*.ts'],
    { files: 3 },
  ]);
  assert.deepEqual(search('Grep', { pattern: 'x' }, 'No files found'), ['Grep x', undefined, { files: 0 }]);
  // The words in a file that a search shows are not the count.
  for (const shown of ['a.ts:1: Found 9 files', 'a line\nNo files found\nanother', 'a line\nFound 9 files\nanother'])
    assert.deepEqual(search('Grep', { pattern: 'x' }, shown), ['Grep x', undefined, undefined]);
});
