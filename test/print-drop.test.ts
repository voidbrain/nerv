// F-121-T12: "print this" means the last model dropped on the page. Invented files, profiles and answers only.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { execute } from '../src/executors.ts';
import { keepModel, readModel } from '../src/model-file.ts';
import { MAX_MODEL_BYTES } from '../src/model-view.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { parseMiscPhrase } from '../src/print-misc.ts';
import { completeRemotePrint, receivePartTransfer, type PartTransfer } from '../src/print-transfer.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { boxTriangles, cubeStl, storedZip, threeMf } from './fixtures/print-meshes.ts';

const mini = (settings: Record<string, unknown> = {}) => {
  const plain = threeMf(boxTriangles([0, 0, 0], [40, 30, 10]));
  const text = plain.toString('utf8');
  const model = text.slice(text.indexOf('<?xml'), text.indexOf('</model>') + '</model>'.length);
  return storedZip({
    '3D/3dmodel.model': model,
    'Metadata/project_settings.config': JSON.stringify({
      printer_model: 'Bambu Lab A1 mini',
      wall_loops: '4',
      sparse_infill_density: '30%',
      enable_support: '1',
      machine_start_gcode: 'M999 ; invented',
      ...settings,
    }),
  });
};

/** A home with two profiles whose process preset is a real (invented) file, and what the slicer was given. */
function homeWith(t: TestContext, config: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-print-drop-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'process.json'), JSON.stringify({ name: 'p', wall_loops: '2', layer_height: '0.2' }));
  const profile = (name: string) => ({
    name,
    machineProfile: 'm.json',
    materialProfile: 'f.json',
    processProfile: join(home, 'process.json'),
    plateType: 'Textured PEI Plate',
  });
  writeFileSync(join(home, 'slicer-profiles.json'), JSON.stringify([profile('Test PLA'), profile('Test TPU')]));
  if (Object.keys(config).length) writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  const sliced: { args: string[]; process: Record<string, unknown> }[] = [];
  const exec = (_bin: string, args: string[]) => {
    const process = args[args.indexOf('--load-settings') + 1]!.split(';')[1]!;
    sliced.push({ args, process: JSON.parse(readFileSync(process, 'utf8')) as Record<string, unknown> });
    writeFileSync(args[args.indexOf('--export-3mf') + 1]!, 'PK-sliced');
    return 'estimated printing time: 42m\ntotal filament used [g] = 7.5\n';
  };
  store.slicerExec = exec;
  const drop = (name: string, content: Buffer) => keepModel(home, name, readModel(name, content));
  const print = (phrase: string, answer?: string) =>
    execute(store, 'fleet.print', { phrase, ...(answer ? { answer } : {}) }) as PrintPartReply;
  return { home, store, sliced, exec, drop, print };
}

describe('F-121-T12: the words', () => {
  for (const [phrase, expected] of [
    ['print this', {}],
    ['stampa questo in PLA', { material: 'PLA' }],
    ['please print this file in tpu x3', { material: 'TPU', count: 3 }],
    ['stampa 2 copie di questo in PLA per favore', { material: 'PLA', count: 2 }],
    ['stampa questo file, PLA, 2 copie.', { material: 'PLA', count: 2 }],
    ['print two of this', { count: 2 }],
    ['print this, material PLA', { material: 'PLA' }],
    ["stampa l'ultimo file", {}],
    ['stampa questo da misc', {}],
  ] as const)
    it(phrase, () => assert.deepEqual(parseMiscPhrase(phrase), { name: '', last: true, ...expected }));

  for (const phrase of ['print this part for Wisp', 'stampa questo pezzo di Smoke', 'print it', 'print this list'])
    it(`leaves alone: ${phrase}`, () => assert.equal(parseMiscPhrase(phrase), undefined));
});

describe('F-121-T12: "print this"', () => {
  it('nothing dropped: says so', (t) => {
    const { print, sliced } = homeWith(t);
    assert.match(print('print this in PLA').reply, /No file has been dropped/);
    assert.match(print('stampa questo in PLA').reply, /Non hai ancora trascinato/);
    assert.equal(sliced.length, 0);
  });

  it('the last one, by its name, with its size, its parts and what is kept of its designer', (t) => {
    const { drop, print, sliced } = homeWith(t);
    drop('clip.stl', Buffer.from(cubeStl()));
    drop('Pick + storage.3mf', mini());
    const said = print('stampa questo in PLA');
    assert.equal(said.sliced, true, said.reply);
    assert.equal(said.request!.part.file, 'misc/pick-storage.stl');
    for (const words of [
      /pick-storage\.stl/,
      /40 x 30 x 10 mm/,
      /fatto per la Bambu Lab A1 mini/,
      /affettato di nuovo per la A1/,
      /4 pareti, riempimento 30%, supporti, verso sul piatto/,
      /altezza dello strato/,
    ])
      assert.match(said.reply, words);
    assert.ok(said.handoff, 'the same card as any print');
    const [{ args, process }] = sliced as [(typeof sliced)[0]];
    assert.deepEqual(
      [process.wall_loops, process.sparse_infill_density, process.enable_support, process.layer_height],
      ['4', '30%', '1', '0.2'],
    );
    assert.ok(!args.includes('--rotate-x') && !args.includes('--rotate-y'));
    assert.doesNotMatch(JSON.stringify(process), /M999/);
    assert.doesNotMatch(readFileSync(args.at(-1)!, 'latin1'), /M999/);
  });

  it("a speed is kept only when it is slower than the profile's own, and the reply says what was used", (t) => {
    const { home, drop, print, sliced } = homeWith(t);
    const own = { outer_wall_speed: ['200', '100'], initial_layer_speed: '50', sparse_infill_pattern: 'grid' };
    writeFileSync(join(home, 'process.json'), JSON.stringify({ name: 'p', ...own }));
    drop('fast.3mf', mini({ outer_wall_speed: ['400'], initial_layer_speed: ['50'], sparse_infill_pattern: 'gyroid' }));
    const fast = print('print this in PLA');
    assert.doesNotMatch(fast.reply, /mm\/s|speeds/);
    drop(
      'slow.3mf',
      mini({ outer_wall_speed: ['150'], initial_layer_speed: ['20'], initial_layer_infill_speed: ['20'] }),
    );
    const slow = print('print this in PLA');
    assert.match(slow.reply, /outer wall 150 mm\/s, first layer 20 mm\/s/);
    assert.deepEqual(
      sliced.map(({ process: p }) => [
        p.outer_wall_speed,
        p.initial_layer_speed,
        p.initial_layer_infill_speed,
        p.sparse_infill_pattern,
      ]),
      [
        [['200', '100'], '50', undefined, 'gyroid'],
        // The profile says nothing of the first layer's infill: slower cannot be shown, so it is left alone.
        [['150', '100'], '20', undefined, 'grid'],
      ],
    );
  });

  it('manual supports with nothing painted are sliced as none; automatic ones in their own kind', (t) => {
    const { drop, print, sliced } = homeWith(t);
    drop('pick.3mf', mini({ support_type: 'normal(manual)' }));
    assert.match(print('print this in PLA').reply, /4 walls, 30% infill, no supports/);
    drop('stand.3mf', mini({ support_type: 'tree(auto)' }));
    print('print this in PLA');
    assert.deepEqual(
      sliced.map(({ process }) => [process.enable_support, process.support_type]),
      [
        ['0', undefined],
        ['1', 'tree(auto)'],
      ],
    );
  });

  it('an earlier one still prints by name with its own settings; a file put there by hand has none', (t) => {
    const { home, drop, print, sliced } = homeWith(t);
    drop('stand.3mf', mini());
    drop('clip.stl', Buffer.from(cubeStl()));
    assert.match(print('print stand from misc in PLA').reply, /4 walls, 30% infill, supports, the way it lies/);
    writeFileSync(join(home, 'prints', 'misc', 'by-hand.stl'), cubeStl());
    const { request, reply } = print('print by hand from misc in PLA');
    assert.equal(request!.settings, undefined);
    assert.doesNotMatch(reply, /designer/);
    assert.equal(sliced[1]!.process.wall_loops, '2');
  });

  it('several copies keep the way it lies: the slicer places them, and turns none', (t) => {
    const { drop, print, sliced } = homeWith(t);
    drop('stand.3mf', mini());
    print('print this in PLA x2');
    const { args } = sliced[0]!;
    assert.deepEqual(args.slice(args.indexOf('--orient'), args.indexOf('--orient') + 4), [
      '--orient',
      '0',
      '--arrange',
      '1',
    ]);
    drop('clip.stl', Buffer.from(cubeStl()));
    print('print this in PLA x2');
    assert.equal(sliced[1]!.args[sliced[1]!.args.indexOf('--orient') + 1], '1');
  });

  it('the answer to "which material?" is taken', (t) => {
    const { drop, print, sliced } = homeWith(t);
    drop('clip.stl', Buffer.from(cubeStl()));
    const asked = print('print this');
    assert.equal(asked.needsAnswer, true);
    assert.match(asked.reply, /clip\.stl: Which material/);
    assert.equal(sliced.length, 0);
    assert.equal(print('print this', 'PLA').sliced, true);
    assert.equal(print('stampa questo', 'in pla, grazie').sliced, true);
  });
});

describe('F-121-T12: the slicing base', () => {
  it('gets the settings, checks them and says what it used; an older base uses none, and that is said', async (t) => {
    const sender = homeWith(t, { base: { id: 'NERV-91', name: 'Invented' }, prints: { slicer: 'NERV-92' } });
    const other = homeWith(t);
    sender.drop('stand.3mf', mini());
    const waiting = sender.print('print this in PLA');
    const send =
      (change: (m: PartTransfer) => PartTransfer = (m) => m) =>
      async (_base: string, message: PartTransfer) =>
        (
          await receivePartTransfer(other.home, ['NERV-91'], 'NERV-91', change(structuredClone(message)), {
            exec: other.exec,
          })
        ).value;
    const done = await completeRemotePrint(sender.home, waiting.remote!, send());
    assert.match(done.reply, /4 walls, 30% infill, supports/);
    assert.equal(other.sliced[0]!.process.wall_loops, '4');

    const old = (m: PartTransfer) => {
      delete (m.request as { settings?: unknown }).settings;
      return m;
    };
    const older = await completeRemotePrint(sender.home, waiting.remote!, send(old));
    assert.match(older.reply, /None of its designer's settings are kept: NERV-92 is older/);
    assert.equal(other.sliced[1]!.process.wall_loops, '2');

    const bad = (m: PartTransfer) => {
      (m.request as { settings?: unknown }).settings = {
        walls: 9000,
        infill: '10; M999',
        supports: 1,
        post_process: 'x',
      };
      return m;
    };
    await completeRemotePrint(sender.home, waiting.remote!, send(bad));
    const { process } = other.sliced[2]!;
    assert.deepEqual([process.wall_loops, process.sparse_infill_density], ['2', undefined]);
    assert.equal('post_process' in process, false);
  });
});

describe('F-121-T12: POST /api/prints/drop', () => {
  it('takes a model from the owner’s own sign-ins only, and answers what it read', async (t) => {
    const { home, store } = homeWith(t);
    const token = 'invented-admin-token-of-this-test';
    const server = makeServer(store, token, { printHome: home });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    });
    const { port } = server.address() as AddressInfo;
    const call = async (path: string, bearer: string, value: unknown = {}, headers: Record<string, string> = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
        method: 'POST',
        body: JSON.stringify(value),
        headers: {
          ...(bearer && { authorization: `Bearer ${bearer}` }),
          'content-type': 'application/json',
          ...headers,
        },
      });
      return {
        status: r.status,
        body: (await r.json()) as {
          code?: string;
          token?: string;
          stl?: string;
          about?: unknown;
          check?: { ok: boolean; text: { en: string } };
        },
      };
    };
    const { code } = (await call('session/codes', token)).body;
    const session = String((await call('session/exchange', '', { code })).body.token);
    const model = { name: 'Stand.3mf', data: mini().toString('base64') };
    const misc = join(home, 'prints', 'misc');

    assert.equal((await call('prints/drop', '', model)).status, 401);
    assert.equal((await call('prints/drop', 'wrong', model)).status, 401);
    // The token programs hold is not the owner at the page.
    assert.equal((await call('prints/drop', token, model)).status, 403);
    assert.notEqual((await call('prints/drop', session, model, { origin: 'https://other.example' })).status, 200);
    assert.throws(() => readdirSync(misc));

    const kept = await call('prints/drop', session, model);
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.deepEqual(kept.body.about, {
      file: 'stand.stl',
      size: [40, 30, 10],
      parts: 1,
      triangles: 12,
      project: true,
      madeFor: 'Bambu Lab A1 mini',
      settings: { asLaid: true, walls: 4, infill: 30, supports: true },
    });
    assert.deepEqual([kept.body.check?.ok, /no overhang/.test(kept.body.check?.text.en ?? '')], [true, true]);
    assert.deepEqual(readFileSync(join(misc, 'stand.stl')).toString('base64'), kept.body.stl);

    for (const [value, status, reason] of [
      [{ ...model, name: 'x.step' }, 422, 'kind'],
      [{ ...model, data: Buffer.from('not a zip').toString('base64') }, 422, 'damaged'],
      [{ ...model, data: 'no base64!' }, 400, undefined],
      [{ ...model, extra: 1 }, 400, undefined],
      [{ name: 'x.stl' }, 400, undefined],
    ] as const) {
      const r = await call('prints/drop', session, value);
      assert.deepEqual([r.status, r.body.code], [status, reason]);
    }
    assert.deepEqual(readdirSync(misc).sort(), ['.dropped.json', 'stand.stl']);
    assert.equal(MAX_MODEL_BYTES, 32 * 1024 * 1024);
  });
});
