import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { RpcFault } from '../src/rpc.ts';

// F-121-T05: a part file past the tools reply bound reaches NERV as a bound error (or a reply with no readable
// structured answer); the owner reads a plain reason, never the IPC wording.
const read =
  (bytesFail: () => never): GrantedRead =>
  async (_server, tool, args) => {
    if (tool === 'get_drone')
      return { drone: { name: 'Smoke', colour: 'orange', blueprint: { id: 'toy-quad', version: '5.1' } } };
    const part = { part: 'foot-left', name: 'foot', qty: 1, positions: ['m3'], material: 'TPU' };
    if (tool === 'blueprint_lookup') return { printed: [part] };
    if (args.bytesOf) bytesFail();
    return {
      ...part,
      side: 'left',
      printProfile: 'Test TPU 0.4',
      files: [{ name: 'foot-left.stl', sha256: 'sha256:x' }],
    };
  };

for (const [why, fail] of [
  [
    'the reply exceeds the IPC bound',
    () => {
      throw new RpcFault(-32005, 'Child response exceeds IPC bound.');
    },
  ],
  [
    'the structured answer was dropped for its size',
    () => {
      throw new Error('blueprints/part_file sent an answer NERV cannot read.');
    },
  ],
] as const) {
  test(`F-121-T05: an oversized part file says so plainly when ${why}`, { timeout: 10_000 }, async () => {
    const out = await prepareBlueprintPrint("print Smoke's left foot", read(fail));
    assert.ok('reply' in out);
    assert.equal(out.reply.sliced, false);
    assert.match(
      out.reply.reply,
      /^foot-left\.stl is too large to read through Blueprints \(limit about 3 MB\); nothing was sliced\.$/,
    );
    assert.doesNotMatch(out.reply.reply, /IPC/);
  });
}

// F-121-T07: a TPU part prints from the external spool; the reply said "TPU, AMS".
for (const [material, spool, external] of [
  ['TPU', 'external spool', true],
  ['PLA', 'AMS', false],
] as const) {
  test(`F-121-T07: a ${material} part from Blueprints names the ${spool}`, { timeout: 10_000 }, async () => {
    const bytes = Buffer.from('solid foot\nendsolid foot\n');
    const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const part = { part: 'foot-left', name: 'foot', qty: 1, positions: ['m3'], material };
    const out = await prepareBlueprintPrint("print Smoke's left foot", async (_server, tool, args) => {
      if (tool === 'get_drone')
        return { drone: { name: 'Smoke', colour: 'orange', blueprint: { id: 'toy-quad', version: '5.1' } } };
      if (tool === 'blueprint_lookup') return { printed: [part] };
      const files = [{ name: 'foot-left.stl', sha256, ...(args.bytesOf ? { base64: bytes.toString('base64') } : {}) }];
      return { ...part, side: 'left', printProfile: 'Test 0.4', files };
    });
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.match(out.prepared.plan, new RegExp(`\\(${material}, orange, ${spool}, temperatures from the profile\\)`));
    assert.equal(out.prepared.externalSpool, external);
  });
}

// F-121-T06: "stampa un piedino sx e uno dx per Smoke": several parts, Italian part words and counts, one plate.
// An invented AOS 5 blueprint: a left and a right foot (two of each on the drone) and a PLA antenna mount.
const FOOT_LEFT = Buffer.from('solid foot-left\nendsolid foot-left\n');
const FOOT_RIGHT = Buffer.from('solid foot-right\nendsolid foot-right\n');
const MOUNT = Buffer.from('solid mount\nendsolid mount\n');
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const AOS5: Record<string, { side: string; material: string; profile: string; file: string; bytes: Buffer }> = {
  'aos5-foot-left': {
    side: 'left',
    material: 'TPU',
    profile: 'Test TPU 0.4',
    file: 'aos5-foot-left.stl',
    bytes: FOOT_LEFT,
  },
  'aos5-foot-right': {
    side: 'right',
    material: 'TPU',
    profile: 'Test TPU 0.4',
    file: 'aos5-foot-right.stl',
    bytes: FOOT_RIGHT,
  },
  'aos5-antenna-mount': {
    side: 'none',
    material: 'PLA',
    profile: 'Test PLA 0.4',
    file: 'aos5-antenna-mount.stl',
    bytes: MOUNT,
  },
};
const aos5: GrantedRead = async (_server, tool, args) => {
  if (tool === 'get_drone')
    return { drone: { name: 'Smoke', colour: 'black', blueprint: { id: 'aos5', version: '1.0' } } };
  const printed = Object.keys(AOS5).map((part) => ({
    part,
    name: part === 'aos5-antenna-mount' ? 'AOS 5 antenna mount' : 'AOS 5 foot',
    qty: part === 'aos5-antenna-mount' ? 1 : 2,
    positions: [],
    material: AOS5[part]!.material,
  }));
  if (tool === 'blueprint_lookup') return { printed };
  const p = AOS5[String(args.part)]!;
  const base = printed.find((x) => x.part === args.part)!;
  return {
    ...base,
    side: p.side,
    printProfile: p.profile,
    files: [
      {
        name: p.file,
        sha256: `sha256:${hash(p.bytes)}`,
        ...(args.bytesOf ? { base64: p.bytes.toString('base64') } : {}),
      },
    ],
  };
};
const left = { file: 'blueprints/aos5/aos5-foot-left.stl', sha256: hash(FOOT_LEFT), bytes: FOOT_LEFT.length };
const right = { file: 'blueprints/aos5/aos5-foot-right.stl', sha256: hash(FOOT_RIGHT), bytes: FOOT_RIGHT.length };

for (const [phrase, l, r] of [
  ['stampa un piedino sx e uno dx per Smoke', 1, 1],
  ['stampa un piedino sx e uno dx per Smoke, anche 2 copie', 2, 2],
  ['stampa un piedino sx e uno dx per Smoke 2 copie', 2, 2],
  ['stampa due piedini sx e dx per Smoke', 2, 2],
  ['stampa 2 piedini sx e dx per Smoke', 2, 2],
  ['stampa un piedino sx e due dx per Smoke', 1, 2],
  ['stampa un braccetto sinistro e uno destro per Smoke', 1, 1],
  ['stampa entrambi i piedini di Smoke', 2, 2],
  ['stampa tutti e due i braccetti di Smoke, due copie', 2, 2],
  ['stampa i piedi sinistro e destro di Smoke', 2, 2],
  ['print two left feet and two right feet for Smoke', 2, 2],
  ['print one left arm guard and one right arm guard for Smoke', 1, 1],
  ['print both arms for Smoke x3', 3, 3],
] as const) {
  test(`F-121-T06: "${phrase}" puts ${l} left and ${r} right AOS 5 feet on one plate`, async () => {
    const out = await prepareBlueprintPrint(phrase, aos5);
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request, plan } = out.prepared;
    assert.deepEqual(request.part, left);
    assert.equal(request.copies ?? 1, l);
    assert.deepEqual(request.others, [{ ...right, copies: r }]);
    assert.equal(request.prints, 1, 'one plate, printed once');
    assert.equal(request.profileName, 'Test TPU 0.4');
    assert.ok(Array.isArray(out.content) && out.content.length === 2, 'both part files are read');
    assert.deepEqual(out.content, [FOOT_LEFT, FOOT_RIGHT]);
    assert.match(plan, new RegExp(`AOS 5 foot \\(left\\) x${l} and AOS 5 foot \\(right\\) x${r} for Smoke`));
    assert.match(plan, /one plate/);
  });
}

test('F-121-T06: "stampa tre braccetti destri per Smoke" puts three right feet on one plate', async () => {
  const out = await prepareBlueprintPrint('stampa tre braccetti destri per Smoke', aos5);
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, right);
  assert.equal(out.prepared.request.copies, 3);
  assert.equal(out.prepared.request.others, undefined);
  assert.equal(out.prepared.request.prints, 1);
  assert.match(out.prepared.plan, /AOS 5 foot \(right\) x3 for Smoke/);
});

test('F-121-T06: parts with different profiles are not put on one plate; NERV asks back', async () => {
  const out = await prepareBlueprintPrint('print a left foot and an antenna mount for Smoke', aos5);
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
  assert.match(out.reply.reply, /Test TPU 0\.4/);
  assert.match(out.reply.reply, /Test PLA 0\.4/);
  assert.match(out.reply.reply, /one plate/);
});

test('F-121-T06: an unknown part among several asks back and slices nothing', async () => {
  const out = await prepareBlueprintPrint('stampa un piedino sx e una elica per Smoke', aos5);
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
  assert.match(out.reply.reply, /elica/);
});
