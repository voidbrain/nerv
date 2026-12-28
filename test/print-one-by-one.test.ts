// F-121-T06, owner 2026-12-17: when the parts of one request do not fit on one plate, "the reply says so and offers one
// plate per part". The offer gives the owner a request for each part, and each of them prepares that part alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { finishPrintPart } from '../src/print-job.ts';

/** An invented blueprint: a left and a right foot, and a fin. */
const PARTS = [
  { part: 'aos5-foot-left', name: 'AOS 5 foot', side: 'left', qty: 2 },
  { part: 'aos5-foot-right', name: 'AOS 5 foot', side: 'right', qty: 2 },
  { part: 'aos5-gps-fin', name: 'GPS buzzer fin', side: 'none', qty: 1 },
];
const read: GrantedRead = async (_server, tool, args) => {
  if (tool === 'get_drone')
    return { drone: { name: 'Smoke', colour: 'black', blueprint: { id: 'aos5', version: '1.0' } } };
  const printed = PARTS.map(({ side: _side, ...part }) => ({ ...part, positions: [], material: 'TPU' }));
  if (tool === 'blueprint_lookup') return { printed };
  const at = PARTS.findIndex((p) => p.part === args.part);
  const bytes = Buffer.from(`solid ${PARTS[at]!.part}\nendsolid\n`);
  const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const file = {
    name: `${PARTS[at]!.part}.stl`,
    sha256,
    ...(args.bytesOf ? { base64: bytes.toString('base64') } : {}),
  };
  return { ...printed[at]!, side: PARTS[at]!.side, printProfile: 'Test TPU 0.4', files: [file] };
};
/** What Bambu Studio says when it cannot arrange the models on the bed. */
const FULL = new Error('Slicer failed: Command failed: bambu-studio\nrun found error, return -21, exit...');

/** Each request the reply suggests, prepared: the file and its copies. */
const offered = async (reply: string) => {
  const out = [];
  for (const [, phrase] of reply.matchAll(/"((?:stampa|print) [^"]+)"/gu)) {
    const ready = await prepareBlueprintPrint(phrase!, read);
    assert.ok('prepared' in ready, `${phrase}: ${JSON.stringify(ready)}`);
    assert.equal(ready.prepared.request.others, undefined, `${phrase}: one part`);
    out.push([ready.prepared.request.part.file.split('/').at(-1), ready.prepared.request.copies ?? 1]);
  }
  return out;
};

for (const [phrase, says, parts] of [
  [
    'stampa un piedino sx e due dx per Smoke',
    /non stanno su un solo piatto.*un piatto per parte.*Quale stampo per prima\?$/u,
    [
      ['aos5-foot-left.stl', 1],
      ['aos5-foot-right.stl', 2],
    ],
  ],
  [
    'print the fin and two left feet for Smoke',
    /do not fit on one plate.*one plate per part.*Which should I print first\?$/u,
    [
      ['aos5-gps-fin.stl', 1],
      ['aos5-foot-left.stl', 2],
    ],
  ],
] as const)
  test(`parts that do not fit on one plate are offered one plate each: ${phrase}`, async () => {
    const ready = await prepareBlueprintPrint(phrase, read);
    assert.ok('prepared' in ready, JSON.stringify(ready));
    const full = finishPrintPart(ready.prepared, FULL, 'NERV-02');
    assert.equal(full.sliced, false);
    assert.equal(full.needsAnswer, true, 'the owner picks');
    assert.match(full.reply, says);
    assert.deepEqual(await offered(full.reply), parts);
    // Another failure is no question of room.
    const other = finishPrintPart(ready.prepared, new Error('the slicing base did not answer'), 'NERV-02');
    assert.equal(other.needsAnswer, undefined);
    assert.doesNotMatch(other.reply, /per part|per parte/u);
  });

test('more pieces than a plate takes are offered one plate per part too, when each part has room', async () => {
  const both = await prepareBlueprintPrint('stampa 30 piedini sx e 30 dx per Smoke', read);
  assert.ok('reply' in both);
  assert.equal(both.reply.needsAnswer, true);
  assert.match(both.reply.reply, /al massimo 50 pezzi.*un piatto per parte/u);
  assert.deepEqual(await offered(both.reply.reply), [
    ['aos5-foot-left.stl', 30],
    ['aos5-foot-right.stl', 30],
  ]);
  // One part with too many copies has no smaller plate to offer: fewer copies, as today.
  for (const phrase of ['stampa 60 piedini sx per Smoke', 'stampa 60 piedini sx e uno dx per Smoke']) {
    const one = await prepareBlueprintPrint(phrase, read);
    assert.ok('reply' in one);
    assert.equal(one.reply.needsAnswer, undefined, phrase);
    assert.match(one.reply.reply, /chiedi meno copie/u);
  }
});

test('copies of one part that do not fit: fewer copies, no plate per part', async () => {
  const ready = await prepareBlueprintPrint('stampa 8 piedini sx per Smoke', read);
  assert.ok('prepared' in ready, JSON.stringify(ready));
  const full = finishPrintPart(ready.prepared, FULL);
  assert.equal(full.needsAnswer, undefined);
  assert.match(full.reply, /non stanno su un solo piatto.*meno copie/u);
});
