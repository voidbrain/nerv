// F-241-T01: a PR's review class from its changed files, with NERV's own .harness.json globs. Neutral invented paths.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isRecord, prReviewClass, reviewClass, reviewGlobs, type ReviewClass } from '../src/review-class.ts';
import { hoursChanged } from '../src/step-texts.ts';

const verification = JSON.parse(readFileSync('.harness.json', 'utf8')).verification;
const globs = reviewGlobs(verification)!;

describe('reviewClass (F-241-T01)', () => {
  const table: [string, string[], ReviewClass][] = [
    ['records only', ['docs/work/records/F-241.md', 'docs/work/tasks/F-241-T01.json'], 'none'],
    ['an archived record', ['docs/archive/2030/F-241.md'], 'none'],
    ['a procedure', ['docs/agents/pull-requests.md'], 'design'],
    ['a decision', ['docs/decisions/standing-decisions.md'], 'design'],
    ['a list the rules read', ['docs/rules-enforced.json'], 'design'],
    ['a page for people', ['README.md'], 'design'],
    ['a path that leaves the records', ['docs/work/../agents/a.md'], 'design'],
    ['records with one procedure', ['docs/work/records/F-241.md', 'docs/agents/a.md'], 'design'],
    ['a lockfile bump', ['package-lock.json'], 'quick'],
    ['behaviour code', ['src/pr-state.ts', 'docs/work/records/F-241.md'], 'design'],
    ['frontend code', ['web/src/app/river.ts'], 'design'],
    ['a new unmapped file', ['scripts/new-thing.sh'], 'design'],
    ['git and jobs', ['src/lander.ts'], 'security'],
    ['approvals and grants', ['src/ledger.ts', 'docs/x.md'], 'security'],
    ['Telegram and outside messages', ['src/telegram.ts'], 'security'],
    ['auth and tokens', ['src/native-auth.ts'], 'security'],
    ['sandbox', ['src/sandbox.ts'], 'security'],
    ['lifecycle and updates', ['src/lifecycle.ts'], 'security'],
    ["server.ts's routes in files of their own", ['src/server-routes-owner.ts'], 'security'],
    ['harness files', ['.harness.json'], 'security'],
    ['a workflow', ['.github/workflows/ci.yml'], 'security'],
    ['a tool', ['tools/verification.mjs'], 'security'],
    ['the strictest wins', ['package-lock.json', 'src/pr-state.ts', 'src/lander.ts'], 'security'],
    ['no files', [], 'none'],
  ];
  for (const [name, files, want] of table) it(name, () => assert.equal(reviewClass(files, globs), want));

  it('reuses the verification risk list: every risk glob that is not a lockfile is security', () => {
    for (const glob of verification.risk as string[]) {
      const file = glob.replaceAll('**', 'x/y').replaceAll('*', 'z');
      if (file.endsWith('package-lock.json')) continue;
      assert.equal(reviewClass([file], globs), 'security', glob);
    }
  });

  it('a project whose own list calls a harness file, or its records, risky keeps them so', () => {
    const own = { risk: ['docs/work/gate.json', 'rules/**'], documentation: ['docs/**', 'rules/**'] };
    assert.equal(reviewClass(['docs/work/gate.json'], own), 'security');
    assert.equal(reviewClass(['rules/a.md'], own), 'security');
    assert.equal(reviewClass(['docs/work/a.md'], own), 'none');
  });

  it('refuses settings without the risk and documentation globs', () => {
    assert.equal(reviewGlobs({ risk: [] }), null);
    assert.equal(reviewGlobs(null), null);
  });

  it('classes a PR with these globs; files git could not list are security', () => {
    assert.equal(prReviewClass(['docs/work/a.md']), 'none');
    assert.equal(prReviewClass(['src/telegram.ts']), 'security');
    assert.equal(prReviewClass(null), 'security');
  });
});

describe('the hours of a backlog are read before they land (F-258-T10)', () => {
  it('an estimate proposal and its review are no records, wherever a closing asks', () => {
    for (const file of ['docs/work/hours-reviews/0a1b.json', 'docs/work/hours-proposals/0a1b.json']) {
      assert.equal(isRecord(file), false);
      assert.equal(reviewClass(['docs/work/tasks/F-001-T01.json', file], globs), 'design');
    }
  });

  const step = (effort: object, status = 'implemented') => JSON.stringify({ id: 'F-001-T01', status, effort });
  const counted = (before: string | null, after: string | null) => hoursChanged([{ before, after }]) === 1;

  it('any of the five fields that is not what it was counts, but not a step that closes with no hours left', () => {
    const [open, zero] = [{ agentHours: 4 }, { agentHours: 0 }];
    const rows: [name: string, before: string | null, after: string | null, counts: boolean][] = [
      ['closes, 4 to 0', step(open), step(zero, 'closed'), false],
      ['closes from planned', step({ agentHours: 40 }, 'planned'), step(zero, 'closed'), false],
      [
        'closes with its other fields as they were',
        step({ ...open, baselineAgentHours: 2 }),
        step({ ...zero, baselineAgentHours: 2 }, 'closed'),
        false,
      ],
      [
        'closes, first estimate',
        step({ ...open, baselineAgentHours: 2 }),
        step({ ...zero, baselineAgentHours: 40 }, 'closed'),
        true,
      ],
      [
        'closes, real hours',
        step({ ...open, actualAgentHours: 0.2 }),
        step({ ...zero, actualAgentHours: 9 }, 'closed'),
        true,
      ],
      ['closes, hours left', step(open), step({ agentHours: 1 }, 'closed'), true],
      ['closes, its hours are gone', step(open), step({}, 'closed'), true],
      ['was closed before', step(open, 'closed'), step(zero, 'closed'), true],
      ['to nothing, still open', step(open), step(zero), true],
      ['opens again', step(zero, 'closed'), step(open, 'planned'), true],
      ['another number form', step(open), step(open).replace('4', '4e2'), true],
      ['the same in another number form', step(open), step(open).replace('4', '4.0'), false],
      ['a value on a line of its own', step(open), step(open).replace('4', '\n40'), true],
      [
        'a status inside a note',
        step(open),
        JSON.stringify({ note: { status: 'closed' }, status: 'planned', effort: zero }),
        true,
      ],
      ['only other words', step(open), step({ ...open, basis: 'b' }), false],
      ['a new step', null, step(open), false],
      ['one that goes with hours left', step(open), null, true],
      ['one that goes with none', step(zero, 'closed'), null, false],
      ['no JSON', step(open), '{', true],
      ['no step', step(open), '[]', true],
    ];
    for (const field of ['agentHours', 'ownerHours', 'baselineAgentHours', 'estimateAgentHours', 'actualAgentHours']) {
      rows.push([field, step({ [field]: 1 }), step({ [field]: 9 }), true]);
      rows.push([`${field}, new`, step({}), step({ [field]: 9 }), true]);
    }
    for (const [name, before, after, counts] of rows) assert.equal(counted(before, after), counts, name);
  });

  it('a closed step that is removed counts when any of its hours go with it (F-258-T14)', () => {
    const zero = { agentHours: 0, ownerHours: 0 };
    assert.equal(counted(step({ ...zero, actualAgentHours: 0.2 }, 'closed'), null), true, 'real hours');
    assert.equal(counted(step({ ...zero, baselineAgentHours: 2 }, 'closed'), null), true, 'first estimate');
    assert.equal(counted(step(zero, 'closed'), null), false, 'only zeros');
    assert.equal(counted(step({}, 'closed'), null), false, 'no hours at all');
  });
});
