// F-164-T11: the Workshop panel lists a step's open proposals (the coordinator's record_lookup, coordinator:F-042-T01;
// docs/decisions/workshop-v2.md §7) and reads them (Inspect more). Pure part. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openProposalsOf } from '../src/live-index.ts';
import { proposalDocTarget } from '../web/src/work-graph-layout.ts';

const proposal = (over: Record<string, unknown> = {}) => ({
  id: 'P1',
  title: 'Invented proposal',
  detail: 'Some **short** detail',
  doc: 'reviews/invented.md#proposals',
  status: 'open',
  decided: null,
  until: null,
  evidence: null,
  file: 'docs/work/records/F-001.md',
  ...over,
});
const answer = (proposals: unknown) => ({ version: 1, ref: 'alpha:F-001-T01', item: { kind: 'step', proposals } });

test('lists the open proposals only, with their detail and document link', () => {
  const list = openProposalsOf(
    answer([
      proposal(),
      proposal({ id: 'P2', status: 'accepted', decided: '2026-12-01' }),
      proposal({ id: 'P3', status: 'declined', decided: '2026-12-01' }),
      proposal({ id: 'P4', status: 'postponed', until: '2027-01-01' }),
      proposal({ id: 'P5', title: 'No detail', detail: null, doc: null }),
    ]),
  );
  assert.deepEqual(
    list.map((p) => p.id),
    ['P1', 'P5'],
  );
  assert.equal(list[0]!.title, 'Invented proposal');
  assert.equal(list[0]!.detail, 'Some **short** detail');
  assert.equal(list[0]!.doc, 'reviews/invented.md#proposals');
  assert.equal(list[0]!.file, 'docs/work/records/F-001.md');
  assert.equal(list[1]!.detail, null);
  assert.equal(list[1]!.doc, null);
});

test('no item, no list, or a malformed proposal gives nothing for that proposal', () => {
  assert.deepEqual(openProposalsOf(null), []);
  assert.deepEqual(openProposalsOf({ version: 1, item: null }), []);
  assert.deepEqual(openProposalsOf(answer('not a list')), []);
  assert.deepEqual(
    openProposalsOf(answer([{ id: 3, title: 'x', status: 'open' }, { id: 'P1', status: 'open' }, 'text'])),
    [],
  );
});

test('at most 40 proposals, titles at most 300 characters and details at most 4,000', () => {
  const many = openProposalsOf(
    answer(
      Array.from({ length: 50 }, (_, i) => proposal({ id: `P${i}`, title: 'x'.repeat(400), detail: 'y'.repeat(5000) })),
    ),
  );
  assert.equal(many.length, 40);
  assert.ok(many.every((p) => p.title.length <= 300 && (p.detail ?? '').length <= 4000));
});

test("Inspect more opens a proposal's document: a docs/ path in the panel, a web address outside, else nothing", () => {
  const from = 'docs/work/records/F-001.md';
  assert.deepEqual(proposalDocTarget(from, 'docs/reviews/coherence.md#proposals'), {
    inside: 'docs/reviews/coherence.md',
  });
  assert.deepEqual(proposalDocTarget(from, '../../reviews/coherence.md'), { inside: 'docs/reviews/coherence.md' });
  assert.deepEqual(proposalDocTarget(from, 'https://example.com/r'), { outside: 'https://example.com/r' });
  assert.equal(proposalDocTarget(from, 'javascript:alert(1)'), null);
  assert.equal(proposalDocTarget(from, '../../../../etc/passwd.md'), null);
  assert.equal(proposalDocTarget(from, null), null);
});
