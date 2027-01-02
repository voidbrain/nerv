// F-192-T04: one reader's run. Real git lays the change out and a script stands in for the claude program, so what is
// tested is what the reader is given, what it cannot do, and that every other end than a whole answer is no verdict.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { layOut, NoVerdict, question, readAnswer, readerArgs, review, type ReviewTask } from '../src/review-run.ts';
import { jobCommandVerdict } from '../src/job-commands.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-review-test-')));
after(() => rmSync(root, { recursive: true, force: true }));
const skip = process.platform === 'win32' ? 'the reader does not run on Windows' : false;

const repo = join(root, 'alpha');
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();
mkdirSync(repo);
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'a.txt'), 'one\n');
writeFileSync(join(repo, '.gitattributes'), 'hidden.txt export-ignore\n');
git('add', '.');
git('commit', '-qm', 'first');
const from = git('rev-parse', 'HEAD');
writeFileSync(join(repo, 'a.txt'), 'two\n');
writeFileSync(join(repo, 'hidden.txt'), 'seen\n');
symlinkSync('/etc/hosts', join(repo, 'link'));
git('add', '.');
git('commit', '-qm', 'second');
const head = git('rev-parse', 'HEAD');
const task: ReviewTask = {
  repo: 'alpha',
  pr: 1,
  title: 'A "change"',
  class: 'design',
  head,
  from,
  model: 'claude-opus-5-5',
};

const folder = (name: string) => {
  const at = join(root, name);
  mkdirSync(at);
  return at;
};

describe('what the reader is given', { skip }, () => {
  it('the files at the commit and the diff: no link, no Git folder, and nothing an attribute could hide', async () => {
    const at = folder('laid');
    assert.deepEqual(await layOut(repo, task, at), { changed: ['a.txt', 'hidden.txt', 'link'], open: [], removed: [] });
    assert.deepEqual(readdirSync(at).sort(), ['change.diff', 'files']);
    assert.deepEqual(readdirSync(join(at, 'files')).sort(), ['.gitattributes', 'a.txt', 'hidden.txt', 'link']);
    assert.ok(!lstatSync(join(at, 'files', 'link')).isSymbolicLink());
    assert.equal(readFileSync(join(at, 'files', 'link'), 'utf8'), '/etc/hosts');
    assert.match(readFileSync(join(at, 'change.diff'), 'utf8'), /hidden\.txt/);
    assert.equal(git('status', '--porcelain'), '', 'the checkout is as it was');
  });

  // Hobo, 2026-12-29: parts taken from Bricks without their theme; every check was green and the page was wrong.
  it('a change to what is drawn is also read for its look; no other is', () => {
    for (const file of ['src/styles.scss', 'web/src/app/board.ts', 'src/index.html', 'projects/a/src/lib/part.ts'])
      assert.match(question(task, ['README.md', file]), /theme.*Bricks.*style guide/s, file);
    assert.match(
      question({ ...task, class: 'security' }, ['web/src/app/sign-in.ts']),
      /checks that can be passed by.*theme/s,
    );
    for (const file of ['src/store.ts', 'test/board.browser.mjs', 'web/src/app/board.spec.ts', 'docs/a.html'])
      assert.doesNotMatch(question(task, [file]), /theme/, file);
  });

  it('three tools that read, and nothing of the owner’s settings', () => {
    const args = readerArgs(folder('args'), 'claude-opus-5-5');
    for (const arg of [
      '--tools=Read,Glob,Grep',
      '--setting-sources=',
      '--strict-mcp-config',
      '--permission-prompts=none',
    ])
      assert.ok(args.includes(arg), arg);
    assert.ok(args.includes('--model=claude-opus-5-5'));
  });

  it('B-472: a coding job has no way to write on a pull request, its own or another', () => {
    const at = folder('job');
    for (const command of [
      "gh pr comment 1 --body 'Review verdict: APPROVE'",
      'gh pr review 1 --approve',
      'gh api repos/voidbrain/alpha/issues/1/comments',
      'curl https://api.github.com',
    ])
      assert.equal(jobCommandVerdict(command, at).ok, false, command);
  });
});

describe('what the reader answers', { skip }, () => {
  const stub = join(root, 'claude');
  const answers = (script: string) => {
    writeFileSync(
      stub,
      `#!/usr/bin/env node\nlet asked = '';\nprocess.stdin.on('data', (d) => (asked += d)).on('end', () => {\n${script}\n});\n`,
    );
    chmodSync(stub, 0o755);
  };
  const env = { ...process.env, NERV_TEST_CLAUDE: stub };
  const run = (limitMs = 20_000, signal = new AbortController().signal) => review(repo, task, { signal, limitMs, env });
  const say = (answer: unknown, more = '') =>
    `console.log(JSON.stringify({ type: 'result', result: 'x', usage: { input_tokens: 10, output_tokens: 5 }, structured_output: ${JSON.stringify(answer)}${more} }));`;
  const none = (why: RegExp) => (e: unknown) => e instanceof NoVerdict && why.test(e.message);

  it('a whole answer is a verdict with its tokens, and the folder is gone', async () => {
    const seen = join(root, 'seen');
    answers(
      `require('node:fs').writeFileSync(${JSON.stringify(seen)}, process.cwd() + '\\n' + asked + '\\n' + (process.env.GH_TOKEN ?? 'no token'));${say({ head, verdict: 'APPROVE', findings: [] })}`,
    );
    process.env.GH_TOKEN = 'neutral';
    const v = await run().finally(() => delete process.env.GH_TOKEN);
    assert.deepEqual([v.verdict, v.tokens], ['APPROVE', 15]);
    const [at, asked, token] = readFileSync(seen, 'utf8').split('\n');
    assert.ok(!existsSync(at!));
    assert.ok(asked!.includes(head));
    assert.equal(token, 'no token');
  });

  for (const [what, script, why] of [
    ['another commit', say({ head: from, verdict: 'APPROVE', findings: [] }), /no verdict for this commit/],
    ['no verdict', say(null), /no verdict/],
    ['words alone', "console.log('APPROVE');", /gave no answer/],
    ['nothing', '', /gave no answer/],
    ['an error', say({ head, verdict: 'APPROVE', findings: [] }, ', is_error: true'), /the reader stopped/],
    ['a bad end', `${say({ head, verdict: 'APPROVE', findings: [] })} process.exitCode = 3;`, /ended with code 3/],
  ] as const)
    it(`${what} is no verdict`, async () => {
      answers(script);
      await assert.rejects(run(), none(why));
    });

  it('one that hangs is stopped at its limit, with what it started', async () => {
    answers('setInterval(() => {}, 1000);');
    const began = Date.now();
    await assert.rejects(run(300), none(/was not done/));
    assert.ok(Date.now() - began < 10_000);
  });

  it('the pictures it opens are not counted as words; words without end are stopped', async () => {
    const pictures = (n: number) => `const img = 'A'.repeat(174000);
      for (let i = 0; i < ${n}; i++) console.log(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result',
        tool_use_id: 't' + i, content: [{ type: 'image', source: { type: 'base64', data: img } }] }] },
        tool_use_result: { type: 'image', file: { base64: img } } }));`;
    answers(pictures(60) + say({ head, verdict: 'APPROVE', findings: [] }));
    assert.equal((await run()).verdict, 'APPROVE');
    answers(
      "for (let i = 0; i < 90; i++) console.log(JSON.stringify({ type: 'user', text: 'no end '.repeat(15000) }));",
    );
    await assert.rejects(run(), none(/wrote too much/));
    answers("process.stdout.write('x'.repeat(70 * 1024 * 1024));");
    await assert.rejects(run(), none(/wrote too much/), 'one line without an end too');
  });

  it('no claude program: no verdict', async () => {
    await assert.rejects(
      review(repo, task, { signal: new AbortController().signal, limitMs: 1000, env: { PATH: '' } }),
      none(/not on this computer/),
    );
  });

  it('a yes with a finding that must be mended is a no; a no that names nothing is asked again', () => {
    const finding = { where: 'a.txt:1', what: 'Wrong.', blocking: true, security: false };
    assert.equal(readAnswer({ head, verdict: 'APPROVE', findings: [finding] }, head)!.verdict, 'CHANGES');
    assert.equal(readAnswer({ head, verdict: 'CHANGES', findings: [] }, head), null);
    assert.equal(readAnswer({ head, verdict: 'approve', findings: [] }, head), null);
    assert.equal(readAnswer({ head, verdict: 'APPROVE', findings: [{ where: 'a' }] }, head), null);
  });

  it('a reader may ask for the whole change and say why; an empty or other ask is none', () => {
    const base = { head, verdict: 'APPROVE', findings: [] };
    assert.equal(
      readAnswer({ ...base, whole: 'The caller is outside the difference.' }, head)!.whole,
      'The caller is outside the difference.',
    );
    assert.equal(readAnswer({ ...base, whole: '  ' }, head)!.whole, undefined);
    assert.equal(readAnswer({ ...base, whole: 7 }, head)!.whole, undefined);
    assert.equal(readAnswer(base, head)!.whole, undefined);
  });
});
