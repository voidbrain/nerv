// F-130-T07: Eva's tree says what the old page's said, from the same flow. Neutral invented sorties. The lines are
// checked against the real boxes in test/sortie-flow.browser.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sephirotTree, treeLines, type Box } from '../src/sephirot.ts';
import { flowRoutes, sortieFlow, STAGES, type FlowDetail, type Stage } from '../src/sortie-flow.ts';

const ballot = {
  effect: 'reversible',
  pattern: 'green',
  executor: 'EVA-00',
  outcome: 'approval',
  reason: 'Low sync.',
  sync: { value: 60, inputs: {} },
  verdicts: [
    { seat: 'melchior', vote: 'approve', reason: '' },
    { seat: 'balthasar', vote: 'reject', reason: '' },
  ],
} as unknown as FlowDetail['detail'][number]['ballot'];
const sortie = (status: string, action: string): FlowDetail => ({
  id: 'abcd1234',
  source: 'misato',
  title: 'A neutral request',
  trust: 'owner',
  status,
  created: '2026-12-20T09:00:00Z',
  closed: '2026-12-20T09:01:00Z',
  actions: 1,
  waiting: 0,
  patterns: [],
  why: '',
  detail: [{ id: 'a-1', tool: 'notes.save', args: {}, status: action, ballot }],
});
const at = (f: Parameters<typeof sephirotTree>[0], id: Stage) =>
  sephirotTree(f, 0, 'en').stages.find((s) => s.id === id)!;

test('F-130-T07: with no sortie each stage says what it is for', () => {
  const tree = sephirotTree(null, 0, 'en');
  assert.deepEqual(
    tree.stages.map((s) => `${s.n} ${s.sephirah} ${s.name}`),
    [
      '1 Keter Detection',
      '2 Binah Naoko desk',
      '3 Chokhmah Gendo',
      '4 Gevurah Advise',
      '5 Chesed Misato plan',
      '6 Tiferet MAGI',
      '7 Hod Sync ratio',
      "8 Netzach Misato's apt",
      '9 Yesod Entry plug',
      '10 Malkuth EVA cage',
      "11 Da'at Debrief",
    ],
  );
  assert.equal(at(null, 'sync').note, '≥ 80% · not Blue');
  assert.equal(at(null, 'eva').note, 'sandbox · field enforced');
  assert.deepEqual(
    tree.seats.map((s) => [s.name, s.n, s.vote, s.voteKanji]),
    [
      ['BALTHASAR', 1, '—', ''],
      ['CASPER', 2, '—', ''],
      ['MELCHIOR', 3, '—', ''],
    ],
  );
  assert.equal(tree.seats[1]!.judges, 'intent · idle');
  for (const s of tree.stages) assert.notEqual(sephirotTree(null, 0, 'it').stages[s.n - 1]!.note, '');
});

test('F-130-T07: a sortie: its votes, the unit that ran it and the way it took, in words too', () => {
  const ran = sortieFlow(sortie('done', 'done'), [], false);
  assert.equal(at(ran, 'eva').note, 'EVA-00 · field enforced');
  assert.equal(at(ran, 'eva').mark, 'eva-00');
  assert.equal(at(ran, 'sync').note, '60% · to the owner');
  assert.equal(at(ran, 'sync').then, "then Misato's apt");
  const { seats, result } = sephirotTree(ran, 0, 'en');
  assert.deepEqual(
    seats.map((s) => [s.voteKanji, s.vote, s.judges]),
    [
      ['否決', 'reject', 'protection'],
      ['', 'not needed', 'intent · not needed (Green)'],
      ['承認', 'approve', 'rules'],
    ],
  );
  assert.equal(result!.outcome, 'approval');
  // Declined at the apartment: the cages are skipped, and say what they are for (owner, 2026-12-10).
  const declined = sortieFlow(sortie('failed', 'rejected'), [], false);
  assert.deepEqual([at(declined, 'eva').state, at(declined, 'eva').note], ['skip', 'sandbox · field enforced']);
  assert.equal(at(declined, 'apt').then, 'then Debrief');
});

test('F-130-T07: a way back keeps its lane whichever routes are lit, so no line moves in a replay', () => {
  const boxes = Object.fromEntries(
    STAGES.map((id, i): [Stage, Box] => [id, { left: 40, top: i * 60, width: 100, height: 40 }]),
  ) as Record<Stage, Box>;
  const routes = flowRoutes(null);
  const d = (list: typeof routes) => Object.fromEntries(treeLines(list, boxes, 300).map((l) => [l.key, l.d]));
  assert.deepEqual(d([...routes].reverse()), d(routes));
  const lanes = treeLines(routes, boxes, 300)
    .filter((l) => ['magi>plan', 'apt>plan', 'eva>plan', 'plan>debrief', 'apt>debrief'].includes(l.key))
    .map((l) => l.d.split(' ')[1]);
  assert.equal(new Set(lanes).size, 5, 'each in a lane of its own');
});
