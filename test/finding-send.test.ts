// F-166-T18, review of #1417: the panel's choices and their Send, as plain TypeScript. One draft per finding (two
// findings with the same id and no evidence in different reviews are two drafts); one set of limits shared with the
// server, so Send is refused before any request past them; the proposal goes first and the declines are saved only
// once the card is proposed, so a failing send saves nothing and keeps every choice; the worst case fits the bodies
// the server reads. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingKey } from '../src/finding-decisions.ts';
import {
  draftsOf,
  evidenceKind,
  overLimit,
  requestText,
  SEND_LIMITS,
  sendFindingDecisions,
  toggleDraft,
  type FindingDraft,
  type FindingDrafts,
} from '../src/finding-send.ts';

const finding = (review: string, id: string, text: string, evidence: string | null = null) => ({
  key: findingKey('alpha', review, { id, text, evidence }),
  id,
  text,
  evidence,
});
const draft = (
  review: string,
  f: ReturnType<typeof finding>,
  decision: 'accepted' | 'declined',
  reason = '',
): FindingDraft => ({ repo: 'alpha', review, finding: f, decision, reason });

describe('F-166-T18 the panel’s choices', () => {
  it('keeps one draft per finding: the same id with no evidence in two reviews is two drafts', () => {
    const audit = finding('audit', 'A1', 'Backups are never restore-tested');
    const maintenance = finding('maintenance', 'A1', 'Secrets show in the logs');
    let drafts: FindingDrafts = new Map();
    drafts = toggleDraft(drafts, draft('audit', audit, 'declined'));
    drafts = toggleDraft(drafts, draft('maintenance', maintenance, 'accepted'));
    assert.equal(drafts.size, 2);
    assert.deepEqual(
      draftsOf(drafts, 'alpha').map((d) => [d.finding.text, d.decision]),
      [
        ['Backups are never restore-tested', 'declined'],
        ['Secrets show in the logs', 'accepted'],
      ],
    );
    // pressing the chosen one again takes it back; the other choice replaces it
    assert.equal(toggleDraft(drafts, draft('audit', audit, 'declined')).size, 1);
    assert.equal(toggleDraft(drafts, draft('audit', audit, 'accepted')).get(audit.key)?.decision, 'accepted');
    assert.deepEqual(draftsOf(drafts, 'beta'), []);
  });

  it('reads the evidence: a URL, a Markdown document of the project, another path, none', () => {
    assert.equal(evidenceKind('https://example.com/ci/run/1'), 'url');
    assert.equal(evidenceKind('docs/audits/2026-12-02-full.md'), 'doc');
    assert.equal(evidenceKind('docs/../secrets.md'), 'path');
    assert.equal(evidenceKind('src/server.ts'), 'path');
    assert.equal(evidenceKind('http://example.com'), 'path');
    assert.equal(evidenceKind(null), 'none');
    assert.equal(evidenceKind(''), 'none');
  });

  it('bounds the text sent and stays under the 40,000 bytes the server reads, in the worst case', () => {
    assert.equal(requestText(' a  b\nc '), 'a b c');
    const long = requestText('x'.repeat(SEND_LIMITS.text + 50));
    assert.equal(long.length, SEND_LIMITS.text);
    assert.ok(long.endsWith('…'));
    const wide = '€'; // three bytes in UTF-8
    const accepted = Array.from({ length: SEND_LIMITS.accepted }, (_, i) => ({
      key: 'f'.repeat(16),
      review: 'r'.repeat(40),
      text: requestText(wide.repeat(SEND_LIMITS.text + i)),
      evidence: wide.repeat(SEND_LIMITS.evidence),
      // F-166-T36: the longest measure a finding carries
      measure: 'skill',
      skill: 's'.repeat(40),
      last: '2026-12-01',
    }));
    const action = JSON.stringify({
      request: `docs(${Array.from({ length: 10 }, () => 'F-999').join(', ')}): new records from NERV review findings`,
      tool: 'solution.new_record_pr',
      args: { repo: 'r'.repeat(40), findings: accepted },
      stage: 'production',
    });
    assert.ok(Buffer.byteLength(action) < 40000, `action body ${Buffer.byteLength(action)} bytes`);
    const declines = JSON.stringify({
      declines: Array.from({ length: SEND_LIMITS.declined }, () => ({
        key: 'f'.repeat(16),
        reason: wide.repeat(SEND_LIMITS.reason),
      })),
    });
    assert.ok(Buffer.byteLength(declines) < 40000, `declines body ${Buffer.byteLength(declines)} bytes`);
  });
});

describe('F-166-T18 Send', () => {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const fake =
    (answers: Record<string, unknown | Error>) => async (path: string, init?: { method: string; body: string }) => {
      calls.push({ path, method: init?.method ?? 'GET', body: init ? JSON.parse(init.body) : null });
      const a = answers[path];
      if (a instanceof Error) throw a;
      return a;
    };
  const backups = finding('audit', 'A1', 'Backups are never restore-tested', 'docs/audits/2026-12-02-full.md');
  const ci = finding('audit', 'A2', 'Two CI jobs are unpinned');
  const list = [draft('audit', backups, 'accepted'), draft('audit', ci, 'declined', ' not ours ')];
  const proposed = { ok: true, id: 'F-002', title: 'docs(F-002): new record from a NERV review finding' };

  it('proposes the accepted findings first, then saves the declines: the card authorises only the records', async () => {
    calls.length = 0;
    const out = await sendFindingDecisions(
      'alpha',
      list,
      fake({
        'live-index/records/propose': proposed,
        actions: { outcome: 'approval', approvalId: 'a1' },
        'live-index/finding-decisions': { decisions: [] },
      }),
    );
    assert.deepEqual(out, {
      sent: [backups.key],
      declined: [{ key: ci.key, reason: 'not ours' }],
      error: null,
    });
    const args = {
      repo: 'alpha',
      findings: [{ key: backups.key, review: 'audit', text: backups.text, evidence: backups.evidence }],
    };
    assert.deepEqual(calls, [
      { path: 'live-index/records/propose', method: 'POST', body: args },
      {
        path: 'actions',
        method: 'POST',
        body: { request: proposed.title, tool: 'solution.new_record_pr', args, stage: 'production' },
      },
      {
        path: 'live-index/finding-decisions',
        method: 'PUT',
        body: { declines: [{ key: ci.key, reason: 'not ours' }] },
      },
    ]);
  });

  it('saves declines alone with no card when nothing is accepted', async () => {
    calls.length = 0;
    const out = await sendFindingDecisions(
      'alpha',
      [list[1]!],
      fake({ 'live-index/finding-decisions': { decisions: [] } }),
    );
    assert.deepEqual(out.declined, [{ key: ci.key, reason: 'not ours' }]);
    assert.deepEqual(
      calls.map((c) => c.path),
      ['live-index/finding-decisions'],
    );
  });

  it('a failing send saves nothing and keeps every choice', async () => {
    for (const answers of [
      { 'live-index/records/propose': { ok: false, message: 'origin moved' } },
      { 'live-index/records/propose': proposed, actions: { outcome: 'refused', reason: 'not granted' } },
      { 'live-index/records/propose': new Error('offline') },
    ]) {
      calls.length = 0;
      const out = await sendFindingDecisions('alpha', list, fake(answers));
      assert.deepEqual([out.sent, out.declined], [[], []], JSON.stringify(answers));
      assert.ok(out.error, 'it says why');
      assert.ok(!calls.some((c) => c.path === 'live-index/finding-decisions'), 'no decline saved');
    }
  });

  it('a send past the limits is refused before any request', async () => {
    const many = (decision: 'accepted' | 'declined', n: number) =>
      Array.from({ length: n }, (_, i) => draft('audit', finding('audit', `X${i}`, `Finding ${i}`), decision));
    assert.equal(overLimit(many('accepted', SEND_LIMITS.accepted)), false);
    assert.equal(overLimit(many('accepted', SEND_LIMITS.accepted + 1)), true);
    assert.equal(overLimit(many('declined', SEND_LIMITS.declined + 1)), true);
    calls.length = 0;
    const out = await sendFindingDecisions('alpha', many('accepted', SEND_LIMITS.accepted + 1), fake({}));
    assert.deepEqual([out.sent, out.declined, out.error], [[], [], 'limit']);
    assert.equal(calls.length, 0);
  });
});

describe('F-166-T36 Send with a measure', () => {
  it("puts an accepted finding's measure and its run day on the card, the skill only for a skill measure", async () => {
    const calls: unknown[] = [];
    const request = async (path: string, init?: { method: string; body: string }) => {
      calls.push(init ? JSON.parse(init.body) : null);
      return path === 'actions' ? { outcome: 'approval' } : { ok: true, title: 'docs(F-002): new records' };
    };
    const a = finding('audit', 'A1', 'Backups are never restore-tested');
    const b = finding('audit', 'A2', 'Two CI jobs are unpinned');
    const c = finding('audit', 'A3', 'The token review is missing');
    const measured = (f: ReturnType<typeof finding>, measure: FindingDraft['measure'], skill = '') => ({
      ...draft('audit', f, 'accepted'),
      measure,
      skill,
      last: '2026-12-01',
    });
    await sendFindingDecisions(
      'alpha',
      [measured(a, 'skill', ' tidy-records '), measured(b, 'findings', 'left over'), measured(c, '')],
      request,
    );
    const item = (f: ReturnType<typeof finding>) => ({ key: f.key, review: 'audit', text: f.text, evidence: null });
    assert.deepEqual((calls[1] as { args: unknown }).args, {
      repo: 'alpha',
      findings: [
        { ...item(a), measure: 'skill', last: '2026-12-01', skill: 'tidy-records' },
        { ...item(b), measure: 'findings', last: '2026-12-01' },
        item(c),
      ],
    });
  });
});
