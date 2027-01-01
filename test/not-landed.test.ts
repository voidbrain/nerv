// F-191-T30: a pull request NERV does not try to land again stays on its lander's card with who has it, from the
// repairs the lander keeps (src/landing-rounds.ts) and the keeper's outcomes. Neutral invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { KeeperRepairs } from '../src/keeper-repair.ts';
import type { KeeperStore } from '../src/keeper.ts';
import { landingBoard, needWork, prStep } from '../src/landing-board.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import type { LandingZoneView } from '../src/landing-zone.ts';
import { notLanded, stepPage, type NotLanded } from '../src/not-landed.ts';
import { messages } from '../web/src/i18n.ts';

const WHY = 'did not land: a check failed; NERV does not try it again until its head changes';
const sha = (n: number) => String(n).padStart(40, '0');

it('reads what did not land and who has it: the keeper, its author or the owner', () => {
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(notLanded(db), [], 'before the tables');
  assert.deepEqual(notLanded(null), []);
  const rounds = new LandingRounds(db);
  rounds.sendBack('alpha', 1, sha(1), WHY, true);
  rounds.sendBack('alpha', 2, sha(2), WHY, false);
  rounds.sendBack('alpha', 3, sha(3), 'it conflicts with main', true);
  rounds.sendBack('beta', 4, sha(4), WHY, true);
  assert.deepEqual(notLanded(db), [
    { repo: 'alpha', pr: 1, who: 'keeper' },
    { repo: 'alpha', pr: 2, who: 'author' },
    { repo: 'beta', pr: 4, who: 'keeper' },
  ]);
  new KeeperRepairs(db, {} as KeeperStore);
  const answer = db.prepare(
    "INSERT INTO keeper_outcomes(project,kind,subject,what,outcome,at,cleared) VALUES(?,'idle-prs',?,'','owner','',?)",
  );
  answer.run('alpha', '#1', null);
  answer.run('beta', '#4', '2030-01-07T09:00:00Z');
  assert.deepEqual(
    notLanded(db).map((x) => x.who),
    ['owner', 'author', 'keeper'],
    'an answer that is over counts no more',
  );
});

const view = (back: NotLanded[], more: Partial<Extract<LandingZoneView, { state: 'ready' }>> = {}) =>
  ({ state: 'ready', trains: [], prs: [], notLanded: back, ...more }) as Extract<LandingZoneView, { state: 'ready' }>;
const green = (number: number) => ({
  repo: 'alpha',
  number,
  status: 'green' as const,
  checks: { passed: 3, total: 3 },
  failed: [],
  mergedAt: null,
  train: null,
});

for (const [language, words] of [
  ['en', ['not landed · keeper on it', 'not landed · author on it', 'not landed · your turn']],
  ['it', ['non entrata · al custode', 'non entrata · all’autore', 'non entrata · tocca a te']],
] as const)
  it(`keeps it on the lander's card with no lander or train running (${language})`, () => {
    const back: NotLanded[] = [
      { repo: 'alpha', pr: 1, who: 'keeper' },
      { repo: 'alpha', pr: 2, who: 'author' },
      { repo: 'alpha', pr: 3, who: 'owner' },
    ];
    const [card, ...others] = landingBoard(
      view(back, { prs: [green(1)] }),
      [{ queue: 8, steps: [{ step: 'alpha:F-001-T01', pr: 1 }] }],
      messages[language],
    );
    assert.deepEqual(others, []);
    assert.deepEqual(
      card!.waiting.map((w) => [w.number, w.why, w.state, w.notLanded]),
      words.map((why, i) => [i + 1, why, 'sent-back', true]),
    );
    assert.deepEqual(card!.queuesOf.get(1), [8]);
    assert.equal(card!.noTrainReason, messages[language].rvLbNoTrainNone);
  });

it('says it once, and not while a lander or a train has it again', () => {
  const back: NotLanded[] = [{ repo: 'alpha', pr: 1, who: 'keeper' }];
  const held = landingBoard(
    view(back, { prs: [green(1), green(5)], landers: [{ repo: 'alpha', prs: [1, 5] }] }),
    [],
    messages.en,
  );
  assert.deepEqual(
    held[0]!.waiting.map((w) => [w.number, w.why]),
    [
      [1, 'ready'],
      [5, 'ready'],
    ],
  );
  const train = {
    repo: 'alpha',
    number: 9,
    members: [1],
    checks: 'running' as const,
    failed: [],
    landed: false,
    mergedAt: null,
    startedAt: null,
    prs: [],
  };
  assert.deepEqual(landingBoard(view(back, { trains: [train] }), [], messages.en)[0]!.waiting, []);
});

it('counts what needs work on a card with one that did not land, and leaves the other cards alone', () => {
  const prs = [green(1), { ...green(5), status: 'pending' as const }];
  const landers = [{ repo: 'alpha', prs: [5] }];
  const [card] = landingBoard(view([{ repo: 'alpha', pr: 1, who: 'keeper' }], { prs, landers }), [], messages.en);
  assert.deepEqual(needWork(card!, messages.en), { waitingWord: '1 needs work' });
  const [plain] = landingBoard(view([], { prs, landers }), [], messages.en);
  assert.deepEqual(needWork(plain!, messages.en), {});
});

it("finds a pull request's step by its queue, else by its record, and only one the page has", () => {
  const batches = [{ queue: 8, steps: [{ step: 'alpha:F-001-T02', pr: 7 }] }];
  const nodes = [
    { id: 'alpha:F-001', prs: [{ number: 7 }] },
    { id: 'alpha:F-001-T02', prs: [] },
    { id: 'beta:F-001-T01', prs: [{ number: 8 }] },
  ];
  assert.equal(prStep(batches, nodes, 'alpha', '#7'), 'alpha:F-001-T02');
  assert.equal(prStep([], nodes, 'alpha', '#7'), 'alpha:F-001');
  assert.equal(prStep(batches, [], 'alpha', '#7'), null);
  assert.equal(prStep(batches, nodes, 'alpha', '#8'), null, 'a number of another repository');
});

it('gives the address of the step for a message, and none without a phone address or a step', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(stepPage(db, 'https://nerv.example.ts.net', 'alpha', 7), null, 'before the table');
  db.exec('CREATE TABLE queue_steps(step TEXT, pr INTEGER, updated TEXT)');
  db.exec("INSERT INTO queue_steps VALUES('alphabet:F-009-T01', 7, '3'), ('alpha:F-001-T02', 7, '2')");
  assert.equal(
    stepPage(db, 'https://nerv.example.ts.net', 'alpha', 7),
    'https://nerv.example.ts.net/workshop?step=alpha%3AF-001-T02',
  );
  assert.equal(stepPage(db, undefined, 'alpha', 7), null);
  assert.equal(stepPage(db, 'https://nerv.example.ts.net', 'alpha', 8), null);
});
