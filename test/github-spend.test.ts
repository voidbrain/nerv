// F-280-T01: who spends GitHub's hourly limit. Two readers and a lander write into one place; invented answers with
// headers; the counted sum is held against what GitHub says was spent, for both of its counts. No gh runs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { healthRows } from '../src/health-view.ts';
import { GithubSpend } from '../src/github-spend.ts';

const HOUR = 3_600_000;
const answer = (remaining: number, used: number, resetSec: number) =>
  `HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Used: ${used}\r\nX-Ratelimit-Reset: ${resetSec}\r\nX-Ratelimit-Resource: graphql\r\n\r\n{}`;

it('counts each asker, from the largest down, and shows what GitHub spent beyond the count as the rest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spend-'));
  try {
    const file = join(dir, 'spend.jsonl');
    let now = 10 * HOUR;
    const resetA = (now + 30 * 60_000) / 1000;
    const resetB = (now + 50 * 60_000) / 1000;
    // Three processes (two readers and a lander) each hold their own counter over the one file.
    const [threads, rows, lander] = ['thread reader', 'pr rows', 'lander'].map(
      (who) => new GithubSpend(file, () => now, who),
    );
    const pr = async () => '{}';
    for (let i = 0; i < 3; i++) await threads.counted(pr)(['pr', 'list', '--repo', 'alpha']);
    await rows.counted(pr)(['pr', 'view', '7']);
    // The lander's own answers carry headers: GitHub's count A says 10 spent, count B says 8.
    await lander.counted(async () => answer(4990, 10, resetA))(['api', 'graphql', '-i', '-f', 'query=x']);
    await lander.counted(async () => answer(4992, 8, resetB))(['api', 'graphql', '-i', '-f', 'query=x']);
    await lander.counted(pr)(['api', 'repos/alpha/pulls']); // REST: counted, no GraphQL points

    const report = new GithubSpend(file, () => now, 'service').report();
    assert.deepEqual(
      report.spenders.map((s) => [s.who, s.points]),
      [
        ['thread reader', 3],
        ['lander', 2],
        ['pr rows', 1],
      ],
    );
    assert.deepEqual(report.counts, [
      { resetAt: resetA * 1000, spent: 10, counted: 6, rest: 4 },
      { resetAt: resetB * 1000, spent: 8, counted: 6, rest: 2 },
    ]);
    assert.equal(report.rest, 4);
    assert.deepEqual([report.left, report.resetAt], [4990, resetA * 1000]);

    now += HOUR + 1; // an hour later none of it counts
    assert.deepEqual(new GithubSpend(file, () => now, 'service').report().spenders, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('Health shows the last hour in English and Italian', () => {
  const spend = {
    spenders: [
      { who: 'lander', points: 180 },
      { who: 'pr rows', points: 40 },
    ],
    rest: 25,
    left: 3100,
    resetAt: new Date(2030, 0, 8, 9, 44).getTime(),
  };
  const en = healthRows({ githubSpend: spend }, null, 'en').find((r) => r.key === 'github-spend')!;
  assert.match(en.text, /^lander 180 · pr rows 40 · the rest 25 · 3100 left, renews at 0?9:44/);
  const it = healthRows({ githubSpend: spend }, null, 'it').find((r) => r.key === 'github-spend')!;
  assert.match(it.text, /^lander 180 · pr rows 40 · il resto 25 · 3100 rimaste, si rinnova alle 0?9:44/);
  assert.equal(
    healthRows({ githubSpend: { spenders: [], rest: 0, left: null, resetAt: null } }, null, 'en').find(
      (r) => r.key === 'github-spend',
    ),
    undefined,
  );
});

it(
  'keeps the file, which names projects, readable by its owner alone',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spend-'));
    try {
      const file = join(dir, 'spend.jsonl');
      await new GithubSpend(file).counted(async () => '{}')(['pr', 'list', '--repo', 'alpha']);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

async function inFile(run: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'spend-'));
  try {
    await run(join(dir, 'spend.jsonl'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('takes the headers of a refused question from what gh still printed', () =>
  inFile(async (file) => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    const refused = async () => {
      throw Object.assign(new Error('gh: API rate limit exceeded'), { stdout: answer(0, 5000, reset) });
    };
    await assert.rejects(new GithubSpend(file).counted(refused)(['api', 'graphql', '-i']), /rate limit/);
    assert.deepEqual([new GithubSpend(file).report().left, new GithubSpend(file).report().resetAt], [0, reset * 1000]);
  }));

it('cuts the file where it is written, keeping every line of the last hour, and a report writes nothing', () =>
  inFile(async (file) => {
    const now = 10 * HOUR;
    const line = (at: number) =>
      `${JSON.stringify({ at, who: 'old', kind: 'pr list', project: 'alpha', points: 1 })}\n`;
    const text = line(now - 2 * HOUR).repeat(20_000) + line(now - 1_000);
    writeFileSync(file, text);
    new GithubSpend(file, () => now).report();
    assert.equal(readFileSync(file, 'utf8'), text);
    await new GithubSpend(file, () => now, 'new').counted(async () => '{}')(['pr', 'view', '1']);
    assert.deepEqual(
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { who: string }).who),
      ['old', 'new'],
    );
  }));

it("holds GitHub's count against the questions of the same span: from its start to its last answer", () =>
  inFile(async (file) => {
    let now = 10 * HOUR;
    const reset = (now + 50 * 60_000) / 1000; // this count started ten minutes ago
    const ask = (answered: string) =>
      new GithubSpend(file, () => now, 'reader').counted(async () => answered)(['pr', 'view', '1']);
    now -= 30 * 60_000; // before the count started
    await ask('{}');
    now += 30 * 60_000;
    await ask(answer(4995, 5, reset));
    now += 60_000; // after GitHub's last answer
    await ask('{}');
    assert.deepEqual(new GithubSpend(file, () => now).report().counts, [
      { resetAt: reset * 1000, spent: 5, counted: 1, rest: 4 },
    ]);
  }));

it('prices the other gh commands that ask by GraphQL', () =>
  inFile(async (file) => {
    const gh = new GithubSpend(file, Date.now, 'x').counted(async () => '[]');
    for (const args of [
      ['release', 'list'],
      ['label', 'list'],
      ['project', 'list'],
      ['run', 'list'],
    ])
      await gh(args);
    assert.deepEqual(new GithubSpend(file).report().spenders, [{ who: 'x', points: 3 }]);
  }));
