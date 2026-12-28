import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { slicedPlateRefusal } from '../src/print-answer.ts';

// B-497-T02: fleet.print asks which bumper; the owner answers; the next fleet.print slices ONE plate with every part
// of the original request, not only the answered one. An invented Smoke with a fin and two bumpers, all TPU.
const PARTS = [
  { part: 'gps-buzzer-fin', name: 'GPS buzzer fin' },
  { part: 'o4-antennas-back-bumper', name: 'O4 antennas, back bumper' },
  { part: 'aos5-camera-bumper', name: 'AOS 5 camera bumper' },
];
const bytes = (part: string) => Buffer.from(`solid ${part}\nendsolid ${part}\n`);
const smoke: GrantedRead = async (_server, tool, args) => {
  if (tool === 'get_drone')
    return { drone: { name: 'Smoke', colour: 'black', blueprint: { id: 'aos-5', version: '5.1' } } };
  const printed = PARTS.map((p) => ({ ...p, qty: 1, positions: [], material: 'TPU' }));
  if (tool === 'blueprint_lookup') return { printed };
  const p = printed.find((x) => x.part === args.part)!;
  const b = bytes(p.part);
  return {
    ...p,
    side: 'none',
    printProfile: 'Generic TPU',
    files: [
      {
        name: `${p.part}.stl`,
        sha256: `sha256:${createHash('sha256').update(b).digest('hex')}`,
        ...(args.bytesOf ? { base64: b.toString('base64') } : {}),
      },
    ],
  };
};

test('B-497-T02: a second fleet.print after a sliced plate is refused with printer.start for its lanPrint', () => {
  const sliced = { tool: 'fleet.print', outcome: 'grant', result: { sliced: true, lanPrint: { gcode3mfPath: 'x' } } };
  assert.match(slicedPlateRefusal('fleet.print', [sliced]) ?? '', /propose printer\.start for its lanPrint/);
  assert.equal(slicedPlateRefusal('printer.start', [sliced]), undefined);
  assert.equal(slicedPlateRefusal('fleet.print', [{ ...sliced, result: { sliced: false } }]), undefined);
  assert.equal(slicedPlateRefusal('fleet.print', []), undefined);
});

const phrase = 'stampa la pinna e il paraurti di Smoke';

test('B-497-T02: the request alone asks which bumper', async () => {
  const out = await prepareBlueprintPrint(phrase, smoke);
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
});

for (const answer of ['paraurti posteriore', 'quello posteriore', 'il posteriore', 'posteriore']) {
  test(`B-497-T02: the answer "${answer}" keeps the fin: one plate with the fin and the back bumper`, async () => {
    const out = await prepareBlueprintPrint(phrase, smoke, answer);
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const file = (part: string) => {
      const b = bytes(part);
      return {
        file: `blueprints/aos-5/${part}.stl`,
        sha256: createHash('sha256').update(b).digest('hex'),
        bytes: b.length,
      };
    };
    assert.deepEqual(request.part, file('gps-buzzer-fin'));
    assert.deepEqual(request.others, [{ ...file('o4-antennas-back-bumper'), copies: 1 }]);
    assert.equal(request.prints, 1);
  });
}

// The owner's own answer of the record: "X per Y" names Y's piece of the request, and "sì" names nothing.
test('B-497-T02: "sì il X per la pinna e il Y per il retro" puts each part in its place: one plate', async () => {
  const answer = 'sì il GPS buzzer fin per la pinna e il back bumper per il retro';
  const out = await prepareBlueprintPrint('stampa la pinna e il retro di Smoke', smoke, answer);
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.equal(out.prepared.label?.parts, 'GPS buzzer fin x1 and O4 antennas, back bumper x1');
});

test('B-497-T02: "the rear bumper for Smoke" names the drone, not a piece of the request', async () => {
  const out = await prepareBlueprintPrint('print the fin and the bumper for Smoke', smoke, 'the rear bumper for Smoke');
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.equal(out.prepared.label?.parts, 'GPS buzzer fin x1 and O4 antennas, back bumper x1');
});
