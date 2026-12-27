// B-497-T09 (owner's sortie 2026-12-24): the judge refused the start, then the local model ran into its time limit, and
// the sortie failed with the plate already sliced. NERV now asks the owner itself. Stand-ins for the model, the gate
// and the ledger; nothing reaches a printer. Invented names only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Plan, Step, Turn } from '../src/misato.ts';
import { askedStart, readyPlate, startChoice, startNews, startQuestion } from '../src/print-question.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { ActionOutcomeUnknown } from '../src/runtime-approvals.ts';
import { RuntimeChat } from '../src/runtime-chat.ts';
import { RuntimePlanning } from '../src/runtime-planning.ts';

const WORDS = 'stampa la pinna gps e le antenne di Wisp';
const lanPrint = {
  gcode3mfPath: '/invented/prints-out/plate.gcode.3mf',
  material: 'TPU',
  parts: 'GPS buzzer fin x1 and O4 antennas, back bumper x1',
  drone: 'Wisp (kite 5.1)',
};
const slice = (extra: object = {}): Step => ({
  tool: 'fleet.print',
  args: { phrase: WORDS },
  outcome: 'grant',
  result: {
    handled: true,
    reply: 'Sliced.',
    sliced: true,
    lanPrint,
    plate: [
      { name: 'GPS buzzer fin', file: 'kite/fin.stl', count: 1, said: 'pinna gps' },
      { name: 'O4 antennas, back bumper', file: 'kite/bumper.stl', count: 1, said: 'antenne' },
    ],
    ...extra,
  },
});
const start: Plan = { action: { tool: 'printer.start', args: lanPrint } };
const TIMED_OUT = { error: 'Local route (test) reply too long: still being written at the 115 s limit' };
const reject = { outcome: 'reject', reason: 'casper: an extra unrequested part (back bumper x1)', actionId: 'a1' };
const card = { outcome: 'approval', reason: 'Blue', actionId: 'a2', approvalId: 'c1' };

/** One turn of the loop. `models` are the model's answers in order; `gate` is what the gate says. */
async function turn(o: {
  steps?: Step[];
  models?: ({ plan: Plan } | { error: string })[];
  gate?: object | Error;
  message?: string;
  context?: Turn[];
  offers?: { base: string; name: string; tools: string[] }[];
  busy?: boolean;
  about?: string;
  /** What other bases answered in this sortie. */
  remote?: string[];
  said?: string[];
  /** Turns of this sortie: the owner answers a question. */
  answering?: boolean;
}) {
  const gated: OwnerAction[] = [];
  const finished: Record<string, unknown>[] = [];
  const models = [...(o.models ?? [])];
  let modelCalls = 0;
  const host = {
    reminderPage: async () => ({ items: [] }),
    baseNames: async () => [],
    pilots: () => [],
    externalTools: async () => ({ docs: [], byName: new Map(), suspended: [] }),
    getRemoteConsultant: () => undefined,
    remoteOffers: async () => o.offers ?? [],
    modelCall: async (method: string) => {
      if (method !== 'misato.step') return {};
      modelCalls++;
      return models.shift() ?? { error: 'no more answers in this test' };
    },
    gate: async (_sortie: string, action: OwnerAction) => {
      gated.push(action);
      if (o.gate instanceof Error) throw o.gate;
      return o.gate ?? card;
    },
    record: async (_sortie: string, steps: Step[], step: Step) => void steps.push(step),
    note: async () => {},
    nervous: {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === 'sorties.finish') finished.push(params);
        if (method === 'misato.ask') {
          if (o.busy) throw new Error('A clarification already waits in this conversation.');
          return { text: params.text, expires: '2030-01-01T00:00:00Z' };
        }
        if (method === 'sorties.remoteResults') return o.remote ?? [];
        return method === 'memory.recall' ? [] : {};
      },
    },
  };
  const out = await new RuntimePlanning(host as unknown as ConstructorParameters<typeof RuntimePlanning>[0]).loop(
    'S-0001',
    o.message ?? WORDS,
    o.steps ?? [slice()],
    o.context ?? [],
    {
      consult: false,
      conversation: 'dashboard',
      ...(o.context && o.answering !== false
        ? { answering: true, said: o.said ?? [WORDS], asked: o.context.at(-1)?.reply }
        : {}),
      ...(o.about ? { about: o.about } : {}),
    },
  );
  return { out, gated, finished, modelCalls: () => modelCalls };
}
const answer = (message: string, question: string, o: Parameters<typeof turn>[0] = {}) =>
  turn({ ...o, message, context: [{ request: WORDS, reply: question }] });

test("B-497-T09: after the judge's refusal NERV itself asks, with the parts named, and no model writes the question", async () => {
  const { out, finished, modelCalls } = await turn({ models: [{ plan: start }, TIMED_OUT], gate: reject });
  assert.match(out.question?.text ?? '', /1 × "GPS buzzer fin" \+ 1 × "O4 antennas, back bumper" · Wisp/);
  assert.match(out.question!.text, /Rispondi sì o no/);
  assert.doesNotMatch(out.question!.text, /unrequested/, "the judge's words are a model's words");
  assert.equal(out.reply, out.question!.text);
  assert.equal(modelCalls(), 1);
  assert.deepEqual(finished, [], 'the sortie stays open for the answer');
});

test('B-497-T09: a model that times out after the slice does not throw the plate away', async () => {
  const { out, finished } = await turn({ models: [TIMED_OUT] });
  assert.match(
    out.question?.text ?? '',
    /Il modello non ha finito la risposta.*La piastra è pronta: 1 × "GPS buzzer fin"/,
  );
  assert.equal(out.error, undefined);
  assert.deepEqual(finished, []);
});

test('B-497-T11: a model that slices the same plate again never ends the request with "Fatto": NERV asks', async () => {
  // Owner's sortie b2415d9c, 2026-12-27: "Fatto: fleet.print.", no card and no question.
  const again: Plan = { action: { tool: 'fleet.print', args: { phrase: WORDS } } };
  const { out, gated, finished } = await turn({ models: [{ plan: again }] });
  assert.match(out.question?.text ?? out.reply ?? '', /La piastra è pronta: 1 × "GPS buzzer fin".*La stampo\?/s);
  assert.doesNotMatch(out.reply ?? '', /Fatto/);
  assert.deepEqual(gated, [], 'it is not sliced a second time');
  assert.deepEqual(finished, [], 'the sortie stays open for the answer');

  const started = await turn({
    steps: [slice(), { tool: 'printer.start', args: lanPrint, outcome: 'grant', result: {} }],
    models: [{ plan: again }],
  });
  assert.equal(started.out.question, undefined, 'a print that went out is not asked about again');
});

test('B-497-T09: a time-out with no finished slice fails as before', async () => {
  for (const steps of [[], [slice({ sliced: false, lanPrint: undefined })]]) {
    const { out, finished } = await turn({ steps, models: [TIMED_OUT] });
    assert.equal(out.question, undefined);
    assert.equal(finished.at(-1)?.status, 'failed');
  }
});

test('B-497-T09: yes proposes the same start with no model, through the gate, and waits on the card', async () => {
  const steps = [slice(), { tool: 'printer.start', args: lanPrint, ...reject } as Step];
  const question = startQuestion(
    'it',
    readyPlate(steps, () => false)!,
    'refused',
  );
  const { out, gated, modelCalls } = await answer('Sì', question, { steps });
  assert.deepEqual(
    gated.map((g) => [g.tool, g.args]),
    [['printer.start', lanPrint]],
  );
  assert.deepEqual(gated[0]!.earlier, [{ request: WORDS, reply: question }], 'the judges see what was asked');
  assert.deepEqual(
    out.waiting.map((w) => w.approvalId),
    ['c1'],
  );
  assert.match(out.reply ?? '', /In attesa della tua approvazione/);
  assert.equal(modelCalls(), 0);
});

test('B-497-T09: a second refusal ends it in words, and a no starts nothing', async () => {
  const question = startQuestion(
    'it',
    readyPlate([slice()], () => false)!,
    'no-answer',
  );
  const again = await answer('sì', question, { gate: reject });
  assert.match(again.out.reply ?? '', /rifiutata di nuovo.*resta pronta/);
  assert.equal(again.out.question, undefined);
  assert.equal(again.gated.length, 1);
  const no = await answer('no', question);
  assert.equal(no.out.reply, 'Va bene, non la stampo.');
  assert.deepEqual(no.gated, []);
});

test('B-497-T09: a yes to another question, or any other answer, goes to Misato as before', async () => {
  const question = startQuestion(
    'it',
    readyPlate([slice()], () => false)!,
    'no-answer',
  );
  for (const [message, asked] of [
    ['sì', 'Quale pinna?'],
    ['sì ma solo la pinna', question],
  ] as const) {
    const { modelCalls, gated } = await answer(message, asked, { models: [{ plan: { reply: 'Ok.' } }] });
    assert.equal(modelCalls(), 1, message);
    assert.deepEqual(gated, []);
  }
});

test("B-497-T09: another base's plate starts there through kaji.run, and an absent base is said", async () => {
  const steps = [slice({ slicedOn: 'NERV-02' })];
  const question = startQuestion(
    'it',
    readyPlate(steps, () => false)!,
    'no-answer',
  );
  const offers = [{ base: 'NERV-02', name: 'Printer', tools: ['printer.start'] }];
  const on = await answer('sì', question, { steps: [...steps], offers });
  assert.deepEqual(on.gated[0]!.args, { base: 'NERV-02', tool: 'printer.start', args: lanPrint });
  const off = await answer('sì', question, { steps: [...steps] });
  assert.match(off.out.question?.text ?? '', /^NERV-02 adesso non risponde\./);
  assert.deepEqual(off.gated, []);
});

test('B-497-T09: a start that got a card, ran, may have run or was declined by the owner is not asked about again', async () => {
  const after = (step: Omit<Step, 'tool' | 'args'>): Step[] => [
    slice(),
    { tool: 'printer.start', args: lanPrint, ...step },
  ];
  const maybe = (s: Step) => s.reason === 'may have run';
  for (const step of [
    { outcome: 'approval' },
    { outcome: 'grant' },
    { outcome: 'invalid', reason: 'may have run' },
    { outcome: 'reject', reason: 'The owner did not approve it (reject); nothing ran.' },
  ] as const)
    assert.equal(readyPlate(after(step), maybe), undefined, JSON.stringify(step));
  assert.ok(readyPlate(after({ outcome: 'invalid', reason: 'malformed' }), maybe));
  const lost = await answer('sì', startQuestion('it', readyPlate([slice()], maybe)!, 'no-answer'), {
    gate: new ActionOutcomeUnknown(-32005, 'the answer was lost'),
  });
  assert.equal(lost.out.question, undefined, 'never asked again when it may have run');
  assert.doesNotMatch(lost.out.reply ?? '', /chiedimi di nuovo/);
});

test('B-497-T09: when another question waits, the owner is still told that the plate is ready', async () => {
  const { out } = await turn({ models: [TIMED_OUT], busy: true });
  assert.match(out.reply ?? '', /La piastra è pronta: .*chiedimi di nuovo/);
});

test('B-497-T09: two plates are both named, the question is recognised in both languages, and only a whole yes counts', () => {
  const second = slice({
    plate: undefined,
    lanPrint: { ...lanPrint, gcode3mfPath: '/invented/prints-out/two.gcode.3mf', parts: 'foot x2' },
  });
  const plate = readyPlate([slice(), second], () => false)!;
  assert.match(plate.what, /^foot x2/);
  assert.match(plate.others.join(), /GPS buzzer fin/);
  for (const language of ['it', 'en'] as const) assert.ok(askedStart(startQuestion(language, plate, 'refused'), plate));
  assert.equal(askedStart('La piastra è pronta?', plate), false);
  assert.equal(startChoice('Sì, grazie!'), 'yes');
  assert.equal(startChoice('Yes.'), 'yes');
  assert.equal(startChoice('no'), 'no');
  for (const text of ['non lo so', 'sì ma domani', 'ok annulla', 'riprendi la stampa'])
    assert.equal(startChoice(text), undefined);
});

test('B-497-T08: words of an earlier, finished request and of the page line never reach the judges as the owner’s', async () => {
  const other = { request: 'stampa le antenne di Wisp', reply: 'Fatto.', source: 'S-0000' };
  const now = 'ora stampa la pinna gps di Wisp';
  const later = await turn({ models: [{ plan: start }], message: now, context: [other], answering: false });
  assert.deepEqual(later.gated[0]!.ownWords, [now]);
  const page = await turn({ models: [{ plan: start }], message: now, about: 'le antenne' });
  assert.match(page.gated[0]!.request, /^About: le antenne\n/);
  assert.deepEqual(page.gated[0]!.ownWords, [now]);
  // While he answers: the request he answers for, without its page line.
  const question = startQuestion(
    'it',
    readyPlate([slice()], () => false)!,
    'no-answer',
  );
  const yes = await turn({ message: 'sì', context: [{ request: `About: le antenne\n${WORDS}`, reply: question }] });
  assert.deepEqual(yes.gated[0]!.ownWords, ['sì', WORDS]);
});

test('B-497-T09: once the start was sent, a model failure says to look at the printer, never "could not be completed"', async () => {
  const sent = [
    {
      tool: 'printer.start',
      args: lanPrint,
      outcome: 'grant',
      reason: 'The owner approved it; it ran.',
      result: { state: 'SENT' },
    },
    { tool: 'printer.start', args: lanPrint, outcome: 'grant', reason: 'x', error: 'No answer from the printer.' },
    { tool: 'kaji.run', args: { base: 'NERV-02', tool: 'printer.start', args: lanPrint }, outcome: 'grant' },
  ] as Step[];
  for (const step of sent) {
    const { out } = await turn({ steps: [slice(), step], models: [TIMED_OUT] });
    assert.match(out.reply ?? '', /può essere già in corso: guarda prima la stampante/);
    assert.doesNotMatch(out.reply!, /Non ho potuto completare/);
    assert.equal(out.question, undefined);
  }
});

test('B-497-T09: with two plates, the question about the second says first that the first may be running', async () => {
  const second = slice({ lanPrint: { ...lanPrint, gcode3mfPath: '/invented/prints-out/two.gcode.3mf' } });
  const lost = new ActionOutcomeUnknown(-32005, 'the answer was lost');
  const { out } = await turn({ steps: [slice(), second], models: [{ plan: start }, TIMED_OUT], gate: lost });
  assert.match(
    out.question?.text ?? '',
    /^Una stampa di questa richiesta può essere già in corso: guarda prima la stampante\./,
  );
  assert.match(out.question!.text, /La stampo\? Rispondi/);
});

test('B-497-T09: a start NERV knows was not sent is told with its real reason, never as "may be running"', async () => {
  const why = 'The external spool holds PLA, the plate needs TPU: nothing was sent.';
  const step = { tool: 'printer.start', args: lanPrint, outcome: 'grant', reason: 'x', error: why } as Step;
  const { out } = await turn({ steps: [slice(), step], models: [TIMED_OUT] });
  assert.ok(out.reply?.startsWith(`La stampa non è partita: ${why}`), out.reply);
  assert.doesNotMatch(out.reply!, /già in corso|Non ho potuto completare/);
  // On another base, whose answer reaches the sortie by itself; without it, nobody knows.
  const remote = {
    tool: 'kaji.run',
    args: { base: 'NERV-02', tool: 'printer.start', args: lanPrint },
    outcome: 'grant',
  };
  const told = `NERV-02 could not run printer.start: ${why}`;
  const steps = () => [slice({ slicedOn: 'NERV-02' }), { ...remote } as Step];
  const there = await turn({ steps: steps(), models: [TIMED_OUT], remote: [told] });
  assert.match(
    there.out.reply ?? '',
    /non è partita: NERV-02 could not run printer\.start: The external spool holds PLA/,
  );
  assert.doesNotMatch(there.out.reply!, /già in corso/);
  const silent = await turn({ steps: steps(), models: [TIMED_OUT] });
  assert.match(silent.out.reply ?? '', /può essere già in corso/);
  for (const unsure of ['The printer took the file and gave no answer.', 'nothing was sent, or it was: nobody knows'])
    assert.deepEqual(
      startNews([{ ...step, error: unsure }], () => false),
      { running: true },
      unsure,
    );
});

test('B-497-T09: the question names every part of a full plate and says when it shortens; a yes to it is recognised', async () => {
  const plate = Array.from({ length: 8 }, (_, i) => ({
    name: `Part number ${i + 1} with a rather long name, left`,
    file: 'f',
    count: 1,
    said: 'n',
  }));
  const steps = [slice({ plate })];
  const ready = readyPlate(steps, () => false)!;
  const question = startQuestion('it', ready, 'no-answer', { running: true });
  for (const { name } of plate) assert.ok(question.includes(`"${name}"`), name);
  const yes = await answer('sì', question, { steps });
  assert.equal(yes.gated.length, 1);
  const long = readyPlate([slice({ plate: [{ ...plate[0]!, name: 'n'.repeat(150) }] })], () => false)!;
  assert.match(long.what, /n…"/);
});

test('B-497-T08: the judges get all the owner wrote in the sortie, the newest first', async () => {
  const said = [WORDS, 'solo la pinna gps', 'sì'];
  const question = startQuestion(
    'it',
    readyPlate([slice()], () => false)!,
    'no-answer',
  );
  const { gated } = await answer('sì', question, { said });
  assert.deepEqual(gated[0]!.ownWords, ['sì', 'sì', 'solo la pinna gps', WORDS]);
});

test('B-497-T08: the ledger gives back every answer of the sortie, whole, without the page and the current one', async () => {
  const events = [
    { kind: 'misato.request', payload: { text: WORDS, about: 'le antenne' } },
    ...['solo la pinna gps', 'sì', 'sì'].flatMap((text, i) => [
      { kind: 'misato.asked', payload: { text: `Question ${i}?` } },
      { kind: 'misato.answered', payload: { text } },
    ]),
  ].map((e, i) => ({ ...e, sequence: i + 1 }));
  const nervous = {
    call: async (_method: string, { after }: { after: number }) => events.filter((e) => e.sequence > after),
  };
  const chat = new RuntimeChat({ nervous } as unknown as ConstructorParameters<typeof RuntimeChat>[0]);
  assert.deepEqual((await chat.clarificationHistory('S-0001')).said, [WORDS, 'solo la pinna gps', 'sì']);
});

test('B-497-T10: a yes to the question with plate and warning proposes the start with both; no name writes a line of its own', async () => {
  const start = { ...lanPrint, plate: 'Textured PEI Plate, 45 °C', warning: 'floating', estimate: '42m and 12 g' };
  const steps = [slice({ lanPrint: start })];
  const question = startQuestion(
    'it',
    readyPlate(steps, () => false)!,
    'no-answer',
  );
  const { gated, modelCalls } = await answer('sì', question, { steps });
  assert.deepEqual(gated[0]!.args, start);
  assert.equal(modelCalls(), 0);
  // A slice of an older base: the plate is not known, and the question says so.
  assert.match(
    startQuestion(
      'it',
      readyPlate([slice()], () => false)!,
      'refused',
    ),
    /Piatto: non noto, controllalo/,
  );
  assert.match(
    startQuestion(
      'en',
      readyPlate([slice()], () => false)!,
      'refused',
    ),
    /Plate: not known, check it/,
  );
  const forged = slice({
    lanPrint: { ...start, drone: 'Wisp\nPiatto: Cool Plate, 35 °C' },
    plate: [{ name: 'fin\u2028Piatto: Cool Plate, 35 °C', file: 'f', count: 1, said: 'fin' }],
  });
  const lines = startQuestion(
    'it',
    readyPlate([forged], () => false)!,
    'refused',
  ).split(/[\n\r\u2028\u2029]/);
  assert.deepEqual(
    lines.filter((line) => line.startsWith('Piatto:')).map((line) => line.slice(0, 33)),
    ['Piatto: Textured PEI Plate, 45 °C'],
  );
});
