// @ts-check
// F-258-T06: what queue jobs try in vain, and what they repeat by hand, on invented transcripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findings, readCalls, report } from '../tools/job-friction.mjs';

const dir = mkdtempSync(join(tmpdir(), 'nerv-friction-'));
let n = 0;
/** @param {[string, string, string?][]} calls tool, command, error */
const job = (calls) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${(n += 1)}.jsonl`);
  const lines = calls.flatMap(([name, command, error], i) => [
    { message: { content: [{ type: 'tool_use', id: `t${i}`, name, input: { command } }] } },
    {
      message: {
        content: [{ type: 'tool_result', tool_use_id: `t${i}`, is_error: Boolean(error), content: error ?? 'ok' }],
      },
    },
  ]);
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  return readCalls(file);
};

test('F-258-T06: refusals are told apart from failing commands and counted by reason', () => {
  const refused = "PreToolUse:Bash hook error: grep is not on a job's command list.";
  const jobs = [
    job([
      ['Bash', 'grep -n plum /secret/place', refused],
      ['Bash', 'npm run lint', 'Exit code 1 plum'],
      ['Read', ''],
    ]),
    job([
      ['Grep', '', '<tool_use_error>Error: No such tool available: Grep.'],
      ['Bash', 'git status'],
    ]),
    job([['WebSearch', '', "Claude requested permissions to use WebSearch, but you haven't granted it yet."]]),
  ];
  const r = report(jobs);
  assert.equal(r.calls, 6);
  assert.equal(r.refused, 3);
  assert.equal(r.failed, 1);
  assert.deepEqual(r.reasons.map((x) => [x.reason, x.calls, x.jobs]).sort(), [
    ['Bash: not on the command list (grep)', 1, 1],
    ['Grep: no such tool', 1, 1],
    ['WebSearch: not allowed', 1, 1],
  ]);
  assert.doesNotMatch(JSON.stringify(r), /plum|secret/, 'no command arguments and no paths');
});

test('F-258-T06: a command most jobs run by hand is one NERV can run itself', () => {
  const by = /** @type {[string, string][]} */ ([
    ['Bash', 'npm run format'],
    ['Bash', 'npm run format'],
    ['Bash', 'git status'],
  ]);
  const jobs = Array.from({ length: 10 }, (_, i) =>
    job(
      i < 6
        ? by
        : [
            ['Bash', 'git status'],
            ['Bash', 'npm run lint'],
          ],
    ),
  );
  assert.deepEqual(report(jobs).byHand, [{ command: 'npm run format', jobs: 6 }]);
  assert.match(findings(report(jobs)).join('\n'), /by hand in 6 of 10 jobs: npm run format/);
});

test('F-258-T06: over a limit is a finding, under it is none, and no jobs is no answer', () => {
  const bad = report(
    Array.from({ length: 20 }, () =>
      job([
        ['Grep', '', 'No such tool available: Grep'],
        ['Read', ''],
      ]),
    ),
  );
  assert.match(findings(bad).join('\n'), /50% of the calls were refused.*limit 5%/);
  assert.match(findings(bad).join('\n'), /Grep: no such tool: 20 of 20 jobs/);
  const good = report(
    Array.from({ length: 20 }, () =>
      job([
        ['Read', ''],
        ['Edit', ''],
      ]),
    ),
  );
  assert.deepEqual(findings(good), []);
  assert.throws(() => findings(report([])), /no job/i);
});
