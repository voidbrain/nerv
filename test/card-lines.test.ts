import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD_KINDS, cardLines } from '../src/card-lines.ts';
import { card } from '../src/telegram.ts';
import type { Approval } from '../src/ledger.ts';

/** B-651-T07: every tool that puts a card to the owner has its kind in the one table. */
const TOOLS = [
  'memory.remember',
  'memory.edit',
  'coding.install_package',
  'coding.push_pr',
  'coding.approve_pr',
  'github.land_pr',
  'github.update_branch',
  'github.rerun_failed',
  'github.train_add',
  'queue.change',
  'docs.save',
  'docs.edit',
  'mail.send',
  'fleet.print',
];
const LANGS = ['en', 'it'] as const;
const INNER = /coding\.|memory\.|github\.|docs\.|mail\.|queue\.|Casper|Melchior|Balthasar|write-external/;

const approval = (tool: string, args: Record<string, unknown>): Approval =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    expires: '2027-01-03T10:00:00.000Z',
    decision: null,
    card: {
      sortieId: 'S-1',
      actionId: 'A-1',
      tool,
      args,
      effect: 'write-external',
      pattern: 'blue',
      sync: { value: 90 },
      verdicts: [],
      reason: 'Casper held it: '.padEnd(900, 'long reason '),
      expires: '2027-01-03T10:00:00.000Z',
    },
  }) as unknown as Approval;

test('every kind of card has its five lines, in Italian and English', () => {
  for (const tool of TOOLS) assert.ok(Object.hasOwn(CARD_KINDS, tool), `${tool} has no kind`);
  assert.ok(Object.hasOwn(CARD_KINDS, 'other'), 'a tool without a kind falls back to one');
  for (const kind of Object.keys(CARD_KINDS)) {
    for (const lang of LANGS) {
      const lines = cardLines({ tool: kind, args: { repo: 'demo', title: 'A title' } }, lang);
      assert.equal(lines.length, 5, `${kind} ${lang}`);
      for (const line of lines) assert.ok(line.trim().length > 0, `${kind} ${lang} has an empty line`);
      assert.doesNotMatch(lines.join('\n'), INNER, `${kind} ${lang} names an inner part`);
    }
    assert.notEqual(
      cardLines({ tool: kind, args: {} }, 'it').join('\n'),
      cardLines({ tool: kind, args: {} }, 'en').join('\n'),
      `${kind} is not translated`,
    );
  }
});

test('the five lines name the project, the step, what is asked, why, and what yes and no do', () => {
  const lines = cardLines({ tool: 'coding.push_pr', args: { repo: 'demo-repo', title: 'Fix the login' } }, 'en');
  assert.match(lines[0]!, /demo-repo/);
  assert.match(lines[1]!, /Fix the login/);
  assert.match(lines[4]!, /yes/i);
  assert.match(lines[4]!, /no/i);
});

test('a card stays within 400 characters before the buttons, however long its request', () => {
  const big = 'x'.repeat(5000);
  for (const tool of TOOLS) {
    const text = card(
      approval(tool, { repo: 'demo', title: big, body: big, diffSummary: big, text: big, name: big }),
    ).text;
    assert.ok(text.length <= 400, `${tool}: ${text.length} characters`);
    assert.doesNotMatch(text, INNER, `${tool} names an inner part`);
    assert.equal(text.split('\n').length, 5, `${tool} has five lines`);
  }
});
