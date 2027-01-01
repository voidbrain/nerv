// B-651-T05: every action that stops for the owner's card has its reason on docs/decisions/why-a-card-asks.md. A new one
// without a reason is refused here, and so is a reason for an action that no longer asks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { builtinTools } from '../src/executors.ts';
import { defaultPolicy, patternOf, type Tool } from '../src/policy.ts';

const page = readFileSync(new URL('../docs/decisions/why-a-card-asks.md', import.meta.url), 'utf8');
/** The rows of the table of actions: their names, and the reason. */
const rows = [...page.matchAll(/^\| (`[a-z_.`, ]+`) \| ([^|]+) \|/gm)].map((m) => ({
  tools: [...m[1]!.matchAll(/`([a-z_.]+)`/g)].map((t) => t[1]!),
  why: m[2]!.trim(),
}));
/** The kinds of reason the page explains. */
const reasons = [...page.matchAll(/^- \*\*([^*]+)\*\*:/gm)].map((m) => m[1]!);

const asks = (t: Tool): boolean =>
  t.card === true || patternOf(t.effect, 'trusted', t.name, defaultPolicy, t.owner) !== 'green';

test('each action that can stop for a card has one reason, which the page explains', () => {
  const named = rows.flatMap((r) => r.tools);
  assert.deepEqual(
    [...named].sort(),
    builtinTools
      .filter(asks)
      .map((t) => t.name)
      .sort(),
  );
  for (const r of rows) assert.ok(reasons.includes(r.why), `${r.tools.join(', ')}: "${r.why}" is not explained`);
  for (const why of reasons)
    assert.ok(
      rows.some((r) => r.why === why),
      `"${why}" is the reason of none`,
    );
});

test('what the owner said always asks is never put to him to go on alone', () => {
  const list = page.slice(page.indexOf('## Put to the owner'));
  const fixed = ['Messages to people', 'New permissions', 'A merge', 'Moves something real', 'Memory'];
  for (const r of rows.filter((x) => fixed.includes(x.why)))
    for (const tool of r.tools) assert.ok(!list.includes(`\`${tool}\``), tool);
});
