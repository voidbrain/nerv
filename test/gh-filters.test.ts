// F-256-T12: the filter of the keeper's pull requests held an escape that jq refuses, so the reading failed in every
// project from its first day, and the page said that GitHub did not answer. Its tests used a stand-in for gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { PR_FIELDS } from '../src/keeper-prs.ts';
import { whyFailed } from '../src/why-failed.ts';

const jq = spawnSync('jq', ['--version']).status === 0;

test("the keeper's filter is read by jq, and tells a pull request that waits for the owner", { skip: !jq }, () => {
  const pr = (number: number, body: string | null) => ({
    ...{ number, updated_at: '2030-01-01T00:00:00Z', draft: false, body },
    ...{ head: { ref: 'coding/a', repo: { full_name: 'invented/alpha' } }, user: { login: 'invented', type: 'User' } },
  });
  const list = [pr(1, null), pr(2, 'Words.\nWaits for the owner: a colour'), pr(3, 'Waits for the owner:   ')];
  const out = JSON.parse(execFileSync('jq', [PR_FIELDS], { input: JSON.stringify(list), encoding: 'utf8' }));
  assert.deepEqual(
    out.map((p: { number: number; asks: boolean }) => [p.number, p.asks]),
    [
      [1, false],
      [2, true],
      [3, false],
    ],
  );
});

test('no pattern in a jq filter holds an escape that jq refuses', () => {
  // As written in a file: two backslashes are one for jq, which knows only " \ / b f n r t u and ( after it.
  const wrong = /\b(?:test|match|capture|sub|gsub|scan|split|splits)\("[^']*?(?<!\\)\\\\(?![\\"/bfnrtu(])/;
  assert.match(String.raw`x | test("a\\s")`, wrong);
  assert.doesNotMatch(String.raw`x | test("a\\\\s\\n")`, wrong);
  const found = ['src', 'tools'].flatMap((dir) =>
    readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(ts|mjs)$/.test(f))
      .map((f) => `${dir}/${f}`)
      .filter((f) => {
        const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
        return /--jq|PR_FIELDS/.test(text) && text.split('\n').some((l) => wrong.test(l));
      }),
  );
  assert.deepEqual(found, []);
});

test('a failed command says its own reason, not the command again', () => {
  const failed = (stderr: string) => Object.assign(new Error('Command failed: gh api invented\nmore'), { stderr });
  assert.equal(
    whyFailed(failed('failed to parse jq expression (line 1)\n    [.[]\n     ^  invalid escape\n')),
    'failed to parse jq expression (line 1)',
  );
  assert.equal(whyFailed(failed('\n')), 'Command failed: gh api invented');
  assert.equal(whyFailed('gone'), 'gone');
});
