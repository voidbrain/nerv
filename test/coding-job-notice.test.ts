import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CODING_OUTCOMES,
  digestLine,
  codingNoticeHtml,
  codingNoticeText,
  readCodingJobNotice,
  type CodingJobNotice,
} from '../src/coding-job-notice.ts';

// B-450: a coding job's Telegram notice says its outcome with an emoji, never ⏰, from structured data on the item.
const base: CodingJobNotice = {
  outcome: 'done',
  jobId: 'f-001-t01-1a2b3c4d',
  repoId: 'alpha',
  stepId: 'F-001-T01',
  title: 'Sample step title',
  queue: 1,
  durationMs: 12 * 60_000,
  summary: 'All checks pass.',
  prUrl: 'https://github.com/example/alpha/pull/1950',
};

describe('B-450 coding-job notices on Telegram', () => {
  const emoji = { done: '✅', failed: '❌', waiting: '⏸️', skipped: '⏭️', stopped: '🛑', started: '▶️' } as const;
  for (const outcome of CODING_OUTCOMES)
    it(`${outcome}: the bold first line starts with ${emoji[outcome]}, then the queue, step and title`, () => {
      const html = codingNoticeHtml({ ...base, outcome });
      assert.equal(html.split('\n')[0], `<b>${emoji[outcome]} Q-01 · F-001-T01 · Sample step title</b>`);
      assert.doesNotMatch(html, /⏰/);
    });

  it('the second line links the PR and gives the duration; then the summary', () => {
    const lines = codingNoticeHtml(base).split('\n');
    assert.equal(lines[1], '<a href="https://github.com/example/alpha/pull/1950">PR #1950</a> · 12 min');
    assert.equal(lines[2], 'All checks pass.');
    assert.equal(lines.length, 3);
  });

  it('a job that used more than 3 dollars says so on its second line, and in the digest', () => {
    const used = { ...base, usedUsd: 4.196 };
    assert.match(codingNoticeHtml(used).split('\n')[1]!, /12 min · used \$4\.20 \(more than \$3\)$/);
    assert.match(codingNoticeText(used).split('\n')[1]!, /12 min · used \$4\.20 \(more than \$3\)$/);
    assert.match(digestLine('x', JSON.stringify(used), 'en'), / · used \$4\.20 \(more than \$3\)$/);
  });

  it('a job with no queue, step, PR or duration still names itself', () => {
    const html = codingNoticeHtml({ outcome: 'failed', jobId: 'job-9', repoId: 'alpha', summary: 'could not run' });
    assert.equal(html, '<b>❌ alpha · job-9</b>\ncould not run');
  });

  it('escapes the job text: <script> and & never reach Telegram as markup', () => {
    const html = codingNoticeHtml({
      ...base,
      title: 'Fix <b> & co',
      summary: 'Ran <script>alert(1)</script> & "quoted" > done',
    });
    assert.equal(html.includes('<script'), false);
    assert.match(html, /Fix &lt;b&gt; &amp; co<\/b>/);
    assert.match(html, /Ran &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;quoted&quot; &gt; done/);
  });

  it("a very long title or summary is cut before escaping: the HTML stays well-formed and under Telegram's limit", () => {
    const html = codingNoticeHtml({
      ...base,
      title: '&'.repeat(3990),
      summary: '<'.repeat(3990),
      prUrl: `https://github.com/example/alpha/pull/1950?${'a'.repeat(3990)}`,
    });
    assert.ok(html.length <= 4000, `${html.length} characters`);
    const first = html.split('\n')[0]!;
    assert.match(first, /^<b>✅ Q-01 · F-001-T01 · (&amp;)+…<\/b>$/);
    assert.doesNotMatch(html.replace(/&(amp|lt|gt|quot);/g, ''), /&/, 'no entity cut in half');
  });

  it('a PR URL that is not https is not linked', () => {
    const html = codingNoticeHtml({ ...base, prUrl: 'javascript:alert(1)//pull/3' });
    assert.doesNotMatch(html, /href/);
  });

  it('the summary keeps at most three lines, cut cleanly at a word', () => {
    const long = `${'word '.repeat(120)}\nsecond\nthird\nfourth`;
    const summary = codingNoticeHtml({ ...base, summary: long })
      .split('\n')
      .slice(2);
    assert.ok(summary.length <= 3);
    assert.ok(summary.join('\n').length <= 281);
    assert.match(summary.at(-1)!, /word…$/);
  });

  it('the plain text (relayed through the main base) has the same lines, no markup', () => {
    const text = codingNoticeText({ ...base, title: 'a <b> & c' });
    assert.equal(
      text,
      '✅ Q-01 · F-001-T01 · a <b> & c\nPR #1950 https://github.com/example/alpha/pull/1950 · 12 min\nAll checks pass.',
    );
  });

  it('durations over an hour read as hours and minutes', () => {
    assert.match(codingNoticeHtml({ ...base, durationMs: 75 * 60_000 }), /· 1 h 15 min/);
  });

  it('a digest line: a job as its emoji, step and PR; any other text as it is', () => {
    assert.equal(digestLine('x', JSON.stringify(base), 'en'), '✅ F-001-T01 · PR #1950');
    const failed = { ...base, outcome: 'failed' as const, stepId: 'B-002-T01', prUrl: undefined };
    assert.equal(digestLine('x', JSON.stringify(failed), 'en'), '❌ B-002-T01');
    assert.equal(digestLine('Lane L1 is done.', null, 'en'), 'Lane L1 is done.');
  });

  it('reads a stored notice back, and refuses one that is not', () => {
    assert.deepEqual(readCodingJobNotice(JSON.stringify(base)), base);
    assert.equal(readCodingJobNotice('{"outcome":"maybe","jobId":"j","repoId":"r"}'), undefined);
    assert.equal(readCodingJobNotice('not json'), undefined);
    assert.equal(readCodingJobNotice(null), undefined);
  });
});
