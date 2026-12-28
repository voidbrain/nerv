import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { grantedRead, prepareBlueprintPrint, wantedParts, type GrantedRead } from '../src/blueprint-print.ts';
import { printRequestRoute, withNotes } from '../src/print-route.ts';
import { startPrintText } from '../src/print-plate.ts';
import { finishPrintPart } from '../src/print-job.ts';
import { askedStart, readyPlate, startQuestion } from '../src/print-question.ts';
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
      throw new Error('blueprints/part_file sent an answer too large to read.');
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
  // B-481-T02: was 2 and 2; the owner decided on 2026-12-24 that "entrambi i piedini" is one left and one right.
  ['stampa entrambi i piedini di Smoke', 1, 1],
  ['stampa i piedi sinistro e destro di Smoke', 2, 2],
  ['print two left feet and two right feet for Smoke', 2, 2],
  ['print one left arm guard and one right arm guard for Smoke', 1, 1],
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
    // B-455-T02: the plan follows the request's language.
    if (phrase.startsWith('stampa')) {
      assert.match(
        plan,
        new RegExp(`piedino sinistro \\(AOS 5 foot\\) x${l} e piedino destro \\(AOS 5 foot\\) x${r} per Smoke`),
      );
      assert.match(plan, /un piatto/);
    } else {
      assert.match(plan, new RegExp(`AOS 5 foot \\(left\\) x${l} and AOS 5 foot \\(right\\) x${r} for Smoke`));
      assert.match(plan, /one plate/);
    }
  });
}

test('F-121-T06: "stampa tre braccetti destri per Smoke" puts three right feet on one plate', async () => {
  const out = await prepareBlueprintPrint('stampa tre braccetti destri per Smoke', aos5);
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, right);
  assert.equal(out.prepared.request.copies, 3);
  assert.equal(out.prepared.request.others, undefined);
  assert.equal(out.prepared.request.prints, 1);
  assert.match(out.prepared.plan, /^piedino destro \(AOS 5 foot\) x3 per Smoke/);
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

// Smoke as Blueprints serves it on 2026-12-19 (aos-5 5.1): the left and the right foot (two of each on the drone) and
// the GPS buzzer fin, all TPU; part names and ids as Blueprints keeps them, file contents invented.
interface FixturePart {
  part: string;
  name: string;
  side: 'left' | 'right' | 'none';
  qty: number;
  aliases?: string[];
}
const smokeRead = (parts: FixturePart[]): GrantedRead => {
  const bytes = (part: string) => Buffer.from(`solid ${part}\nendsolid ${part}\n`);
  return async (_server, tool, args) => {
    if (tool === 'get_drone')
      return { drone: { name: 'Smoke', colour: 'black', blueprint: { id: 'aos-5', version: '5.1' } } };
    const printed = parts.map((p) => ({
      part: p.part,
      name: p.name,
      qty: p.qty,
      positions: [],
      material: 'TPU',
      ...(p.aliases ? { aliases: p.aliases } : {}),
    }));
    if (tool === 'blueprint_lookup') return { printed };
    const p = parts.find((x) => x.part === args.part)!;
    const b = bytes(p.part);
    return {
      ...printed.find((x) => x.part === args.part)!,
      side: p.side,
      printProfile: 'Generic TPU',
      files: [
        {
          name: `${p.part}.stl`,
          sha256: `sha256:${hash(b)}`,
          ...(args.bytesOf ? { base64: b.toString('base64') } : {}),
        },
      ],
    };
  };
};
const SMOKE: FixturePart[] = [
  { part: 'aos5-foot-left', name: 'AOS 5 foot, left', side: 'left', qty: 2 },
  { part: 'aos5-foot-right', name: 'AOS 5 foot, right', side: 'right', qty: 2 },
  { part: 'gps-buzzer-fin', name: 'GPS buzzer fin', side: 'none', qty: 1 },
];
const smokeFile = (part: string) => {
  const b = Buffer.from(`solid ${part}\nendsolid ${part}\n`);
  return { file: `blueprints/aos-5/${part}.stl`, sha256: hash(b), bytes: b.length };
};

// B-455-T01: sortie S-CF2B: "stampa i piedini di Smoke" asked which foot. A plural part word with no side means the
// pair: one left and one right; a count doubles both; a singular word with no side still asks.
for (const [phrase, copies] of [
  ['stampa i piedini di Smoke', 1],
  ['stampa i piedi di Smoke', 1],
  ['stampa i braccetti di Smoke', 1],
  ['print the feet for Smoke', 1],
  ['stampa i piedini di Smoke, due copie', 2],
] as const) {
  test(`B-455-T01: "${phrase}" prepares the left and the right foot, ${copies} each`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE));
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.deepEqual(out.prepared.request.part, smokeFile('aos5-foot-left'));
    assert.equal(out.prepared.request.copies ?? 1, copies);
    assert.deepEqual(out.prepared.request.others, [{ ...smokeFile('aos5-foot-right'), copies }]);
    assert.equal(out.prepared.request.prints, 1);
  });
}

test('B-455-T01: a singular part word with no side still asks which one', async () => {
  const out = await prepareBlueprintPrint('print the foot for Smoke', smokeRead(SMOKE));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
  assert.match(out.reply.reply, /AOS 5 foot, left \(left\).*AOS 5 foot, right \(right\)/);
});

// B-455-T02: an Italian request gets the blueprint print questions in Italian; an English one keeps English.
test('B-455-T02: "stampa il piedino di Smoke" asks which one in Italian', async () => {
  const out = await prepareBlueprintPrint('stampa il piedino di Smoke', smokeRead(SMOKE));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
  assert.match(out.reply.reply, /^"piedino" corrisponde a più parti stampate di Smoke \(aos-5 5\.1\): .*Quale\?$/);
});

test('B-455-T02: an unknown part in an Italian request is asked back in Italian', async () => {
  const out = await prepareBlueprintPrint("stampa l'elica di Smoke", smokeRead(SMOKE));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.match(
    out.reply.reply,
    /^Smoke \(aos-5 5\.1\) non ha la parte stampata "elica" in Blueprints\. Le sue parti stampate: .*Quale\?$/,
  );
});

test('B-455-T02: the same question in an English request stays in English', async () => {
  const out = await prepareBlueprintPrint("print Smoke's propeller", smokeRead(SMOKE));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.match(out.reply.reply, /^Smoke \(aos-5 5\.1\) has no printed part "propeller" in Blueprints\./);
});

// F-121-T06 (owner 2026-12-18): "una coppia di piedini", "un paio di piedini", "a pair of feet": the left and right foot.
for (const phrase of [
  'stampa una coppia di piedini per Smoke',
  'stampa un paio di piedini per Smoke',
  'print a pair of feet for Smoke',
]) {
  test(`F-121-T06: "${phrase}" prepares one left and one right foot`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE));
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.deepEqual(out.prepared.request.part, smokeFile('aos5-foot-left'));
    assert.equal(out.prepared.request.copies ?? 1, 1);
    assert.deepEqual(out.prepared.request.others, [{ ...smokeFile('aos5-foot-right'), copies: 1 }]);
  });
}

// B-481-T01 (owner 2026-12-20): "due piedini" is two feet, one left and one right; "quattro piedini" two of each; a
// singular article after a counted piece means one, so the count does not carry into "la pinna"; the pair meaning
// comes only from coppia/coppie and paio/paia; an odd count on a plural word with no side asks which side.
const plateOf = (request: { part: unknown; copies?: number; others?: { file: string; copies: number }[] }) => [
  request.part,
  ...(request.others ?? []),
];
for (const [phrase, left, right, fin] of [
  ['stampa due piedini e la pinna di Smoke', 1, 1, 1],
  ['stampa quattro piedini di Smoke', 2, 2, 0],
  ['stampa due piedini e una pinna di Smoke', 1, 1, 1],
  ['stampa due piedini sx e dx e la pinna di Smoke', 2, 2, 1],
  ['stampa due coppie di piedini e la pinna di Smoke', 2, 2, 1],
  ['stampa due paia di piedini e la pinna di Smoke', 2, 2, 1],
  ['stampa una coppia di piedini e una pinna di Smoke', 1, 1, 1],
  ['stampa un piedino sx, un piedino dx e una pinna di Smoke', 1, 1, 1],
] as const) {
  test(`B-481-T01: "${phrase}" prepares ${left} left, ${right} right and ${fin} fin`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const want = [
      { ...smokeFile('aos5-foot-left'), copies: left },
      { ...smokeFile('aos5-foot-right'), copies: right },
      ...(fin ? [{ ...smokeFile('gps-buzzer-fin'), copies: fin }] : []),
    ];
    assert.deepEqual(
      plateOf(request).map((p, i) => ({
        ...(p as object),
        copies: i === 0 ? (request.copies ?? 1) : (p as { copies: number }).copies,
      })),
      want,
    );
    assert.equal(request.prints, 1);
  });
}

// Review of #2415: any article stops the count, not only "il", "lo", "la"; a plural one or "the" leaves it unset.
for (const [phrase, left, right, fin] of [
  ['stampa quattro pinne e i piedini di Smoke', 1, 1, 4],
  ['print four fins and the feet for Smoke', 1, 1, 4],
  ['stampa tre pinne e i piedini di Smoke', 1, 1, 3],
  ['print three fins and the feet for Smoke', 1, 1, 3],
  ['print two feet and the fin for Smoke', 1, 1, 1],
  ['stampa due piedini e le pinne di Smoke', 1, 1, 1],
] as const) {
  test(`B-481-T01: "${phrase}" prepares ${left} left, ${right} right and ${fin} fin(s)`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const copies = Object.fromEntries([
      [(request.part as { file: string }).file, request.copies ?? 1],
      ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies]),
    ]);
    assert.deepEqual(copies, {
      [smokeFile('aos5-foot-left').file]: left,
      [smokeFile('aos5-foot-right').file]: right,
      [smokeFile('gps-buzzer-fin').file]: fin,
    });
  });
}
// B-615: a piece with its own part words keeps its own count: with no article, a singular word is one.
test('B-481-T01: a count does not carry into a piece with an article or its own part words', () => {
  for (const [article, count] of [
    ['il ', 1],
    ['lo ', 1],
    ['la ', 1],
    ["l'", 1],
    ['l’', 1],
    ['i ', undefined],
    ['gli ', undefined],
    ['le ', undefined],
    ['the ', undefined],
    ['', 1],
  ] as const) {
    const [first, second] = wantedParts(`due piedini e ${article}antenna`);
    assert.equal(first!.count, 2);
    assert.deepEqual(second!.words, ['antenna'], article);
    assert.equal(second!.count, count, article);
  }
});

test('B-481-T01: an odd count on a plural part word with no side asks which side', async () => {
  const out = await prepareBlueprintPrint('stampa tre piedini di Smoke', smokeRead(SMOKE));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
});

// B-457-T01: part nicknames come from Blueprints' blueprint_lookup; NERV matches them as it matches the name.
test('B-457-T01: a nickname blueprint_lookup lists for a part finds it', async () => {
  const parts: FixturePart[] = [
    ...SMOKE,
    { part: 'aos5-camera-bumper', name: 'AOS 5 camera bumper', side: 'none', qty: 1, aliases: ['paraurti', 'musetto'] },
  ];
  const out = await prepareBlueprintPrint('stampa il musetto di Smoke', smokeRead(parts));
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, smokeFile('aos5-camera-bumper'));
  assert.equal(out.prepared.request.others, undefined);
});

// B-457-T01, owner 2026-12-19: "stampa la pinna di Smoke": the GPS buzzer fin, also while Blueprints serves no aliases.
for (const phrase of ['stampa la pinna di Smoke', 'print the fin for Smoke']) {
  test(`B-457-T01: "${phrase}" prepares the GPS buzzer fin`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE));
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.deepEqual(out.prepared.request.part, smokeFile('gps-buzzer-fin'));
    assert.equal(out.prepared.request.copies ?? 1, 1);
    assert.equal(out.prepared.request.others, undefined);
  });
}

// B-457-T01 review (#2049): aliases that are not a list of words are ignored, never a crash.
for (const aliases of ['pinna', 42, { it: 'pinna' }, [null, 7]] as unknown[]) {
  test(`B-457-T01: aliases ${JSON.stringify(aliases)} from Blueprints are ignored`, async () => {
    const parts = SMOKE.map((p) => (p.part === 'gps-buzzer-fin' ? { ...p, aliases: aliases as string[] } : p));
    const out = await prepareBlueprintPrint('stampa la pinna di Smoke', smokeRead(parts));
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.deepEqual(out.prepared.request.part, smokeFile('gps-buzzer-fin'));
  });
}

test('B-483: a print request sent to the raw FPVBuddy or Blueprints reads becomes fleet.print with the owner words only', () => {
  const ready = () => true;
  for (const phrase of ['stampa una coppia di piedini di smoke', 'stampa la pinna di smoke'])
    for (const tool of [
      'fpvbuddy.get_drone',
      'fpvbuddy.list_drones',
      'blueprints.blueprint_lookup',
      'blueprints.part_file',
    ])
      assert.deepEqual(printRequestRoute(phrase, tool, ready), { tool: 'fleet.print', args: { phrase } }, tool);
  // Other tools, requests that are not print phrases and a setup without the read grants stay as the planner said.
  assert.equal(printRequestRoute('stampa la pinna di smoke', 'fleet.chat', ready), undefined);
  assert.equal(printRequestRoute('stampa la pinna di smoke', 'blueprints.bom', ready), undefined);
  assert.equal(printRequestRoute('quali parti ha Smoke?', 'fpvbuddy.get_drone', ready), undefined);
  assert.equal(
    printRequestRoute('stampa la pinna di smoke', 'fpvbuddy.get_drone', () => false),
    undefined,
  );
  assert.equal(printRequestRoute(`stampa la pinna di ${'x'.repeat(500)}`, 'fpvbuddy.get_drone', ready), undefined);
});

// B-483-T02 (owner 2026-12-28, sortie S-6864): he asked for the fin and the antennas, and the planner sent
// fleet.print "stampa la pinna di Smoke".
test('B-483-T02: the first fleet.print of a request carries the words of the owner when the planner changed them', () => {
  const ready = () => true;
  const route = (request: string, phrase: unknown, more: object = {}, first = true) =>
    printRequestRoute(request, 'fleet.print', ready, { args: { phrase, ...more }, first });
  for (const [request, phrase] of [
    ['stampa la pinna e le antenne di Smoke', 'stampa la pinna di Smoke'],
    ['per favore stampa la pinna e le antenne di smoke', 'stampa la pinna di Smoke'],
    ["print Smoke's fin and two left feet", "print Smoke's fin"],
    ['stampa tre pinne di Smoke', 'print the fin of Smoke'],
    ['stampa pinna e antenne Smoke', 'stampa la pinna di Smoke'],
  ] as const)
    assert.deepEqual(route(request, phrase), { tool: 'fleet.print', args: { phrase: request } }, request);
  // The same words need no change.
  assert.equal(route('stampa la pinna di Smoke', 'stampa la pinna di Smoke'), undefined);
  // The planner knows more than the words: what "quella" is, the parts of two drones, the rest of the sentence.
  for (const [request, phrase] of [
    ['stampa anche quella di Butter', 'stampa la pinna di Butter'],
    ['print it for Butter too', 'print the fin for Butter'],
    ['stampa la pinna di Smoke e due piedini di Butter', 'stampa la pinna di Smoke'],
    ['stampa la pinna di Smoke e due piedini di Butter', 'stampa due piedini di Butter'],
    ["print Smoke's fin and Butter's left foot", "print Smoke's fin"],
    ['stampa la pinna di Smoke e dimmi che batteria usa', 'stampa la pinna di Smoke'],
    ['quali parti ha Smoke?', 'stampa la pinna di Smoke'],
    ['stampa la lista dei droni di Marco', 'stampa la pinna di Marco'],
  ] as const)
    assert.equal(route(request, phrase), undefined, request);
  // A later fleet.print of the request answers what NERV said, and one with another argument is not its first words.
  assert.equal(route('stampa la pinna e le antenne di Smoke', 'stampa la pinna di Smoke', {}, false), undefined);
  assert.equal(route('stampa la pinna gps di Smoke', 'stampa la pinna di Smoke', { answer: 'gps' }), undefined);
  assert.equal(
    printRequestRoute('stampa la pinna e le antenne di Smoke', 'fleet.print', () => false, {
      args: { phrase: 'stampa la pinna di Smoke' },
      first: true,
    }),
    undefined,
  );
});

// B-483-T03: a courtesy, a question or a wish around the print sentence loses no part, and a wish NERV does not follow
// is told.
test('B-483-T03: words around a print sentence reach fleet.print with every part named', () => {
  const ready = () => true;
  const route = (request: string, phrase = 'stampa la pinna di Smoke', tool = 'fleet.print') =>
    printRequestRoute(request, tool, ready, { args: { phrase }, first: true });
  const fin = 'stampa la pinna e le antenne di Smoke';
  for (const [request, phrase] of [
    [`ok ${fin}`, fin],
    [`puoi stampare la pinna e le antenne di Smoke?`, 'stampare la pinna e le antenne di Smoke'],
    [`${fin} grazie`, fin],
    [`ciao, ${fin}, per favore`, fin],
    ["can you print Smoke's fin and two left feet please", "print Smoke's fin and two left feet"],
  ] as const)
    assert.deepEqual(route(request, "print Smoke's fin"), { tool: 'fleet.print', args: { phrase } }, request);
  // The raw reads of the planner give way to the cleaned sentence too.
  assert.deepEqual(route('ok stampa la pinna di Smoke', undefined, 'fpvbuddy.get_drone'), {
    tool: 'fleet.print',
    args: { phrase: 'stampa la pinna di Smoke' },
  });
  // A wish NERV does not follow is cut from the phrase and told, even when the planner's phrase had every part.
  for (const [request, phrase, told] of [
    [`${fin} in nero`, fin, /«in nero»/],
    [`${fin} con le ultime revisioni`, fin, /«con le ultime revisioni»/],
    [`${fin} in nero grazie`, fin, /«in nero»/],
    ['stampa la pinna di Smoke in nero', 'stampa la pinna di Smoke', /«in nero»/],
    ['print the fin and the antennas of Smoke in black', 'print the fin and the antennas of Smoke', /"in black"/],
    ['print the fin of Smoke with the latest revisions', 'print the fin of Smoke', /"with the latest revisions"/],
  ] as const) {
    const routed = route(request);
    assert.deepEqual(routed?.args, { phrase }, request);
    assert.match(routed?.told ?? '', told, request);
  }
  assert.equal(route(fin)?.told, undefined);
  // The requests that stay with the planner stay with it.
  for (const request of [
    'ok stampa anche quella di Butter',
    'puoi stampare la pinna di Smoke e due piedini di Butter?',
    'ok quali parti ha Smoke?',
    'ok stampa la lista dei droni di Marco',
  ])
    assert.equal(route(request), undefined, request);
  // The reply of the request that ran fleet.print starts with that line; another request's reply does not.
  const reply = 'Ho preparato la pinna.';
  const [ran, other] = [[{}, { tool: 'fleet.print' }], [{ tool: 'fpvbuddy.get_drone' }]];
  assert.match(withNotes('stampa la pinna di Smoke in nero', reply, ran), /^Non posso.*«in nero»/);
  assert.equal(withNotes('stampa la pinna di Smoke in nero', reply, other), reply);
  assert.equal(withNotes('stampa la pinna di Smoke', reply, ran), reply);
  assert.match(withNotes('stampa la pinna di Smoke in nero', reply, ran, 'Da solo.'), /^Da solo\.\n\nNon posso/);
  assert.equal(withNotes('stampa la pinna di Smoke', reply, other, false), reply);
  // The same words with nothing around them and nothing changed need no route.
  assert.equal(route('stampa la pinna di Smoke'), undefined);
});

test('B-483 review: a print request in the listing sense keeps the raw reads the planner chose', () => {
  for (const phrase of ['stampa la lista dei droni di Marco', 'print the parts list of Smoke', 'print my drones list'])
    for (const tool of ['fpvbuddy.get_drone', 'fpvbuddy.list_drones', 'blueprints.blueprint_lookup'])
      assert.equal(
        printRequestRoute(phrase, tool, () => true),
        undefined,
        `${phrase} / ${tool}`,
      );
});

// B-497-T01 (owner sortie S-D9F4, 2026-12-20): printer.start's arguments carried only a hashed path, so Casper and the
// owner's card could not tell which parts or drone the file holds. The lanPrint arguments name them from the slice.
test('B-497-T01: the printer.start arguments name the plate parts, the drone and each part file SHA-256', async () => {
  const out = await prepareBlueprintPrint('stampa un piedino sx e uno dx per Smoke', aos5);
  assert.ok('prepared' in out, JSON.stringify(out));
  const reply = finishPrintPart(out.prepared, {
    outputPath: 'prints-out/x.gcode.3mf',
    profileName: 'Test TPU 0.4',
    estimate: { printTimeText: '42m' },
    lanPrinter: true,
  });
  assert.deepEqual(reply.lanPrint, {
    gcode3mfPath: 'prints-out/x.gcode.3mf',
    // B-497-T05: the material alone, as the sliced file names it; the colour is its own value.
    material: 'TPU',
    colour: 'black',
    parts: 'AOS 5 foot (left) x1 and AOS 5 foot (right) x1',
    drone: 'Smoke (aos5 1.0)',
    sha256: `${hash(FOOT_LEFT)}, ${hash(FOOT_RIGHT)}`,
  });
});

// B-497 (owner 2026-12-20): "retro", "culo" and "antenne" name the O4 antennas back bumper, "pinna" the GPS buzzer
// fin; a two-part request with them is one plate with no question back. The camera bumper must not match "retro".
const SMOKE_BACK: FixturePart[] = [
  ...SMOKE,
  { part: 'o4-antennas-back-bumper', name: 'O4 antennas, back bumper', side: 'none', qty: 1 },
  { part: 'aos5-camera-bumper', name: 'AOS 5 camera bumper', side: 'none', qty: 1 },
];
for (const phrase of [
  'stampa la pinna e il retro di smoke',
  'stampa la pinna e il culo di Smoke',
  'stampa la pinna e le antenne di Smoke',
  'print the fin and the back of Smoke',
]) {
  test(`B-497: "${phrase}" puts the GPS buzzer fin and the back bumper on one plate`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    assert.deepEqual(request.part, smokeFile('gps-buzzer-fin'));
    assert.deepEqual(request.others, [{ ...smokeFile('o4-antennas-back-bumper'), copies: 1 }]);
    assert.equal(request.prints, 1);
  });
}

// B-615 (owner 2026-12-24, "italian phrase had understanding problems"): the bumper words, "the new one" and words that
// only describe the part. [part ids, in the order asked]
const FIN = 'gps-buzzer-fin';
const BACK = 'o4-antennas-back-bumper';
const CAMERA = 'aos5-camera-bumper';
for (const [phrase, parts] of [
  ['stampa il paraurti posteriore di Smoke', [BACK]],
  ['stampa il paraurti anteriore di Smoke', [CAMERA]],
  ['stampa il paraurti della camera di Smoke', [CAMERA]],
  ['print the rear bumper for Smoke', [BACK]],
  ['print the front bumper for Smoke', [CAMERA]],
  ['stampa la pinna nuova di Smoke', [FIN]],
  ['stampa la nuova pinna di Smoke', [FIN]],
  ["stampa l'ultima versione della pinna di Smoke", [FIN]],
  ['stampa la pinna con il letto per il gps di Smoke', [FIN]],
  ['stampa la pinna verde di Smoke', [FIN]],
  ['print the new fin for Smoke', [FIN]],
  ['print the latest version of the fin for Smoke', [FIN]],
  ['print the fin with the gps bed for Smoke', [FIN]],
  ['stampa la pinna con il letto per il gps e le antenne di Smoke', [FIN, BACK]],
  ['stampa la versione nuova della pinna di Smoke', [FIN]],
  ["print Smoke's green fin", [FIN]],
  ['stampa la pinna nuova e il paraurti posteriore di Smoke', [FIN, BACK]],
  ['print the new fin and the rear bumper for Smoke', [FIN, BACK]],
  ['stampa i piedini nuovi di Smoke', ['aos5-foot-left', 'aos5-foot-right']],
] as const) {
  test(`B-615: "${phrase}" prepares ${parts.join(' and ')}, on one plate`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const [first, ...others] = parts.map(smokeFile);
    assert.deepEqual(request.part, first);
    assert.equal(request.copies ?? 1, 1);
    assert.deepEqual(
      request.others ?? [],
      others.map((o) => ({ ...o, copies: 1 })),
    );
    assert.equal(request.prints, 1);
  });
}

// Review of #2637: only a short list of harmless words is ignored; any other word no part has is asked back, with the
// part it could be. [phrase, the words the question names]
for (const [group, phrases] of Object.entries({
  'a part left out is not printed': [
    ['print everything except the fin for Smoke', 'everything", "except'],
    ['print all but the fin for Smoke', 'all", "but'],
    ['stampa tutto tranne la pinna di Smoke', 'tutto", "tranne'],
  ],
  'a second drone is not ignored': [
    ['stampa la pinna di Smoke e il retro di Blaze', 'smoke'],
    ['stampa la pinna di Smoke per Blaze', 'smoke'],
    ['print Blaze fin for Smoke', 'blaze'],
    // A drone may have a colour's name.
    ['stampa la pinna di Nero e il retro di Blaze', 'nero'],
  ],
  'an older or another one is not the one on file': [
    ['stampa la pinna vecchia di Smoke', 'vecchia'],
    ['stampa la pinna penultima di Smoke', 'penultima'],
    ['stampa la pinna (vecchia) di Smoke', '(vecchia)'],
    ['stampa la pinna due di Smoke', 'due'],
    ['stampa la pinna versione 2 di Smoke', 'versione", "2'],
    ["stampa l'altra pinna di Smoke", 'altra'],
    ['print the second fin for Smoke', 'second'],
    ['print the earlier fin for Smoke', 'earlier'],
  ],
  'without, in any words': [
    ['stampa la pinna senza il letto di Smoke', 'senza", "letto'],
    ['stampa la pinna priva del letto di Smoke', 'priva", "letto'],
    ['stampa la pinna tranne il letto di Smoke', 'tranne", "letto'],
    ['print the bedless fin for Smoke', 'bedless'],
  ],
  'another object is not the part it belongs to': [
    ['stampa il supporto gps di Smoke', 'supporto'],
    ['print the fin cover for Smoke', 'cover'],
    ['print the gps mount for Smoke', 'mount'],
    ['print the cover of the fin for Smoke', 'cover'],
    ['print the front rear bumper for Smoke', 'front'],
  ],
  'a description with "e" is not one more part': [
    ['stampa la pinna con il letto e le antenne di Smoke', 'con", "letto'],
    ['print the fin with a bed for the gps and the buzzer for Smoke', 'with", "a", "bed", "for'],
  ],
})) {
  test(`B-615: ${group}: NERV asks, and slices nothing`, async () => {
    for (const [phrase, said] of phrases as [string, string][]) {
      const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
      assert.ok('reply' in out, `${phrase}: ${JSON.stringify(out)}`);
      assert.equal(out.reply.needsAnswer, true, phrase);
      assert.ok(out.reply.reply.includes(`"${said}"`), `${phrase}: ${out.reply.reply}`);
    }
  });
}

test('B-615: the question names the part it could be, in the language of the request', async () => {
  const it = await prepareBlueprintPrint('stampa la pinna penultima di Smoke', smokeRead(SMOKE_BACK));
  assert.ok('reply' in it);
  assert.equal(
    it.reply.reply,
    'Intendi pinna (GPS buzzer fin) di Smoke (aos-5 5.1)? Non conosco "penultima". Non ho preparato niente.',
  );
  const en = await prepareBlueprintPrint('print the prior fin for Smoke', smokeRead(SMOKE_BACK));
  assert.ok('reply' in en);
  assert.equal(
    en.reply.reply,
    'Do you mean GPS buzzer fin of Smoke (aos-5 5.1)? I do not know "prior". Nothing was prepared.',
  );
});

for (const phrase of [
  'stampa la pinna con il letto per il gps e il buzzer di Smoke',
  'stampa la pinna nuova, due copie, di Smoke',
  'stampa i piedini e il piedino sx di Smoke',
  'print the fin and the new fin for Smoke',
]) {
  test(`B-615: "${phrase}" names a part twice: NERV asks how many`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.equal(out.reply.needsAnswer, true);
    assert.match(out.reply.reply, /più di una volta.*Quanti|more than once.*How many/);
  });
}

// The two words of another part, or a part that has no bed: none fits.
for (const phrase of [
  'stampa la pinna posteriore di Smoke',
  'stampa il piedino sx con il letto per il gps di Smoke',
  'print the rear front bumper for Smoke',
]) {
  test(`B-615: "${phrase}" fits no part: NERV asks`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.equal(out.reply.needsAnswer, true);
  });
}

// A count belongs to its own part, in digits as in words.
for (const [phrase, left, right, fin] of [
  ['stampa 2 piedini e la pinna di Smoke', 1, 1, 1],
  ['print 2 feet and the fin for Smoke', 1, 1, 1],
  ['stampa due piedini e pinna di Smoke', 1, 1, 1],
  ['print two feet and fin for Smoke', 1, 1, 1],
  ['stampa 2 piedini di Smoke', 1, 1, 0],
  ['stampa 2 piedini sx e dx di Smoke', 2, 2, 0],
  ['stampa 2 pinne e piedino sx di Smoke', 1, 0, 2],
  ['stampa 2 piedini e la pinna di Smoke, due copie', 2, 2, 2],
  ['stampa 3 pinne di Smoke', 0, 0, 3],
] as const) {
  test(`B-615: "${phrase}" prepares ${left} left, ${right} right and ${fin} fin(s)`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const copies = new Map([
      [(request.part as { file: string }).file, request.copies ?? 1],
      ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies] as const),
    ]);
    assert.deepEqual(
      ['aos5-foot-left', 'aos5-foot-right', FIN].map((p) => copies.get(smokeFile(p).file) ?? 0),
      [left, right, fin],
    );
  });
}

// B-481-T02 (owner 2026-12-24: "entrambi i piedini" prints one left and one right): words for a pair are one of each,
// for any left and right part; words for all of them keep the parts list's number (invented here: 2 feet, 3 skids a side).
const SKIDS: FixturePart[] = [
  ...SMOKE_BACK,
  { part: 'aos5-skid-left', name: 'AOS 5 skid, left', side: 'left', qty: 3, aliases: ['pattino'] },
  { part: 'aos5-skid-right', name: 'AOS 5 skid, right', side: 'right', qty: 3, aliases: ['pattino'] },
];
for (const [phrase, feet, skids, fin] of [
  ['stampa entrambi i piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa entrambi i piedini e la pinna di Smoke', [1, 1], [0, 0], 1],
  ['stampa la pinna ed entrambi i piedini di Smoke', [1, 1], [0, 0], 1],
  ['stampa due pinne ed entrambi i piedini di Smoke', [1, 1], [0, 0], 2],
  ['stampa tutti e due i piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa tutti e 2 i piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa i due piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa la coppia di piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa la pinna e la coppia di piedini di Smoke', [1, 1], [0, 0], 1],
  ['print both feet for Smoke', [1, 1], [0, 0], 0],
  ['print both feet and the fin for Smoke', [1, 1], [0, 0], 1],
  ['print both of the feet for Smoke', [1, 1], [0, 0], 0],
  ['print the two feet for Smoke', [1, 1], [0, 0], 0],
  ['print a pair of feet for Smoke', [1, 1], [0, 0], 0],
  ['stampa due coppie di piedini di Smoke', [2, 2], [0, 0], 0],
  ['stampa entrambi i pattini di Smoke', [0, 0], [1, 1], 0],
  ['stampa i due pattini di Smoke', [0, 0], [1, 1], 0],
  ['print both skids for Smoke', [0, 0], [1, 1], 0],
  ['stampa entrambi i due piedini di Smoke', [1, 1], [0, 0], 0],
  ['stampa 2 piedini entrambi di Smoke', [1, 1], [0, 0], 0],
  ['stampa i piedini entrambi di Smoke', [1, 1], [0, 0], 0],
  ['print both the two feet for Smoke', [1, 1], [0, 0], 0],
  ['stampa due coppie di piedini sinistri di Smoke', [4, 0], [0, 0], 0],
  ['stampa una coppia di piedini sx e dx di Smoke', [1, 1], [0, 0], 0],
  // All of them.
  ['stampa tutti i piedini di Smoke', [2, 2], [0, 0], 0],
  ['stampa tutti e quattro i piedini di Smoke', [2, 2], [0, 0], 0],
  ['stampa tutti e 4 i piedini e la pinna di Smoke', [2, 2], [0, 0], 1],
  ['stampa i piedini tutti e quattro di Smoke', [2, 2], [0, 0], 0],
  ['stampa tutti e sei i pattini di Smoke', [0, 0], [3, 3], 0],
  ['print all the feet for Smoke', [2, 2], [0, 0], 0],
  ['print all four feet for Smoke', [2, 2], [0, 0], 0],
  ['print all of the skids for Smoke', [0, 0], [3, 3], 0],
  ['print all four of the feet for Smoke', [2, 2], [0, 0], 0],
  ['stampa tutti i quattro piedini di Smoke', [2, 2], [0, 0], 0],
  ['stampa due pinne e tutti i piedini di Smoke', [2, 2], [0, 0], 2],
] as [string, number[], number[], number][]) {
  test(`B-481-T02: "${phrase}" prepares feet ${feet}, skids ${skids}, fin ${fin}`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const copies = new Map([
      [(request.part as { file: string }).file, request.copies ?? 1],
      ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies] as const),
    ]);
    assert.deepEqual(
      ['aos5-foot-left', 'aos5-foot-right', 'aos5-skid-left', 'aos5-skid-right', FIN].map(
        (p) => copies.get(smokeFile(p).file) ?? 0,
      ),
      [...feet, ...skids, fin],
    );
  });
}

// Review of #2653: "both" and "all" count only in the simple forms above; with copies, sides, a second number or a second
// plural part NERV asks. [the numbers of "one of each", of "all in the parts list", the phrases]
const L = 'AOS 5 foot, left';
const R = 'AOS 5 foot, right';
const it = (part: string, n: number) =>
  `${{ [L]: 'piedino sinistro', [R]: 'piedino destro', 'GPS buzzer fin': 'pinna' }[part]} (${part}) x${n}`;
const both = (n: number) => [`${it(L, n)} e ${it(R, n)}`, `${L} (left) x${n} and ${R} (right) x${n}`];
for (const [one, all, phrases] of [
  [
    [it(L, 1), `${L} (left) x1`],
    [it(L, 2), `${L} (left) x2`],
    [
      'stampa due piedini entrambi sinistri di Smoke',
      'print two feet both left for Smoke',
      'stampa entrambi i piedini sinistri di Smoke',
      'print both left feet for Smoke',
      'stampa tutti i piedini sinistri di Smoke',
    ],
  ],
  [
    [it(R, 1), `${R} (right) x1`],
    [it(R, 2), `${R} (right) x2`],
    ['stampa due piedini tutti e due destri di Smoke', 'print all the right feet for Smoke'],
  ],
  [
    both(1),
    both(2),
    [
      'print both the left foot and right foot for Smoke',
      'stampa entrambi il piedino sinistro e il piedino destro di Smoke',
      'print both a left foot and a right foot for Smoke',
      'print both the left foot and the right foot for Smoke',
      'print both the left and the right foot for Smoke',
      'stampa entrambi i piedini sinistri e i destri di Smoke',
      'stampa entrambi i piedini sinistri e il piedino destro di Smoke',
      'stampa tutti i piedini sinistri e il destro di Smoke',
      'stampa entrambe le coppie di piedini di Smoke',
      'print both pairs of feet for Smoke',
      'print a pair of the left foot and right foot for Smoke',
      'stampa due di tutti i piedini di Smoke',
      'stampa tre piedini entrambi di Smoke',
      'print the feet, both, for Smoke',
    ],
  ],
  [
    ['2 copie di uno per parte: ' + both(2)[0], '2 copies of one of each: ' + both(2)[1]],
    [
      '2 copie di tutti quelli nella lista delle parti: ' + both(4)[0],
      '2 copies of all in the parts list: ' + both(4)[1],
    ],
    [
      'stampa due copie di tutti e quattro i piedini di Smoke',
      'print 2 copies of all four feet for Smoke',
      'stampa due copie di tutti i piedini di Smoke',
      'stampa due copie di entrambi i piedini di Smoke',
      'stampa tutti e due i braccetti di Smoke, due copie',
      'stampa tutti i piedini di Smoke, due copie',
      'print both arms for Smoke x2',
    ],
  ],
  [
    ['3 copie di uno per parte: ' + both(3)[0]],
    ['3 copie di tutti quelli nella lista delle parti: ' + both(6)[0]],
    ['stampa tre copie di tutti e quattro i piedini di Smoke'],
  ],
  [
    ['', 'AOS 5 skid, left (left) x1 and AOS 5 skid, right (right) x1'],
    ['', 'AOS 5 skid, left (left) x3 and AOS 5 skid, right (right) x3'],
    ['print both the left skid and right skid for Smoke'],
  ],
  [
    ['', `${L} (left) x1, ${R} (right) x1, AOS 5 skid, left (left) x1 and AOS 5 skid, right (right) x1`],
    ['', `${L} (left) x2, ${R} (right) x2, AOS 5 skid, left (left) x3 and AOS 5 skid, right (right) x3`],
    ['print all the feet and skids for Smoke', 'print both feet and both skids for Smoke'],
  ],
  [
    [`${it(L, 1)}, ${it(R, 1)}`],
    [`${it(L, 2)}, ${it(R, 2)}`],
    ['stampa tutti i piedini e i pattini di Smoke', 'stampa tutti i piedini e il pattino sinistro di Smoke'],
  ],
  [
    ['2 copie di uno per parte: ' + [it(L, 2), it(R, 2)].join(', ') + ' e ' + it('GPS buzzer fin', 2)],
    [[it(L, 4), it(R, 4)].join(', ') + ' e ' + it('GPS buzzer fin', 2)],
    ['stampa 2 copie di tutti e 4 i piedini e della pinna di Smoke'],
  ],
  [
    ['', `${L} (left) x1 and GPS buzzer fin x1`],
    ['', `${L} (left) x2 and GPS buzzer fin x1`],
    ['print both the left foot and the fin for Smoke'],
  ],
  [[it('GPS buzzer fin', 1)], [it('GPS buzzer fin', 1)], ['stampa entrambe le pinne di Smoke']],
] as [string[], string[], string[]][]) {
  for (const phrase of phrases)
    test(`B-481-T02: "${phrase}" asks how many, with the right numbers`, async () => {
      const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
      assert.ok('reply' in out, JSON.stringify(out));
      assert.equal(out.reply.needsAnswer, true);
      const lang = phrase.startsWith('stampa') ? 0 : 1;
      const [first, second] = out.reply.reply.split('; ');
      assert.ok(first!.includes(one[lang]!), out.reply.reply);
      assert.ok(second!.includes(all[lang]!), out.reply.reply);
      assert.match(out.reply.reply, lang ? /Nothing was prepared\.$/ : /Non ho preparato niente\.$/);
    });
}

// Review of #2653: with two of every part in the list, a plural beside "both" or "all" that has no number asks, also the
// Italian one in -e; a singular is one. [fins, back bumpers], or undefined when NERV asks.
const TWO_OF_ALL = SKIDS.map((p) => ({ ...p, qty: Math.max(p.qty, 2) }));
for (const [phrase, others] of [
  ['stampa entrambi i piedini e le pinne di Smoke', undefined],
  ['stampa le pinne ed entrambi i piedini di Smoke', undefined],
  ['stampa entrambi i piedini, le pinne e le antenne di Smoke', undefined],
  ['stampa entrambi i piedini, la pinna e le antenne di Smoke', undefined],
  ['stampa tutti i piedini e le pinne di Smoke', undefined],
  ['stampa tutti e quattro i piedini e le antenne di Smoke', undefined],
  ['stampa entrambi i piedini e pinne di Smoke', undefined],
  ['stampa entrambi i piedini e la pinne di Smoke', undefined],
  ['stampa entrambi i piedini e le pinna di Smoke', undefined],
  ['stampa le pinna ed entrambi i piedini di Smoke', undefined],
  ['stampa i retro e tutti i piedini di Smoke', undefined],
  ['stampa una pinne ed entrambi i piedini di Smoke', undefined],
  ['stampa entrambi i piedini e una pinne di Smoke', undefined],
  ['print both feet and a fins for Smoke', undefined],
  ['print both feet and the fins for Smoke', undefined],
  ['print all the feet and fins for Smoke', undefined],
  ['print both feet and the pinne for Smoke', undefined],
  ['stampa entrambi i piedini e la pinna di Smoke', [1, 0]],
  ['stampa entrambi i piedini e la pinna gps di Smoke', [1, 0]],
  ['stampa entrambi i piedini e pinna di Smoke', [1, 0]],
  ['stampa una pinna ed entrambi i piedini di Smoke', [1, 0]],
  ['stampa i due piedini entrambi e una pinna di Smoke', [1, 0]],
  ['stampa entrambi i piedini, la pinna e il retro di Smoke', [1, 1]],
  ['stampa entrambi i piedini e le due pinne di Smoke', [2, 0]],
  ['stampa due antenne ed entrambi i piedini di Smoke', [0, 2]],
  ['print both feet and the fin for Smoke', [1, 0]],
  ['print the rear bumper and both feet for Smoke', [0, 1]],
  // Without such a word nothing changes: a plural keeps the parts list's number.
  ['stampa i piedini e le pinne di Smoke', [2, 0]],
] as [string, number[] | undefined][]) {
  test(`B-481-T02: two of every part: "${phrase}" ${others ? `prepares ${others}` : 'asks'}`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(TWO_OF_ALL));
    if (!others) {
      assert.ok('reply' in out, JSON.stringify(out));
      assert.equal(out.reply.needsAnswer, true);
      return;
    }
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const copies = new Map([
      [(request.part as { file: string }).file, request.copies ?? 1],
      ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies] as const),
    ]);
    assert.deepEqual(
      ['aos5-foot-left', 'aos5-foot-right', FIN, BACK].map((p) => copies.get(smokeFile(p).file) ?? 0),
      [1, 1, ...others],
    );
  });
}

test('B-481-T02: "la pinna gps e le antenne" is still one of each', async () => {
  const out = await prepareBlueprintPrint('stampa la pinna gps e le antenne di Butter', smokeRead(SMOKE_BACK));
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, smokeFile(FIN));
  assert.equal(out.prepared.request.copies ?? 1, 1);
  assert.deepEqual(out.prepared.request.others, [{ ...smokeFile(BACK), copies: 1 }]);
});

test('B-481-T02: "both" or "all" after the drone\'s name is not read as a drone', async () => {
  for (const phrase of ['stampa i piedini di Smoke, tutti e quattro', 'print two feet for Smoke, both']) {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.equal(out.reply.needsAnswer, true);
  }
});

test('B-481-T02: the question about copies names the number said', async () => {
  for (const [phrase, said] of [
    ['stampa due copie dei piedini e della pinna di Smoke', '2 copie solo di'],
    ['stampa quattro copie dei piedini e della pinna di Smoke', '4 copie solo di'],
  ] as const) {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.ok(out.reply.reply.startsWith(said), out.reply.reply);
  }
});

// Every {no number, a number, copies} x {both, all, neither} x {one part, a part and the fin, two plural parts, a side}:
// "left right skid-left skid-right fin", or "asks". "Il piedino sinistro" and "due copie dei piedini" wait for the owner.
const GRID: [string, string, string, string][] = [
  ['no number, both', 'entrambi i {}', 'both {}', '1 1 0 0 0|1 1 0 0 1|asks|asks'],
  ['no number, all', 'tutti i {}', 'all the {}', '2 2 0 0 0|2 2 0 0 1|asks|asks'],
  ['no number, neither', 'i {}', 'the {}', '1 1 0 0 0|1 1 0 0 1|1 1 1 1 0|2 0 0 0 0'],
  ['a number, both', 'entrambi i due {}', 'both the two {}', '1 1 0 0 0|1 1 0 0 1|asks|asks'],
  ['a number, all', 'tutti e quattro i {}', 'all four {}', '2 2 0 0 0|2 2 0 0 1|asks|asks'],
  ['a number, neither', 'due {}', 'two {}', '1 1 0 0 0|1 1 0 0 1|1 1 1 1 0|2 0 0 0 0'],
  ['copies, both', 'due copie di entrambi i {}', 'two copies of both {}', 'asks|asks|asks|asks'],
  ['copies, all', 'due copie di tutti i {}', 'two copies of all the {}', 'asks|asks|asks|asks'],
  ['copies, neither', 'due copie dei {}', 'two copies of the {}', '1 1 0 0 0|asks|asks|2 0 0 0 0'],
];
const NOUNS = [
  ['piedini', 'feet'],
  ['piedini e la pinna', 'feet and the fin'],
  ['piedini e i pattini', 'feet and the skids'],
  ['piedini sinistri', 'left feet'],
];
for (const [kind, italian, english, results] of GRID)
  test(`B-481-T02: the table of numbers: ${kind}`, async () => {
    for (const [i, expected] of results.split('|').entries())
      for (const phrase of [
        `stampa ${italian.replace('{}', NOUNS[i]![0]!)} di Smoke`,
        `print ${english.replace('{}', NOUNS[i]![1]!)} for Smoke`,
      ]) {
        const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
        if ('reply' in out) {
          assert.equal(out.reply.needsAnswer, true, phrase);
          assert.equal('asks', expected, `${phrase}: ${out.reply.reply}`);
          continue;
        }
        const { request } = out.prepared;
        const copies = new Map([
          [(request.part as { file: string }).file, request.copies ?? 1],
          ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies] as const),
        ]);
        const parts = ['aos5-foot-left', 'aos5-foot-right', 'aos5-skid-left', 'aos5-skid-right', FIN];
        assert.equal(parts.map((p) => copies.get(smokeFile(p).file) ?? 0).join(' '), expected, phrase);
      }
  });

test('B-481-T02: "all" with a number the parts list does not have asks how many', async () => {
  for (const [phrase, said] of [
    ['stampa tutti e tre i piedini di Smoke', /sono 4, non 3\. Quanti/],
    ['print all six feet for Smoke', /has 4 .*not 6\. How many/],
  ] as const) {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SKIDS));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.equal(out.reply.needsAnswer, true);
    assert.match(out.reply.reply, said);
  }
});

// Review of #2637: the number may belong to the first part or to all of them.
for (const phrase of [
  'stampa due copie della pinna e delle antenne di Smoke',
  'stampa 2 copie della pinna e delle antenne di Smoke',
  'stampa due copie della pinna, delle antenne e un piedino sx di Smoke',
  'print two copies of the fin and the antennas for Smoke',
  'print 2 copies of the fin and the antennas for Smoke',
]) {
  test(`B-481-T02: "${phrase}" asks which parts the number is for`, async () => {
    const parts = SKIDS.map((p) => (p.part === BACK ? { ...p, aliases: ['antennas'] } : p));
    const out = await prepareBlueprintPrint(phrase, smokeRead(parts));
    assert.ok('reply' in out, JSON.stringify(out));
    assert.equal(out.reply.needsAnswer, true);
    assert.match(
      out.reply.reply,
      phrase.startsWith('stampa')
        ? /^2 copie solo di pinna \(GPS buzzer fin\) o di tutte le parti .*Non ho preparato niente\.$/
        : /^2 copies of GPS buzzer fin only, or of every part .*Nothing was prepared\.$/,
    );
  });
}

for (const [phrase, fin, back] of [
  ['stampa due copie della pinna di Smoke', 2, 0],
  ['stampa due copie della pinna e una delle antenne di Smoke', 2, 1],
  ['stampa la pinna e due copie delle antenne di Smoke', 1, 2],
  ['stampa la pinna e le antenne di Smoke, due copie', 2, 2],
] as const) {
  test(`B-481-T02: "${phrase}" is clear: ${fin} fin(s), ${back} bumper(s)`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    const { request } = out.prepared;
    const copies = new Map([
      [(request.part as { file: string }).file, request.copies ?? 1],
      ...(request.others ?? []).map((o) => [(o as { file: string }).file, o.copies] as const),
    ]);
    assert.deepEqual(
      [FIN, BACK].map((p) => copies.get(smokeFile(p).file) ?? 0),
      [fin, back],
    );
  });
}

test('B-615: "stampa 3 piedini di Smoke" asks which side', async () => {
  const out = await prepareBlueprintPrint('stampa 3 piedini di Smoke', smokeRead(SMOKE_BACK));
  assert.ok('reply' in out, JSON.stringify(out));
  assert.equal(out.reply.needsAnswer, true);
});

for (const aliases of [undefined, ['paraurti']]) {
  test(`B-615: "paraurti" alone asks which, in Italian, ${aliases ? 'also when Blueprints lists it for one of them' : 'with no aliases'}`, async () => {
    const parts = SMOKE_BACK.map((p) => (p.part === CAMERA && aliases ? { ...p, aliases } : p));
    for (const phrase of ['stampa il paraurti di Smoke', 'stampa il paraurti nuovo di Smoke']) {
      const out = await prepareBlueprintPrint(phrase, smokeRead(parts));
      assert.ok('reply' in out, JSON.stringify(out));
      assert.equal(out.reply.needsAnswer, true);
      assert.match(
        out.reply.reply,
        /più parti stampate di Smoke \(aos-5 5\.1\): paraurti posteriore \(O4 antennas, back bumper\), paraurti anteriore \(AOS 5 camera bumper\)\. Quale\?$/,
      );
    }
    const english = await prepareBlueprintPrint('print the bumper for Smoke', smokeRead(parts));
    assert.ok('reply' in english);
    assert.match(english.reply.reply, /matches several printed parts .*back bumper.*camera bumper.*Which one\?$/);
  });
}

test('B-615: an unknown part is asked back with the parts named in Italian', async () => {
  const out = await prepareBlueprintPrint("stampa l'elica di Smoke", smokeRead(SMOKE_BACK));
  assert.ok('reply' in out);
  assert.match(
    out.reply.reply,
    /: piedino sinistro \(AOS 5 foot, left\), piedino destro \(AOS 5 foot, right\), pinna \(GPS buzzer fin\), paraurti posteriore \(O4 antennas, back bumper\), paraurti anteriore \(AOS 5 camera bumper\)\. Quale\?$/,
  );
});

test('B-615: a side is named once, and a nickname only Blueprints knows still counts', async () => {
  const foot = await prepareBlueprintPrint('stampa il piedino di Smoke', smokeRead(SMOKE_BACK));
  assert.ok('reply' in foot);
  assert.match(
    foot.reply.reply,
    /: piedino sinistro \(AOS 5 foot, left\), piedino destro \(AOS 5 foot, right\)\. Quale\?$/,
  );
  const nose: FixturePart = { part: 'nose', name: 'Nose guard', side: 'none', qty: 1, aliases: ['paraurti'] };
  const out = await prepareBlueprintPrint('stampa il paraurti di Smoke', smokeRead([...SMOKE, nose]));
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, smokeFile('nose'));
});

test('B-615: "stampa la pinna gps e le antenne di Butter" (owner 2026-12-24) is the fin and the back bumper of that drone', async () => {
  const asked: unknown[] = [];
  const read = smokeRead(SMOKE_BACK);
  const out = await prepareBlueprintPrint('stampa la pinna gps e le antenne di Butter', async (server, tool, args) => {
    if (tool === 'get_drone') asked.push(args.drone);
    return read(server, tool, args);
  });
  assert.deepEqual(asked, ['Butter']);
  assert.ok('prepared' in out, JSON.stringify(out));
  assert.deepEqual(out.prepared.request.part, smokeFile(FIN));
  assert.equal(out.prepared.request.copies ?? 1, 1);
  assert.deepEqual(out.prepared.request.others, [{ ...smokeFile(BACK), copies: 1 }]);
});

// B-497-T08 (owner 2026-12-24): the plate for the judges, part by part, each with the words that named it.
for (const [phrase, words] of [
  ['stampa la pinna gps e le antenne di Smoke', ['pinna gps', 'antenne']],
  ['stampa il GPS buzzer fin e il back bumper di Smoke', ['gps buzzer fin', 'back bumper']],
  ['stampa la pinna e il retro di Smoke', ['pinna', 'retro']],
] as const)
  test(`B-497-T08: "${phrase}" says which words named which part`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.deepEqual(
      out.prepared.named?.map(({ name, said }) => [name, said.toLowerCase()]),
      [
        ['GPS buzzer fin', words[0]],
        ['O4 antennas, back bumper', words[1]],
      ],
    );
  });

// B-497-T10: NERV's question before the print card names the plate and says the slicer's warning, in the card's words.
for (const [phrase, language, parts] of [
  ['stampa la pinna gps e le antenne di Butter', 'it', ['1 × "GPS buzzer fin"', '1 × "O4 antennas, back bumper"']],
  ['stampa due piedini di Butter', 'it', ['1 × "AOS 5 foot, left (left)"', '1 × "AOS 5 foot, right (right)"']],
  ['print the fin and the back bumper for Butter', 'en', ['1 × "GPS buzzer fin"', '1 × "O4 antennas, back bumper"']],
  ['print two feet for Butter', 'en', ['1 × "AOS 5 foot, left (left)"', '1 × "AOS 5 foot, right (right)"']],
] as const)
  test(`B-497-T10: "${phrase}": the question names the parts, the plate and the slicer's warning, as the card does`, async () => {
    const out = await prepareBlueprintPrint(phrase, smokeRead(SMOKE_BACK));
    assert.ok('prepared' in out, JSON.stringify(out));
    for (const slicedOn of [undefined, 'NERV-02']) {
      const outcome = {
        outputPath: '/invented/prints-out/plate.gcode.3mf',
        profileName: 'Generic TPU',
        estimate: { printTimeText: '42m', filamentGrams: 12 },
        plate: { type: 'Textured PEI Plate', bed: 45 },
        lanPrinter: true as const,
      };
      const ask = (warnings: ('floating' | 'other')[]) => {
        const result = finishPrintPart(out.prepared, { ...outcome, warnings }, slicedOn);
        const plate = readyPlate([{ tool: 'fleet.print', outcome: 'grant', result }], () => false)!;
        return { plate, text: startQuestion(language, plate, 'refused') };
      };
      const { plate, text } = ask(['floating']);
      for (const part of parts) assert.ok(text.includes(part), `${part} in: ${text}`);
      assert.match(text, language === 'it' ? /Piatto: Textured PEI Plate, 45 °C/ : /Plate: Textured PEI Plate, 45 °C/);
      assert.match(
        text,
        language === 'it'
          ? /Avviso dello slicer \(.+\): una zona verrebbe stampata nel vuoto/
          : /Slicer warning \(.+\): part of it would be printed in the air/,
      );
      assert.ok(text.includes(startPrintText(plate.tool, plate.args, language)!), 'word for word as on the card');
      assert.ok(askedStart(text, plate), 'a yes to it is recognised');
      const none = ask([]);
      assert.doesNotMatch(none.text, /Avviso|warning/);
      assert.equal(askedStart(text, none.plate), false, 'a yes to a plate with a warning is no yes to another');
    }
  });

// B-412-T03: through the granted read, only a reply cut for its size reads as too large; a small malformed one keeps its reason.
const viaGrant = (bytesText: string) => {
  const grants = ['get_drone', 'blueprint_lookup', 'part_file'].map((tool) => ({
    server: tool === 'get_drone' ? 'fpvbuddy' : 'blueprints',
    tool,
    effect: 'read',
    fingerprint: 'f',
    eva: 'none',
  }));
  const process = {
    call: async (_method: string, params: { tool: string; args: Record<string, unknown> }) => {
      if (params.args.bytesOf) return { text: bytesText, isError: false };
      return { structured: await read(() => never())('x', params.tool, params.args), text: '', isError: false };
    },
  };
  const never = (): never => {
    throw new Error('unused');
  };
  return grantedRead({ grants } as never, () => process as never);
};

test('B-412-T03: a small malformed reply for a part file keeps its own reason', async () => {
  const out = await prepareBlueprintPrint("print Smoke's left foot", viaGrant('oops, not json'));
  assert.ok('reply' in out);
  assert.equal(out.reply.sliced, false);
  assert.doesNotMatch(out.reply.reply, /too large/);
  assert.match(out.reply.reply, /sent an answer NERV cannot read/);
});

test('B-412-T03: a reply cut for its size reads as too large', async () => {
  const out = await prepareBlueprintPrint("print Smoke's left foot", viaGrant('{"files":"' + 'x'.repeat(8000)));
  assert.ok('reply' in out);
  assert.match(out.reply.reply, /^foot-left\.stl is too large to read through Blueprints/);
});

test('F-087: a way up asked for a blueprint part is refused in words, never dropped', async () => {
  const none = read(() => {
    throw new Error('not read');
  });
  const out = await prepareBlueprintPrint("print Smoke's left foot face down", none);
  assert.ok('reply' in out && out.reply.needsAnswer);
  assert.match(out.reply.reply, /^Smoke's parts come from Blueprints .* I cannot choose the way up/);
  const it = await prepareBlueprintPrint('stampa il piedino di Smoke capovolto', none);
  assert.ok('reply' in it);
  assert.match(it.reply.reply, /il verso non lo posso scegliere/);
});
