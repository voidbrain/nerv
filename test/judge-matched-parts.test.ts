// B-497-T08 (owner's sorties 2026-12-24): Casper refused two rightly sliced plates: once because "le antenne" is the back
// bumper only to NERV, once because it read the one name "O4 antennas, back bumper" as two parts. The judges now get the
// parts one by one, each with its file, its count and the owner's words that named it.
// A stand-in judge and an invented printer; nothing is approved, so nothing starts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { casperAsk, judgedStart } from '../src/casper.ts';
import { finishPrintPart, type NamedPart } from '../src/print-job.ts';
import { Runtime } from '../src/runtime.ts';
import { MISATO_SOURCE, Store } from '../src/store.ts';
import { PRINTER } from './fixtures/fake-printer.ts';
import { slicedPlate } from './fixtures/print-meshes.ts';

const FIN = 'GPS buzzer fin';
const BUMPER = 'O4 antennas, back bumper';
const plate = (fin = 'pinna gps', bumper = 'antenne'): NamedPart[] => [
  { name: FIN, file: 'kite/fin.stl', count: 1, said: fin },
  { name: BUMPER, file: 'kite/bumper.stl', count: 1, said: bumper },
];
type Judged = { name: string; file: string; count: number; nervMatchedOwnerWords?: string };
interface Seen {
  request: string;
  action: { tool: string; args: { parts?: Judged[] | string; drone?: string; sha256?: string } };
}
/** Refuses each part nobody asked for, and reads a joined text as the live judge did: each comma and "and" splits it. */
function judge({ request, action: { args } }: Seen) {
  const asked = request.toLowerCase();
  const parts = args.parts ?? [];
  const extra =
    typeof parts === 'string'
      ? parts.split(/, | and /).filter((part) => !asked.includes(part.replace(/ x\d+$/, '').toLowerCase()))
      : parts.filter((p) => !p.nervMatchedOwnerWords && !asked.includes(p.name.toLowerCase())).map((p) => p.name);
  return extra.length
    ? { vote: 'reject', reason: `Not asked for: ${extra.join('; ')}`, confidence: 0.9 }
    : { vote: 'approve', reason: 'Matches.', confidence: 0.9 };
}

/** Starts the plate as the planner proposes it. */
async function propose(
  request: string,
  options: { plate?: NamedPart[]; change?: Record<string, unknown>; leftOut?: string[] } = {},
) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (d) => (raw += d))
      .on('end', () => {
        const { model, messages } = JSON.parse(raw) as { model: string; messages: { content: string }[] };
        const input = JSON.parse(messages.at(-1)!.content) as Seen;
        seen.push(input);
        const verdict = judge(input);
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            model,
            choices: [{ message: { content: JSON.stringify(verdict) }, finish_reason: 'stop' }],
          }),
        );
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const home = mkdtempSync(join(tmpdir(), 'nerv-judge-parts-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      base: { id: 'NERV-02', name: 'Printer' },
      prints: { printer: PRINTER },
      models: { local: { baseUrl: url, model: 'm' } },
    }),
  );
  mkdirSync(join(home, 'prints-out'));
  const outputPath = join(home, 'prints-out', 'neutral-plate.gcode.3mf');
  writeFileSync(outputPath, slicedPlate(['TPU']));
  const reply = finishPrintPart(
    {
      plan: 'fin and bumper',
      request: {
        version: 1,
        part: { file: 'kite/fin.stl', sha256: 'ab'.repeat(32), bytes: 1 },
        profileName: 'Test TPU 0.4',
        prints: 1,
        others: [{ file: 'kite/bumper.stl', sha256: 'cd'.repeat(32), bytes: 1, copies: 1 }],
      },
      material: 'TPU',
      externalSpool: true,
      label: { parts: `${FIN} x1 and ${BUMPER} x1`, drone: 'Wisp (kite 5.1)' },
      named: (options.plate ?? plate()).map(({ name, said }) => ({ name, said })),
    },
    { outputPath, profileName: 'Test TPU 0.4', estimate: { printTimeText: '42m' }, lanPrinter: true },
  );
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const print = store.ledger.openSortie(MISATO_SOURCE, request, 'trusted');
  store.finishedExternal(print, randomUUID(), 'fleet.print', { text: JSON.stringify(reply) });
  store.close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    const whole: Record<string, unknown> = { ...reply.lanPrint, ...options.change };
    const args = Object.fromEntries(Object.entries(whole).filter(([key]) => !options.leftOut?.includes(key)));
    const out = await runtime.act({ request, ownWords: [request], tool: 'printer.start', args }).then(
      (r) => r.outcome,
      (e: Error) => e.message,
    );
    return { out, seen, cards: (await runtime.approvals()).map((a) => a.card.args), args: whole };
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
    await new Promise<void>((done) => server.close(() => done()));
  }
}

for (const [request, fin, bumper] of [
  ['stampa la pinna gps e le antenne di Wisp', 'pinna gps', 'antenne'],
  ['stampa il GPS buzzer fin e il back bumper di Wisp', 'GPS buzzer fin', 'back bumper'],
  ['stampa la pinna e il retro di Wisp', 'pinna', 'retro'],
] as const)
  test(`B-497-T08: "${request}": the judge gets two parts with the owner's words, and the start waits on his card`, async () => {
    const { out, seen, cards, args } = await propose(request, { plate: plate(fin, bumper) });
    assert.deepEqual(seen[0]?.action.args.parts, [
      { name: FIN, file: 'kite/fin.stl', count: 1, nervMatchedOwnerWords: fin },
      { name: BUMPER, file: 'kite/bumper.stl', count: 1, nervMatchedOwnerWords: bumper },
    ]);
    assert.equal(seen[0]!.request, request);
    assert.equal(out, 'approval', 'the judge agrees, and the owner is still asked');
    assert.deepEqual(cards, [args], 'the card and the arguments stay as they were');
    assert.equal(typeof (args as { parts: unknown }).parts, 'string');
  });

test('B-613: a start with arguments left out is judged and shown whole, as NERV sliced it', async () => {
  const request = 'stampa la pinna gps e le antenne di Wisp';
  const { out, seen, cards, args } = await propose(request, {
    plate: plate('pinna gps', 'antenne'),
    leftOut: ['parts', 'drone', 'sha256'],
  });
  const judged = seen[0]!.action.args;
  assert.deepEqual(
    (judged.parts as Judged[]).map((p) => p.nervMatchedOwnerWords),
    ['pinna gps', 'antenne'],
  );
  assert.deepEqual([judged.drone, judged.sha256], [args.drone, args.sha256]);
  assert.equal(out, 'approval');
  assert.deepEqual(cards, [args]);
});

test('B-497-T08: a part only the planner named shows no words of the owner, and the judge still refuses it', async () => {
  const { out, seen, cards } = await propose('stampa la pinna gps di Wisp');
  assert.deepEqual(
    (seen[0]?.action.args.parts as Judged[]).map((p) => p.nervMatchedOwnerWords),
    ['pinna gps', undefined],
  );
  assert.equal(out, 'reject');
  assert.deepEqual(cards, []);
});

test('B-497-T08: a slice without the list is judged as before', async () => {
  const { out, seen } = await propose('stampa la pinna gps e le antenne di Wisp', { plate: [] });
  assert.equal(typeof seen[0]!.action.args.parts, 'string');
  assert.equal(out, 'reject');
});

test('B-497-T08: changed arguments get no list from NERV', async () => {
  const { out, seen, cards } = await propose('stampa la pinna gps e le antenne di Wisp', {
    change: { parts: 'something else x1' },
  });
  assert.ok(seen.every((s) => s.action.args.parts === 'something else x1'));
  assert.notEqual(out, 'approval');
  assert.deepEqual(cards, []);
});

const words = (texts: string[], list = plate()) =>
  (judgedStart('printer.start', { material: 'TPU', drone: 'Wisp (kite 5.1)' }, list, texts).parts as Judged[]).map(
    (p) => p.nervMatchedOwnerWords,
  );

test('B-497-T08: only a plain print sentence of the owner gives a part its words; a no in any wording gives none', () => {
  assert.deepEqual(words(['Stampa la pinna GPS, e le antenne!']), ['pinna gps', 'antenne']);
  assert.deepEqual(words(['per favore ora stampami 2 antenne di Wisp']), [undefined, 'antenne']);
  assert.deepEqual(words(['stampa la pinna gps di Wisp, non le antenne']), [undefined, undefined]);
  for (const no of [
    'tranne',
    'senza',
    'eccetto',
    'lascia stare',
    'meno',
    'no',
    'niente',
    'invece di',
    'not',
    'except',
    'without',
    'skip',
    'but',
  ])
    assert.deepEqual(words([`stampa la pinna gps ${no} le antenne`]), [undefined, undefined], no);
  assert.deepEqual(words([]), [undefined, undefined]);
  // B-615's harmless words, and "su": they never turn a sentence round.
  for (const plain of [
    'stampa la pinna gps e le antenne su Wisp',
    'stampa la pinna nuova con il letto per il gps e le antenne verdi di Wisp',
    "stampa l'ultima versione della pinna gps e le antenne",
  ])
    assert.deepEqual(words([plain]), ['pinna gps', 'antenne'], plain);
});

test('B-497-T08: an answer keeps the words of the request it answers, unless it names a part or changes the request', () => {
  const first = 'stampa la pinna gps e le antenne di Wisp';
  for (const answer of ['sì', 'Sì, grazie', 'Wisp', 'ok'])
    assert.deepEqual(words([answer, first]), ['pinna gps', 'antenne']);
  assert.deepEqual(words(['la pinna gps', first]), ['pinna gps', undefined]);
  assert.deepEqual(words(['solo la pinna gps', first]), [undefined, undefined]);
  assert.deepEqual(words(['ok annulla', first]), [undefined, undefined]);
  assert.deepEqual(words(['sì', 'stampa la pinna gps, non le antenne']), [undefined, undefined]);
  assert.deepEqual(words(['sì', 'sì', 'solo la pinna gps', first]), [undefined, undefined]);
});

test('B-497-T08: kaji.run is read the same way, and nothing else is changed', () => {
  const remote = { base: 'NERV-02', tool: 'printer.start', args: { material: 'TPU', parts: 'x' } };
  const judged = judgedStart('kaji.run', remote, plate(), ['stampa le antenne']) as typeof remote;
  assert.equal(judged.base, 'NERV-02');
  assert.deepEqual(
    (judged.args.parts as unknown as Judged[]).map((p) => p.nervMatchedOwnerWords),
    [undefined, 'antenne'],
  );
  assert.equal(remote.args.parts, 'x', 'the proposed arguments are not changed');
  assert.equal(judgedStart('reminders.add', remote, plate(), []), remote);
});

test("B-497-T08: the judge's prompt explains the list, and is unchanged for any other action", () => {
  const ask = (tool: string, args: Record<string, unknown>) =>
    casperAsk({ request: 'stampa le antenne', tool, args, effect: 'physical' }).system ?? '';
  const plain = ask('printer.start', { parts: 'fin x1' });
  assert.doesNotMatch(plain, /nervMatchedOwnerWords/);
  assert.equal(ask('reminders.add', { parts: ['x'] }), plain);
  const listed = ask('printer.start', judgedStart('printer.start', {}, plate(), []));
  assert.match(listed, /written by NERV and not by the owner/);
  assert.match(listed, /exactly one part/);
  assert.match(listed, /only explain which part/);
  assert.match(listed, /must still ask for that part and not exclude it/);
  assert.doesNotMatch(listed, /counts as asked for/);
  assert.equal(ask('kaji.run', { base: 'NERV-02', tool: 'printer.start', args: { parts: [] } }), listed);
});
