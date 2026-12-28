import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { finishPrintPart, preparePrintPart } from '../src/print-job.ts';

// B-455-T02: every reply of the blueprint print path follows the request's language ("stampa …" is Italian).
const BYTES = Buffer.from('solid foot\nendsolid foot\n');
const SHA = `sha256:${createHash('sha256').update(BYTES).digest('hex')}`;

interface Setup {
  drone?: Record<string, unknown>;
  part?: Record<string, unknown>;
  files?: Record<string, unknown>[];
  fail?: Partial<Record<'get_drone' | 'blueprint_lookup' | 'bytes', Error>>;
}
const reader =
  (setup: Setup = {}): GrantedRead =>
  async (_server, tool, args) => {
    if (tool === 'get_drone') {
      if (setup.fail?.get_drone) throw setup.fail.get_drone;
      return {
        drone: { name: 'Smoke', colour: 'orange', blueprint: { id: 'toy-quad', version: '5.1' }, ...setup.drone },
      };
    }
    const part = { part: 'foot-left', name: 'foot', qty: 1, positions: ['m3'], material: 'TPU' };
    if (tool === 'blueprint_lookup') {
      if (setup.fail?.blueprint_lookup) throw setup.fail.blueprint_lookup;
      return { printed: [part] };
    }
    if (args.bytesOf && setup.fail?.bytes) throw setup.fail.bytes;
    return {
      ...part,
      side: 'left',
      printProfile: 'Test TPU 0.4',
      files: setup.files ?? [
        { name: 'foot-left.stl', sha256: SHA, ...(args.bytesOf ? { base64: BYTES.toString('base64') } : {}) },
      ],
      ...setup.part,
    };
  };

const reply = async (phrase: string, setup?: Setup) => {
  const out = await prepareBlueprintPrint(phrase, reader(setup));
  assert.ok('reply' in out, JSON.stringify(out));
  return out.reply.reply;
};
const IT = 'stampa il piedino sinistro di Smoke';
const EN = "print Smoke's left foot";

const cases: [string, Setup, RegExp, RegExp][] = [
  [
    'a drone with no blueprint',
    { drone: { blueprint: undefined } },
    /^Smoke non ha un blueprint in FPVBuddy/,
    /^Smoke names no blueprint in FPVBuddy/,
  ],
  [
    'FPVBuddy unreadable',
    { fail: { get_drone: new Error('down') } },
    /^FPVBuddy non si può leggere: down Non ho affettato niente\.$/,
    /^FPVBuddy could not be read: down Nothing was sliced\.$/,
  ],
  [
    'Blueprints unreadable',
    { fail: { blueprint_lookup: new Error('down') } },
    /^Blueprints non si può leggere: down Non ho affettato niente\.$/,
    /^Blueprints could not be read: down Nothing was sliced\.$/,
  ],
  [
    'a part with no printable file',
    { files: [{ name: 'foot-left.png', sha256: SHA }] },
    /non ha un file stampabile \(\.3mf, \.stl, \.obj o \.step\) in Blueprints\.$/,
    /has no printable file \(\.3mf, \.stl, \.obj or \.step\) in Blueprints\.$/,
  ],
  [
    'a part with no print profile',
    { part: { printProfile: undefined } },
    /non ha un profilo di stampa in Blueprints; indicane uno lì\.$/,
    /has no print profile in Blueprints; name one there\.$/,
  ],
  [
    'a file too large for the tools reply',
    { fail: { bytes: new Error('Child response exceeds IPC bound.') } },
    /^foot-left\.stl è troppo grande per essere letto tramite Blueprints \(limite circa 3 MB\); non ho affettato niente\.$/,
    /^foot-left\.stl is too large to read through Blueprints/,
  ],
  [
    'a file sent with no bytes',
    { files: [{ name: 'foot-left.stl', sha256: SHA }] },
    /^Blueprints non ha mandato i byte di foot-left\.stl; non ho affettato niente\.$/,
    /^Blueprints sent no bytes for foot-left\.stl; nothing was sliced\.$/,
  ],
  [
    'a file that does not match its hash',
    { files: [{ name: 'foot-left.stl', sha256: 'sha256:00', base64: BYTES.toString('base64') }] },
    /^foot-left\.stl da Blueprints non corrisponde al suo SHA-256; non ho affettato niente\.$/,
    /^foot-left\.stl from Blueprints does not match its SHA-256; nothing was sliced\.$/,
  ],
];
for (const [what, setup, it, en] of cases) {
  test(`B-455-T02: ${what} is told in the request's language`, async () => {
    assert.match(await reply(IT, setup), it);
    assert.match(await reply(EN, setup), en);
  });
}

test('B-455-T02: the plan of a prepared plate is Italian for an Italian request, English for an English one', async () => {
  const it = await prepareBlueprintPrint(IT, reader());
  const en = await prepareBlueprintPrint(EN, reader());
  assert.ok('prepared' in it && 'prepared' in en);
  assert.match(
    it.prepared.plan,
    /^.+ per Smoke \(toy-quad 5\.1\): file foot-left\.stl, 1 stampa, profilo Test TPU 0\.4 \(TPU, orange, bobina esterna, temperature dal profilo\)$/,
  );
  assert.match(
    en.prepared.plan,
    /^foot for Smoke \(toy-quad 5\.1\): file foot-left\.stl, 1 print, profile Test TPU 0\.4/,
  );
});

test('B-455-T02: a phrase that is no print request is answered in Italian when it begins "stampa"', async () => {
  const out = await prepareBlueprintPrint('stampa', reader());
  assert.ok('reply' in out);
  assert.equal(out.reply.handled, false);
  assert.match(out.reply.reply, /^Non è una richiesta di stampa di un pezzo stampato\./);
  const en = await prepareBlueprintPrint('print', reader());
  assert.ok('reply' in en);
  assert.match(en.reply.reply, /^Not a print request for a printed part\./);
});

test('B-455-T02: the library path answers "stampa" alone in Italian too', () => {
  const out = preparePrintPart({} as never, undefined, 'stampa');
  assert.ok('reply' in out);
  assert.match(out.reply.reply, /^Non è una richiesta di stampa di un pezzo stampato\./);
});

test('B-455-T02: a slice that failed, and a slice that worked, are told in Italian for an Italian request', async () => {
  const out = await prepareBlueprintPrint(IT, reader());
  assert.ok('prepared' in out);
  const failed = finishPrintPart(out.prepared, new Error('slicer broke'));
  assert.match(failed.reply, /\. Non affettato: slicer broke$/);
  const done = finishPrintPart(out.prepared, {
    outputPath: '/tmp/x.gcode.3mf',
    profileName: 'Test TPU 0.4',
    estimate: { printTimeText: '1h 5m', filamentGrams: 4 },
  } as never);
  assert.match(done.reply, /^Affettato /);
  assert.match(done.reply, /per stampa/);
  assert.match(done.reply, /aspetta la tua scheda di approvazione/);
  assert.doesNotMatch(done.reply, /waits for your approval/);
  const en = await prepareBlueprintPrint(EN, reader());
  assert.ok('prepared' in en);
  assert.match(finishPrintPart(en.prepared, new Error('slicer broke')).reply, /\. Not sliced: slicer broke$/);
});
