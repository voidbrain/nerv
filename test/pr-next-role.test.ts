// F-192-T17: every open pull request of ours has a role that takes it next, or the keeper has a finding that says it has
// none. The reasons are read out of the code that gives them, so a new one without a role fails here. Invented data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ROLES } from '../src/keeper-duties.ts';
import { evidenceOf } from '../src/keeper-evidence.ts';
import { KeeperRepairs } from '../src/keeper-repair.ts';
import { idlePrReading, KeeperStore } from '../src/keeper.ts';
import { openPrs, prReading } from '../src/keeper-prs.ts';
import { Lander } from '../src/lander.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { inItalian } from '../src/notice-italian.ts';
import { PrReviews } from '../src/pr-reviews.ts';
import { nextRole } from '../src/pr-roles.ts';
import { Store } from '../src/store.ts';

/** Where a reason why a pull request does not land, or is not read, is written: the file and its functions. */
const GIVEN: Record<string, string[]> = {
  'review-jobs.ts': ['export function notYet'],
  'landing-prs.ts': [
    'function heldAtSight',
    'async function closingRefusal',
    'const NO_CHECK',
    'const WAITS',
    'const RUNS',
    'function heldByChecks',
    'async function readOne',
  ],
  'landing-duty.ts': ['const WHERE', '  private word('],
  'review-gate.ts': ['export function missingReview', '  async mayLand('],
  'queue-land.ts': ['export function partitionPrs'],
  'owner-answer.ts': ['export async function waitsForOwner'],
};
/** What stands in those functions and is no reason: words inside another one, errors, and what is said once it lands. */
const NO_REASON =
  /^(?:x x|somebody else|an unknown branch|an|given to the lander|its own text says so|. is not one of codingRepos|. got a new commit while it was read|another lander .*|the lander works on others .*|it is asked for in the next round|whoever opened it has a day.*|it is on the owner.s list|the project keeper has it repaired|conflicts with its base|check failed: .*|its review was not read)$/;

function reasons(): string[] {
  const all = new Set<string>();
  for (const [file, places] of Object.entries(GIVEN)) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
    for (const place of places) {
      const from = source.indexOf(place);
      assert.notEqual(from, -1, `${file} has no "${place}" any more: say here where its reasons are`);
      const indent = /^ */.exec(place)![0];
      const end = place.includes('const') && !place.includes('WHERE') ? ';\n' : `\n${indent}}`;
      const body = source.slice(from, source.indexOf(end, from));
      for (const [, one, two, three] of body.matchAll(/'([^'\n]+)'|"([^"\n]+)"|`([^`\n]+)`/g)) {
        const said = (one ?? two ?? three!).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, 'x');
        if (/^[a-z]+(?:’s)? .*[a-z]/.test(said) && !NO_REASON.test(said)) all.add(said);
      }
    }
  }
  return [...all];
}

test('every reason why a pull request does not go on names the role that takes it next', () => {
  const all = reasons();
  assert.ok(all.length >= 35, `${all.length} reasons were found in the code`);
  const without = all.filter((why) => nextRole(why) === null);
  assert.deepEqual(without, []);
  const roles = [...ROLES.map((r) => r.id), 'maker'];
  for (const why of all) assert.ok(roles.includes(nextRole(why)!), why);
  assert.equal(nextRole('the moon is full'), null);
});

test('a reason goes to the role that can end it', () => {
  for (const [why, role] of [
    ['its newest commit has no review yet: NERV has it read once its checks are green', 'reviewer'],
    ['it is a draft: its checks still run', 'reviewer'],
    ['it is a draft: a check is red: build', 'project-keeper'],
    ['it is a draft: it conflicts with main', 'project-keeper'],
    ['it is a draft: the record of its step does not fit', 'project-keeper'],
    ['changes requested', 'project-keeper'],
    ["waits for the owner's answer: F-001-T01", 'owner'],
    ['not ours: somebody opened it', 'owner'],
    ['it is a draft', 'maker'],
    ['a check known to be unsteady runs once more', 'lander'],
  ] as const)
    assert.equal(nextRole(why), role, why);
});

const HOUR = 3_600_000;
const NOW = new Date('2030-03-10T12:00:00Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

/** The keeper's look at one pull request of ours: what the lander said of it, for how long, and when it last moved. */
function look(why: string, o: { hours?: number; moved?: number; branch?: string; draft?: boolean } = {}) {
  const { hours = 1, moved = hours, branch = 'coding/a', draft = true } = o;
  const { db } = new Store(':memory:');
  new Lander({ db, checkout: () => undefined, notify: () => undefined }).stop();
  const rounds = new LandingRounds(db);
  rounds.begin('alpha', ago(hours));
  rounds.end('alpha', { prs: [{ pr: 7, lands: false, why }] }, ago(hours));
  const row = { number: 7, updated_at: ago(moved).toISOString(), ref: branch, login: 'voidbrain', bot: false, draft };
  const list = [{ ...row, head: 'voidbrain/alpha', asks: false }];
  const read = () => prReading(idlePrReading(list, NOW), openPrs(list, 'alpha'), db, 'alpha', NOW);
  return { db, read };
}
const found = (r: ReturnType<typeof prReading>) => ('found' in r ? r.found.map((f) => f.what) : assert.fail(r.unread));

test('the draft of a job that a repair must mend is a finding at once, and becomes a repair', () => {
  for (const why of ['a check is red: build', 'it conflicts with main', 'the record of its step does not fit']) {
    const { db, read } = look(`it is a draft: ${why}`);
    assert.deepEqual(found(read()), [`Pull request #7 does not land: it is a draft: ${why}.`]);
    const store = new KeeperStore(db);
    store.keep('alpha', { 'idle-prs': read() }, NOW);
    const repairs = new KeeperRepairs(db, store);
    repairs.settle(NOW);
    assert.deepEqual(
      repairs.outcomes().map((o) => [o.subject, o.outcome]),
      [['#7', 'repair']],
    );
  }
});

test('one that waits for its reader or its maker is a finding after a day without anybody, and one with no role at once', () => {
  const waits = 'its checks still run';
  assert.deepEqual(found(look(`it is a draft: ${waits}`).read()), []);
  assert.deepEqual(found(look(`it is a draft: ${waits}`, { hours: 30, moved: 2 }).read()), [], 'it moved');
  const old = found(look(`it is a draft: ${waits}`, { hours: 30 }).read());
  assert.deepEqual(old, [`Pull request #7 has had nobody for a day: it is a draft: ${waits}.`]);
  const session = { hours: 30, branch: 'feat/x' };
  assert.deepEqual(found(look('it is a draft', session).read()), [
    'Pull request #7 has had nobody for a day: it is a draft.',
  ]);
  assert.deepEqual(found(look('it is a draft', { ...session, hours: 5 }).read()), []);
  const none = found(look('the moon is full').read());
  assert.deepEqual(none, ['No role takes pull request #7 next: the moon is full.']);
  for (const what of [...old, ...none]) assert.doesNotMatch(inItalian(what), /\b(has|next|nobody|role)\b/);
});

test('what waits for the owner, or is with its reader, is nobody’s finding however long it takes', () => {
  assert.deepEqual(found(look("waits for the owner's answer: F-001-T01", { hours: 90 }).read()), []);
  const { db, read } = look('its review has not begun', { hours: 90 });
  new PrReviews(db).ask(
    { repo: 'alpha', pr: 7, head: 'a'.repeat(40), base: 'main', class: 'design', builders: [] },
    NOW,
  );
  assert.deepEqual(found(read()), []);
});

test('the repair of such a draft is told what does not fit; the draft somebody works on is left to them', async () => {
  const body =
    "**The step's record does not fit this result**\n\n- the step still says ready\n- no note\n\n**Files changed**\n\n- x";
  const pr = {
    state: 'OPEN',
    headRefName: 'coding/a',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    title: 'Invented',
    body,
    isDraft: true,
    updatedAt: ago(5).toISOString(),
    mergeable: 'MERGEABLE',
    files: [],
    statusCheckRollup: [],
  };
  const read = async (more: object) => {
    const gh = async (args: string[]) => {
      if (args[0] === 'pr') return JSON.stringify({ ...pr, ...more });
      throw Object.assign(new Error('gh'), { stderr: 'gh: Not Found (HTTP 404)' });
    };
    const ask = { repo: 'alpha', kind: 'idle-prs', subjects: ['#7'] } as const;
    return evidenceOf(new Store(':memory:').db, gh, ask, NOW);
  };
  const said = await read({});
  assert.match(
    'text' in said ? said.text : JSON.stringify(said),
    /does not fit.*\n- the step still says ready\n- no note$/,
  );
  const sound = await read({ body: 'Invented.' });
  assert.match('held' in sound ? sound.held : JSON.stringify(sound), /nothing/, 'no job without a defect to mend');
  const session = { headRefName: 'feat/x' };
  assert.deepEqual(await read(session), { held: 'it is a draft' });
  assert.ok('text' in (await read({ ...session, updatedAt: ago(80).toISOString() })));
});
