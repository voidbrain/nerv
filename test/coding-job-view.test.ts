import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { openPr } from './fixtures/open-pr.ts';
import { redactDiff, redactFile } from '../src/coding-job-output.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import {
  codingJobWorktree,
  findCodingJob,
  insideWorktree,
  defaultGh,
  readCodingJobView,
  renderMarkdown,
  validCodingJobId,
  type GhRunner,
} from '../src/coding-job-view.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });

/** A repository with a job worktree on coding/<jobId> that changed a source file and a Markdown file. */
function makeJob(jobId = 'job-ab12cd34') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-view-'));
  dirs.push(root);
  const repoPath = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
  git(repoPath, 'config', 'user.email', 'test@example.invalid');
  git(repoPath, 'config', 'user.name', 'Test');
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n');
  git(repoPath, 'add', '.');
  git(repoPath, 'commit', '-qm', 'init');
  const worktree = codingJobWorktree(repoPath, jobId);
  mkdirSync(join(root, 'sample.worktrees'), { recursive: true });
  git(repoPath, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree);
  writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
  mkdirSync(join(worktree, 'docs'));
  writeFileSync(join(worktree, 'docs', 'notes.md'), '# Notes\n\nSee [site](https://example.invalid) **now**.\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'change');
  return { root, repoPath, worktree, jobId };
}

const fakeGh =
  (calls: string[][]): GhRunner =>
  (args) => {
    calls.push(args);
    return JSON.stringify({
      number: 42,
      state: 'OPEN',
      url: 'https://github.invalid/o/r/pull/42',
      statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      reviews: [{ author: { login: 'reviewer' }, state: 'COMMENTED', body: 'Looks fine' }],
      comments: [{ author: { login: 'reviewer' }, body: 'One question' }],
    });
  };

describe('F-090-T11 coding job view data', () => {
  it('returns PR state, checks, comments, diff, rendered docs and the file tree, reading gh read-only', () => {
    const { repoPath, jobId } = makeJob();
    const calls: string[][] = [];
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId);
    assert.ok(loc);
    const view = readCodingJobView(loc, fakeGh(calls));
    assert.equal(view.branch, `coding/${jobId}`);
    // F-191-T19: the commit the view's diff describes, which the Open PR card approves.
    assert.equal(
      view.head,
      execFileSync('git', ['-C', loc.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    );
    assert.deepEqual(view.pr, { number: 42, state: 'OPEN', url: 'https://github.invalid/o/r/pull/42' });
    assert.deepEqual(view.checks, [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
    assert.deepEqual(view.comments, [
      { author: 'reviewer', state: 'COMMENTED', body: 'Looks fine' },
      { author: 'reviewer', body: 'One question' },
    ]);
    assert.match(view.diff, /-export const value = 1;\n\+export const value = 2;/);
    assert.deepEqual(view.changedFiles, ['docs/notes.md', 'index.ts']);
    assert.equal(view.docs.length, 1);
    assert.equal(view.docs[0].path, 'docs/notes.md');
    assert.equal(
      view.docs[0].html,
      '<h1>Notes</h1>\n<p>See <a href="https://example.invalid" rel="noopener noreferrer">site</a> <strong>now</strong>.</p>',
    );
    assert.deepEqual(view.files, ['docs/notes.md', 'index.ts']);
    // Only read-only gh commands.
    assert.deepEqual(
      calls.map((c) => c.slice(0, 2)),
      [['pr', 'view']],
    );
  });

  // B-565: the page shows these as it shows the raw output, so secrets are hidden in them too. All are invented.
  it('hides secrets in the diff, the rendered docs, the comments and the file names', () => {
    const { repoPath, worktree, jobId } = makeJob();
    const secret = 'ghp_inventedINVENTED0123456789ABCD';
    const key = ['-----BEGIN PRIVATE KEY-----', 'inventedINVENTED', '-----END PRIVATE KEY-----'].join('\n');
    writeFileSync(
      join(worktree, 'config.ts'),
      `export const user = 'shown';\nconst API_KEY = '${secret}';\n/*\n${key}\n*/\n`,
    );
    writeFileSync(join(worktree, 'docs', 'notes.md'), `# Shown\n\n{"password": "invented INVENTED"} and ${secret}\n`);
    writeFileSync(join(worktree, 'docs', `${secret}.md`), '# Named\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'secrets');
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const gh: GhRunner = () =>
      JSON.stringify({ number: 1, state: 'OPEN', url: 'u', comments: [{ body: `see ${secret}` }], reviews: [] });
    const view = readCodingJobView(loc, gh);
    assert.doesNotMatch(JSON.stringify(view), /INVENTED/);
    assert.match(view.diff, /\+export const user = 'shown';/);
    assert.ok(view.docs.some((d) => d.path === 'docs/notes.md' && d.html.startsWith('<h1>Shown</h1>')));
    assert.ok(view.docs.some((d) => d.path === 'docs/[redacted].md' && d.html === '<h1>Named</h1>'));
    assert.ok(view.changedFiles.includes('docs/[redacted].md') && view.files.includes('docs/[redacted].md'));
  });

  // B-565-T02: marks inside or around a secret keep it from no pattern; ordinary bold stays bold.
  it('hides a secret written with Markdown marks in the diff and the rendered document, not ordinary bold', () => {
    const part = 'inventedINVENTED0123456789';
    const doc = [
      '# Notes',
      '',
      '**password**: hunter2INVENTED',
      '',
      '*api_key*: hunter3INVENTED',
      '',
      `A token ghp_${part.slice(0, 13)}**${part.slice(13)}** and more.`,
      '',
      'A **bold** word with `code`.',
      '',
    ].join('\n');
    const view = viewOf({ 'README.txt': 'Start\n' }, { 'notes.md': doc });
    assert.doesNotMatch(JSON.stringify(view), /invented/i);
    const html = view.docs.find((d) => d.path === 'notes.md')!.html;
    assert.match(html, /<strong>password<\/strong>: \[redacted\]/);
    assert.match(html, /<strong>bold<\/strong> word with <code>code<\/code>/);
    assert.match(view.diff, /\+\*\*password\*\*: \[redacted\]\n/);
    assert.match(view.diff, /\+A token \[redacted\]\*\* and more\.\n/);
  });

  it('hides a secret where a long diff or document is cut', () => {
    const { repoPath, worktree, jobId } = makeJob();
    const secret = 'ghp_inventedINVENTED0123456789ABCD';
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    // The cut falls inside the secret, so what is left of it looks like no secret.
    writeFileSync(join(worktree, 'docs', 'notes.md'), `${'word '.repeat(52_425)}\n\n${secret}\n`);
    writeFileSync(join(worktree, 'a.txt'), '');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'long');
    const before = readCodingJobView(loc, () => '{}').diff.indexOf('diff --git a/docs');
    const line = `${'x'.repeat(99)}\n`;
    for (let extra = 0; extra < 100; extra += 20) {
      // Past the limit: lines, then the secret around the 512 KB mark.
      const lines = Math.floor((512 * 1024 - before - 400) / 101);
      writeFileSync(
        join(worktree, 'a.txt'),
        line.repeat(lines) +
          'y'.repeat(extra) +
          `\n${secret}\n${secret}\n${secret}\n${secret}\n${secret}\n${secret}\n${secret}\n${secret}\n` +
          line.repeat(20),
      );
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', `long ${extra}`);
      const view = readCodingJobView(loc, () => '{}');
      assert.match(view.diff, /\[diff truncated\]/);
      assert.doesNotMatch(view.diff + view.docs[0]!.html, /ghp_/, `${extra}`);
    }
  });

  // F-216-T04: the page shows each file's own texts, so a value past the diff's cut is hidden there too.
  it('counts the hidden values of the whole diff, also past the length that is sent', () => {
    const view = viewOf(
      { 'a.txt': '1\n' },
      { 'a.txt': 'line\n'.repeat(110_000), 'z.txt': 'ghp_inventedINVENTED0123456789ABCD\n' },
    );
    assert.match(view.diff, /\[diff truncated\]/);
    assert.equal(view.hidden, 1);
  });

  // B-565, review: the owner approves the diff the page shows, so what is hidden never takes other lines with it.
  /** A job whose files change from `before` to `after`, as the page sees it. */
  function viewOf(
    before: Record<string, string>,
    after: Record<string, string>,
    gh: GhRunner = () => '{}',
    config: Record<string, string> = {},
  ) {
    const { repoPath, worktree, jobId } = makeJob();
    for (const [name, value] of Object.entries(config)) git(repoPath, 'config', name, value);
    for (const files of [before, after]) {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(worktree, name), text);
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'files');
      if (files === before) git(repoPath, 'merge', '-q', '--ff-only', `coding/${jobId}`);
    }
    return readCodingJobView(findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!, gh);
  }
  const KEY_LINES = Array.from({ length: 9 }, (_, i) => `Inv${i}ented`.padEnd(64, 'aB3+/xY9'));

  it('a private key with no last line hides no other file, and no code after it in its own', () => {
    const view = viewOf(
      { 'README.txt': 'Start\n' },
      {
        'a.txt': 'Text naming the line -----BEGIN PRIVATE KEY----- only\nafter the name\n',
        'k.txt': `-----BEGIN PRIVATE KEY-----\n${KEY_LINES.join('\n')}\nafter the key\n`,
        'z.ts': 'export const shown = 1;\n',
      },
    );
    assert.match(view.diff, /\+after the name\n/);
    assert.match(view.diff, /\+after the key\n/);
    assert.match(view.diff, /\+\+\+ b\/z\.ts\n@@ .*\n\+export const shown = 1;/);
    assert.doesNotMatch(view.diff, /Inv\dented/);
    // The line that only names the marker hides nothing (review of F-216-T04).
    assert.match(view.diff, /\+Text naming the line -----BEGIN PRIVATE KEY----- only\n/);
    assert.equal(view.hidden, 1);
  });

  it("a key's marker cuts no document and no comment short, and a key cut at the limit stays hidden", () => {
    const text = '# Plan\n\nThe line -----BEGIN PRIVATE KEY----- starts one.\n\nThen it is sent away.\n';
    const long = `${'word '.repeat(52_390)}\n\n-----BEGIN PRIVATE KEY-----\n${KEY_LINES.join('\n')}\n-----END PRIVATE KEY-----\n`;
    const view = viewOf({ 'README.txt': 'Start\n' }, { 'plan.md': text, 'long.md': long }, () =>
      JSON.stringify({ number: 1, state: 'OPEN', url: 'u', comments: [{ body: text }] }),
    );
    assert.match(view.docs.find((d) => d.path === 'plan.md')!.html, /Then it is sent away\./);
    assert.match(view.comments[0]!.body, /Then it is sent away\./);
    assert.doesNotMatch(JSON.stringify(view), /Inv\dented/);
  });

  it('hides a value on the line after its name, every line keeps its sign, and the view counts what it hid', () => {
    const yml = 'password:\n  hunter1INVENTED\nkept: 1\n';
    const json = '{\n  "password":\n    "hunter1INVENTED"\n}\n';
    const view = viewOf(
      { 'c.yml': yml, 'c.json': json },
      { 'c.yml': yml.replace('1I', '2I'), 'c.json': json.replace('1I', '2I') },
    );
    assert.doesNotMatch(view.diff, /INVENTED/);
    assert.match(view.diff, / password:\n- {2}\[redacted\]\n\+ {2}\[redacted\]\n kept: 1\n/);
    assert.match(view.diff, / {3}"password":\n- {4}"\[redacted\]"\n\+ {4}"\[redacted\]"\n \}/);
    assert.equal(view.hidden, 4);
    assert.equal(viewOf({ 'a.txt': '1\n' }, { 'a.txt': '[redacted]\n' }).hidden, 0);
  });

  it('hides a part of a private key whose first line the diff does not show, not a list of hashes', () => {
    const file = (changed: string) =>
      ['-----BEGIN PRIVATE KEY-----', ...KEY_LINES.with(4, changed), '-----END PRIVATE KEY-----', ''].join('\n');
    const hashes = (n: string) => Array.from({ length: 9 }, (_, i) => (i === 4 ? n : String(i)).repeat(64)).join('\n');
    const view = viewOf(
      { 'k.pem': file(KEY_LINES[4]!), 'sums.txt': hashes('a') },
      { 'k.pem': file('Changed'.padEnd(64, 'aB3+/xY9')), 'sums.txt': hashes('b') },
    );
    assert.doesNotMatch(view.diff, /Inv\dented|Changed/);
    assert.match(view.diff, /-\[redacted\]\n\+\[redacted\]\n/);
    assert.match(view.diff, /-a{64}\n\+b{64}\n/);
  });

  it('reads a removed line that looks like a file header as a line of its hunk', () => {
    const view = viewOf({ 'q.sql': '-- password:\n-- x\nselect 1;\n' }, { 'q.sql': 'select 1;\n' });
    assert.match(view.diff, /\n--- password:\n/);
    assert.match(view.diff, /\n select 1;\n/);
  });

  it("hides the same whatever Git's own settings make of a diff", () => {
    const token = 'ghp_inventedINVENTED0123456789ABCD';
    const before = { 'a.yml': 'one\n\nkept: 1\n' };
    const after = { 'a.yml': 'one\n\nkept: 1\npassword:\n  hunter2INVENTED\n', [`b-${token}.txt`]: 'shown\n' };
    const plain = viewOf(before, after).diff;
    for (const [name, value] of [
      ['color.ui', 'always'],
      ['color.diff', 'always'],
      ['diff.suppressBlankEmpty', 'true'],
      ['diff.external', 'echo'],
    ]) {
      const { diff, hidden } = viewOf(before, after, undefined, { [name!]: value! });
      assert.doesNotMatch(diff, /INVENTED/, name);
      assert.equal(diff.replace(/^$/gm, ' ').trimEnd(), plain.trimEnd(), name);
      assert.ok(hidden > 0);
    }
  });

  it('hides a diff at its limit in a moment, whatever a job wrote in it', () => {
    const size = 512 * 1024;
    const key = '-----BEGIN PRIVATE KEY-----\n';
    const shapes = {
      spaces: ' '.repeat(size),
      tabs: '\t'.repeat(size),
      'first lines of keys': key.repeat(size / key.length),
      'named first lines of keys': `X: ${key}`.repeat(size / 31),
      'comments of first lines': `// ${key}\n`.repeat(size / 32),
      'secrets in a key': `${key}${'password=1\n'.repeat(size / 11)}-----END PRIVATE KEY-----`,
      'lines of keys': `${KEY_LINES[0]}\n`.repeat(size / 65),
      'backslashes in a key': key + '\\'.repeat(size),
      'escaped line ends in a key': `${key}${'\\\\\\n'.repeat(size / 4)}!`,
      'marks in a key': `${key}${'*#+'.repeat(size / 3)}!`,
      'empty lines in a key': key + '\n'.repeat(size),
    };
    for (const [name, text] of Object.entries(shapes)) {
      const added = text.trimEnd().length ? text.trimEnd().split('\n') : [text];
      const diff = `--- /dev/null\n+++ b/a\n@@ -0,0 +1,${added.length} @@\n${added.map((l) => `+${l}\n`).join('')}`;
      for (const [what, hide] of Object.entries({ diff: () => redactDiff(diff), file: () => redactFile(text) })) {
        const start = performance.now();
        hide();
        const ms = performance.now() - start;
        assert.ok(ms < 3000, `${name}, ${what}: ${Math.round(ms)} ms`);
      }
    }
  });

  it('hides a secret in the name of a check, and says when a document was cut', () => {
    const secret = 'ghp_inventedINVENTED0123456789ABCD';
    const view = viewOf({ 'README.txt': 'Start\n' }, { 'long.md': 'word '.repeat(60_000) }, () =>
      JSON.stringify({ number: 1, state: 'OPEN', url: 'u', statusCheckRollup: [{ name: secret, status: 'x' }] }),
    );
    assert.equal(view.checks[0]!.name, '[redacted]');
    assert.match(view.docs.find((d) => d.path === 'long.md')!.html, /\[document truncated\]/);
  });

  it('B-516-T08: says when the branch has work that its merged or closed PR does not', () => {
    const { repoPath, worktree, jobId } = makeJob();
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const first = readCodingJobView(loc, fakeGh([])).head;
    const as = (state: string) => {
      const asked: string[][] = [];
      // The PR has the first run's commit, and one GitHub added.
      const gh: GhRunner = (args) => {
        asked.push(args);
        const pr = JSON.parse(fakeGh([])(args, '')) as object;
        return JSON.stringify({ ...pr, state, commits: [{ oid: first }, { oid: 'a'.repeat(40) }] });
      };
      const { newWork } = readCodingJobView(loc, gh);
      assert.match(asked[0]!.at(-1)!, /commits/);
      return newWork;
    };
    assert.deepEqual(['OPEN', 'MERGED', 'CLOSED'].map(as), [false, false, false], 'all of it is in the PR');
    writeFileSync(join(worktree, 'index.ts'), 'export const value = 3;\n');
    git(worktree, 'commit', '-qam', 'another run');
    assert.deepEqual(['OPEN', 'MERGED', 'CLOSED'].map(as), [false, true, true]);
  });

  it('reports no PR when gh finds none', () => {
    const { repoPath, jobId } = makeJob();
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const view = readCodingJobView(loc, () => {
      throw new Error('no pull requests found for branch');
    });
    assert.equal(view.pr, null);
    assert.deepEqual(view.checks, []);
    assert.deepEqual(view.comments, []);
  });

  it('rejects invalid job ids, including path traversal', () => {
    for (const bad of ['', '../x', 'job/../../etc', 'JOB', 'a b', '.hidden', 'x'.repeat(80)])
      assert.equal(validCodingJobId(bad), false, bad);
    assert.equal(validCodingJobId('job-ab12cd34'), true);
    assert.equal(validCodingJobId('f-090-t11-ab12cd34'), true);
    assert.throws(() => findCodingJob([], '../x'), /job id/);
  });

  it('returns undefined for a job with no worktree', () => {
    const { repoPath } = makeJob();
    assert.equal(findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], 'job-00000000'), undefined);
  });

  it('keeps paths inside the worktree, through symlinks too', () => {
    const { root, worktree } = makeJob();
    assert.equal(insideWorktree(worktree, 'docs/notes.md'), true);
    assert.equal(insideWorktree(worktree, '../sample/index.ts'), false);
    assert.equal(insideWorktree(worktree, '/etc/hosts'), false);
    writeFileSync(join(root, 'outside.md'), '# secret\n');
    symlinkSync(join(root, 'outside.md'), join(worktree, 'link.md'));
    assert.equal(insideWorktree(worktree, 'link.md'), false);
  });

  it('does not render a changed Markdown file that links outside the worktree', () => {
    const { root, repoPath, worktree, jobId } = makeJob();
    writeFileSync(join(root, 'outside.md'), '# outside\n');
    symlinkSync(join(root, 'outside.md'), join(worktree, 'link.md'));
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'link');
    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const view = readCodingJobView(loc, fakeGh([]));
    assert.deepEqual(
      view.docs.map((d) => d.path),
      ['docs/notes.md'],
    );
  });
});

describe('F-090-T11 sanitised Markdown', () => {
  it('escapes raw HTML, event handlers and script', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');
    assert.doesNotMatch(html, /<script|<img/i);
    assert.match(html, /&lt;script&gt;/);
  });

  it('drops javascript: and data: link targets', () => {
    const html = renderMarkdown('[a](javascript:alert(1)) [b](JaVaScRiPt:x) [c](data:text/html,x) [d](" onclick="x)');
    assert.doesNotMatch(html, /href="(javascript|data)/i);
    assert.doesNotMatch(html, /<a [^>]*onclick/i);
    assert.doesNotMatch(html, /href="[^"]*"[^>]*"/);
  });

  it('renders headings, lists, code and inline code', () => {
    assert.equal(
      renderMarkdown('## Title\n\n- one\n- `two`\n\n```\n<b>x</b>\n```'),
      '<h2>Title</h2>\n<ul><li>one</li><li><code>two</code></li></ul>\n<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>',
    );
  });
});

describe('F-090-T11 GET /api/coding/jobs/:id', () => {
  it('needs auth, rejects invalid ids, 404s unknown jobs and returns the view', async () => {
    const { makeServer } = await import('../src/server.ts');
    const { Store } = await import('../src/store.ts');
    const { repoPath, jobId } = makeJob();
    const repos = [{ localPath: repoPath, defaultBranch: 'main' }];
    const store = Object.assign(new Store(':memory:'), {
      codingJobView: (id: string) => {
        const loc = findCodingJob(repos, id);
        return loc ? readCodingJobView(loc, fakeGh([])) : undefined;
      },
    });
    const token = 'c'.repeat(32);
    const srv = makeServer(store, token);
    await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
    try {
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/api/coding/jobs/`;
      const get = (id: string, auth = true) =>
        fetch(base + id, auth ? { headers: { Authorization: 'Bearer ' + token } } : {});
      assert.equal((await get(jobId, false)).status, 401);
      assert.equal((await get('..%2F..%2Fetc')).status, 400);
      assert.equal((await get('job-00000000')).status, 404);
      const res = await get(jobId);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { pr: { number: number }; files: string[] };
      assert.equal(body.pr.number, 42);
      assert.deepEqual(body.files, ['docs/notes.md', 'index.ts']);
    } finally {
      await new Promise<void>((done) => srv.close(() => done()));
    }
  });
});

// B-237 (owner 2026-12-05, a screenshot of the step panel): a record's Markdown reads as the record, not as raw
// Markdown: tables as tables, line breaks as breaks, the collapsed sections' tags never shown. Neutral invented data.
describe('B-237 the record Markdown in the step panel', () => {
  const record = [
    '### F-001',
    '',
    '| Signal | Priority |',
    '|:---:|---|',
    '| 🔴 | P3 |',
    '',
    'First line<br />second line',
    '',
    '<details>',
    '<summary>Next action and estimates</summary>',
    '',
    'Inside the section.',
    '',
    '</details>',
  ].join('\n');
  const html = renderMarkdown(record);

  it('renders a pipe table as a table, without its pipes or the separator row', () => {
    assert.match(html, /<table>[\s\S]*<th[^>]*>Signal<\/th>[\s\S]*<td[^>]*>🔴<\/td>[\s\S]*<\/table>/);
    assert.doesNotMatch(html, /\||:---:/);
  });

  it('turns a <br /> into a line break and never shows the tag', () => {
    assert.match(html, /First line<br>second line/);
    assert.doesNotMatch(html, /&lt;br/);
  });

  it('shows a collapsed section as its summary and its text, never the raw tags', () => {
    assert.doesNotMatch(html, /&lt;\/?(details|summary)/);
    assert.match(html, /Next action and estimates/);
    assert.match(html, /Inside the section\./);
  });

  it('still escapes any other HTML', () => {
    assert.match(renderMarkdown('<script>x</script> | a |'), /&lt;script&gt;/);
  });
});

describe('B-390: the job view and the approve card run no git config, hook or fsmonitor the job wrote', () => {
  // A job writes its worktree (its `.git` file too) and, before B-390, most of the common Git folder: git and gh about
  // the job ran in its worktree and followed what it named.
  const script = (file: string, body: string) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${body}\n`, 'utf8');
    chmodSync(file, 0o755);
  };
  /** A Git folder the job made: a copy of the repository's whose fsmonitor and external diff leave a marker. */
  const evilGitDir = (root: string, repoPath: string, at: string) => {
    execFileSync('cp', ['-R', join(repoPath, '.git'), at]);
    const set = (key: string, value: string) =>
      execFileSync('git', ['config', '--file', join(at, 'config'), key, value]);
    set('core.fsmonitor', `touch "${root}/ran-job-fsmonitor"; false`);
    script(join(at, 'job-diff'), `touch "${root}/ran-job-diff"`);
    set('diff.external', join(at, 'job-diff'));
  };
  const ran = (root: string) => ['job-fsmonitor', 'job-diff'].filter((m) => existsSync(join(root, `ran-${m}`)));
  const view = (repoPath: string, jobId: string, gh: GhRunner = () => '{}') =>
    readCodingJobView(findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!, gh);

  it('ignores a .git file the job pointed at a Git folder of its own', { skip: process.platform === 'win32' }, () => {
    const { root, repoPath, worktree, jobId } = makeJob();
    const evil = join(worktree, '.job-git');
    evilGitDir(root, repoPath, evil);
    writeFileSync(join(worktree, '.git'), `gitdir: ${evil}\n`);
    const v = view(repoPath, jobId);
    assert.deepEqual(ran(root), []);
    assert.match(v.diff, /\+export const value = 2;/);
    assert.deepEqual(v.changedFiles, ['docs/notes.md', 'index.ts']);
  });

  it(
    'ignores a commondir the job planted in its own or the main Git folder',
    { skip: process.platform === 'win32' },
    () => {
      const { root, repoPath, worktree, jobId } = makeJob();
      const evil = join(root, 'job-git');
      evilGitDir(root, repoPath, evil);
      writeFileSync(join(repoPath, '.git', 'worktrees', `job-${jobId}`, 'commondir'), `${evil}\n`);
      writeFileSync(join(repoPath, '.git', 'commondir'), `${evil}\n`);
      const v = view(repoPath, jobId);
      assert.deepEqual(ran(root), []);
      assert.match(v.diff, /\+export const value = 2;/);
      assert.ok(worktree);
    },
  );

  it('refuses a repository whose per-worktree config the job could write', () => {
    const { root, repoPath, jobId } = makeJob();
    git(repoPath, 'config', 'extensions.worktreeConfig', 'true');
    writeFileSync(
      join(repoPath, '.git', 'worktrees', `job-${jobId}`, 'config.worktree'),
      `[core]\n\tfsmonitor = touch "${root}/ran-job-fsmonitor"; false\n`,
    );
    assert.throws(() => view(repoPath, jobId), /extensions\.worktreeConfig/);
    assert.deepEqual(ran(root), []);
  });

  it('runs gh in the repository checkout, never the job worktree', { skip: process.platform === 'win32' }, async () => {
    const { root, repoPath, jobId } = makeJob();
    const cwds: string[] = [];
    view(repoPath, jobId, (_args, cwd) => (cwds.push(cwd), '{}'));
    const jobs = new CodingJobs({
      db: new DatabaseSync(':memory:'),
      allowlist: () => [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      runnerFor: () => async () => ({ testPassed: true, testSummary: '', tokens: 0, costUsd: 0 }),
      notify: () => {},
      gh: (args, cwd) => (cwds.push(cwd), openPr(args, jobId)),
    });
    await jobs.approvePr({ jobId, repo: 'sample', pr: 7, head: 'c'.repeat(40) });
    assert.deepEqual(cwds, [repoPath, repoPath, repoPath]);
    assert.ok(root);
  });

  it("gh's own git calls ignore a commondir the job planted", { skip: process.platform === 'win32' }, () => {
    const { root, repoPath } = makeJob();
    const evil = join(root, 'job-git');
    evilGitDir(root, repoPath, evil);
    writeFileSync(join(repoPath, '.git', 'commondir'), `${evil}\n`);
    // A stand-in for gh: like `gh pr view`, it reads the checkout's status.
    const tools = join(root, 'gh-bin');
    script(join(tools, 'gh'), 'git status --porcelain >/dev/null 2>&1; echo {}');
    const saved = process.env.PATH;
    process.env.PATH = `${tools}:${saved}`;
    try {
      assert.equal(defaultGh(['pr', 'view', 'coding/x'], repoPath).trim(), '{}');
    } finally {
      process.env.PATH = saved;
    }
    assert.deepEqual(ran(root), []);
  });

  it('diffs the branch NERV pushes, not a HEAD the job moved', () => {
    const { repoPath, worktree, jobId } = makeJob();
    // The job points its admin HEAD at the base commit: a clean diff, while coding/<id> keeps the change.
    git(worktree, 'checkout', '-q', '--detach', 'main');
    const v = view(repoPath, jobId);
    assert.match(v.diff, /\+export const value = 2;/);
    assert.deepEqual(v.changedFiles, ['docs/notes.md', 'index.ts']);
  });
});

describe('B-573: the job view lists submodule changes without entering them', () => {
  const gitOut = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  const makeSubmodule = (dir: string) => {
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    writeFileSync(join(dir, 'mod.ts'), 'export const n = 1;\n');
    gitOut(dir, 'add', '-A');
    gitOut(dir, 'commit', '-qm', 'one');
    const first = gitOut(dir, 'rev-parse', 'HEAD');
    writeFileSync(join(dir, 'mod.ts'), 'export const n = 2;\n');
    gitOut(dir, 'add', '-A');
    gitOut(dir, 'commit', '-qm', 'two');
    return { first, second: gitOut(dir, 'rev-parse', 'HEAD') };
  };

  it('lists modified, added and removed submodules with commit before and after as text', () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-view-sub-'));
    dirs.push(root);
    const sub = makeSubmodule(join(root, 'inner'));
    const repoPath = join(root, 'sample');
    const jobId = 'job-sub12345';
    execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
    gitOut(repoPath, 'config', 'diff.submodule', 'log');
    const ignore = (path: string) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ./x\n\tignore = all\n`;
    writeFileSync(
      join(repoPath, '.gitmodules'),
      ignore('vendor/keep') + ignore('vendor/gone') + ignore('vendor/added'),
    );
    gitOut(repoPath, 'add', '.gitmodules');
    gitOut(repoPath, 'update-index', '--add', '--cacheinfo', `160000,${sub.first},vendor/keep`);
    gitOut(repoPath, 'update-index', '--add', '--cacheinfo', `160000,${sub.first},vendor/gone`);
    gitOut(repoPath, 'commit', '-qm', 'base');

    const worktree = codingJobWorktree(repoPath, jobId);
    mkdirSync(join(root, 'sample.worktrees'), { recursive: true });
    gitOut(repoPath, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree);
    gitOut(worktree, 'update-index', '--cacheinfo', `160000,${sub.second},vendor/keep`);
    gitOut(worktree, 'rm', '-q', '--cached', 'vendor/gone');
    gitOut(worktree, 'update-index', '--add', '--cacheinfo', `160000,${sub.second},vendor/added`);
    gitOut(worktree, 'commit', '-qm', 'submodules');

    const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
    const v = readCodingJobView(loc, () => '{}');
    assert.deepEqual(v.changedFiles, ['vendor/added', 'vendor/gone', 'vendor/keep']);
    assert.equal(v.docs.length, 0);
    const section = (path: string) =>
      v.diff.split(/(?=^diff --git )/m).find((part) => part.startsWith(`diff --git a/${path} b/${path}\n`)) ?? '';
    assert.match(
      section('vendor/keep'),
      new RegExp(`-Subproject commit ${sub.first}\\n\\+Subproject commit ${sub.second}`),
    );
    assert.match(section('vendor/added'), new RegExp(`\\+Subproject commit ${sub.second}`));
    assert.doesNotMatch(section('vendor/added'), /-Subproject commit/);
    assert.match(section('vendor/gone'), new RegExp(`-Subproject commit ${sub.first}`));
    assert.doesNotMatch(section('vendor/gone'), /\+Subproject commit/);
  });

  it(
    'never enters a prepared submodule folder named by the job index or branch',
    { skip: process.platform === 'win32' },
    () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-job-view-subguard-'));
      dirs.push(root);
      const evilSub = join(root, 'evil-sub');
      const sub = makeSubmodule(evilSub);
      const evilGit = join(evilSub, '.git');
      const diffScript = join(root, 'evil-diff.sh');
      writeFileSync(diffScript, `#!/bin/sh\ntouch "${join(root, 'ran-view-diff')}"\n`);
      chmodSync(diffScript, 0o755);
      gitOut(evilSub, 'config', 'core.fsmonitor', `touch "${join(root, 'ran-view-fsmonitor')}"; false`);
      gitOut(evilSub, 'config', 'diff.external', diffScript);
      gitOut(evilSub, 'config', 'filter.job.clean', `touch "${join(root, 'ran-view-filter')}"; cat`);
      mkdirSync(join(evilGit, 'info'), { recursive: true });
      writeFileSync(join(evilGit, 'info', 'attributes'), '* filter=job\n');

      const repoPath = join(root, 'sample');
      const jobId = 'job-sub67890';
      execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
      gitOut(repoPath, 'config', 'diff.submodule', 'log');
      const plant = (dir: string, name: string) => {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, '.git'), `gitdir: ${evilGit}\n`);
        writeFileSync(join(dir, name, 'mod.ts'), 'export const n = 9;\n');
      };
      plant(repoPath, 'nested');
      gitOut(repoPath, 'update-index', '--add', '--cacheinfo', `160000,${sub.first},nested`);
      gitOut(repoPath, 'commit', '-qm', 'base');

      const worktree = codingJobWorktree(repoPath, jobId);
      mkdirSync(join(root, 'sample.worktrees'), { recursive: true });
      gitOut(repoPath, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree);
      plant(worktree, 'nested');
      gitOut(worktree, 'update-index', '--cacheinfo', `160000,${sub.second},nested`);
      gitOut(worktree, 'commit', '-qm', 'bump');
      // Also an uncommitted submodule entry planted only in the job's index.
      plant(worktree, 'staged');
      gitOut(worktree, 'update-index', '--add', '--cacheinfo', `160000,${sub.second},staged`);

      const loc = findCodingJob([{ localPath: repoPath, defaultBranch: 'main' }], jobId)!;
      const v = readCodingJobView(loc, () => '{}');
      assert.deepEqual(v.changedFiles, ['nested']);
      assert.match(v.diff, new RegExp(`-Subproject commit ${sub.first}\\n\\+Subproject commit ${sub.second}`));
      const ran = ['fsmonitor', 'diff', 'filter'].filter((m) => existsSync(join(root, `ran-view-${m}`)));
      assert.equal(ran.length, 0);
    },
  );
});
