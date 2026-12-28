// F-087-T08: printer.start against a fake A1 (an MQTT broker and an FTPS file-service double over in-memory streams).
// The test runner can never reach a real printer: the real connection refuses under it, and every test injects this one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import { validatePrintsConfig } from '../src/print-transfer.ts';
import {
  readBasePrinter,
  slicedPlateMaterial,
  startLanPrint,
  tlsPrinterConnect,
  validateLanPrinterConfig,
  writePrinterAccessCode,
  type LanPrintResult,
} from '../src/printer-lan.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { MISATO_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { CODE, DATA_PORT, fakePrinter, PRINTER, type FakePrinter } from './fixtures/fake-printer.ts';
import { cubeStl, slicedPlate, storedZip } from './fixtures/print-meshes.ts';

function withHome(work: (home: string, plate: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'nerv-lan-print-'));
  mkdirSync(join(home, 'prints-out'));
  const plate = join(home, 'prints-out', 'abc-test-tpu.gcode.3mf');
  writeFileSync(plate, slicedPlate(['TPU']));
  return work(home, plate).finally(() => rmSync(home, { recursive: true, force: true }));
}

const start = (home: string, plate: string, printer: FakePrinter, material = 'TPU') =>
  startLanPrint(
    { home, gcode3mfPath: plate, material },
    { config: PRINTER, accessCode: CODE, connect: printer.connect, confirmMs: 200 },
  );

describe('F-087-T08: printer.start over the LAN', () => {
  it('uploads the plate to the configured printer and starts it once, from the external spool', () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter({ after: 'PREPARE' });
      const result = await start(home, plate, printer);
      assert.equal(result.printStarted, true);
      assert.equal(result.material, 'TPU');
      const bytes = slicedPlate(['TPU']);
      const name = `nerv-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.gcode.3mf`;
      assert.equal(result.file, name);
      assert.deepEqual([...printer.files.keys()], [name]);
      assert.deepEqual(printer.files.get(name), bytes);
      // MQTT, the file service, then its data port: only ever through the configured printer's connection.
      assert.deepEqual(printer.ports, [8883, 990, DATA_PORT]);
      assert.deepEqual(printer.logins, ['bblp']);
      assert.equal(printer.starts.length, 1);
      assert.deepEqual(
        {
          param: printer.starts[0]!.param,
          url: printer.starts[0]!.url,
          md5: printer.starts[0]!.md5,
          use_ams: printer.starts[0]!.use_ams,
          ams_mapping: printer.starts[0]!.ams_mapping,
        },
        {
          param: 'Metadata/plate_1.gcode',
          url: `file:///sdcard/${name}`,
          md5: createHash('md5').update(bytes).digest('hex'),
          use_ams: false,
          ams_mapping: '',
        },
      );
    }));

  it('a printer that does not report the start is not asked again', () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter();
      const result = await start(home, plate, printer);
      assert.equal(result.sent, true);
      assert.equal(result.printStarted, false);
      assert.match(result.message, /Check the printer before asking again/);
      assert.equal(printer.starts.length, 1);
    }));

  for (const state of ['RUNNING', 'PREPARE', 'PAUSE']) {
    it(`a printer that reports ${state} gets nothing`, () =>
      withHome(async (home, plate) => {
        const printer = fakePrinter({ state });
        await assert.rejects(start(home, plate, printer), new RegExp(`busy \\(${state}\\).*nothing was sent`));
        assert.equal(printer.files.size, 0);
        assert.equal(printer.starts.length, 0);
      }));
  }

  it('the external spool must hold the material the plate was sliced for', () =>
    withHome(async (home, plate) => {
      for (const tray of ['PLA', '']) {
        const printer = fakePrinter({ tray });
        await assert.rejects(start(home, plate, printer), /nothing was sent/);
        assert.equal(printer.files.size, 0);
        assert.equal(printer.starts.length, 0);
      }
    }));

  it("a card whose material is not the file's, or a file outside prints-out, never reaches the printer", () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter();
      await assert.rejects(start(home, plate, printer, 'PLA'), /sliced for TPU: nothing was sent/);
      const outside = join(home, 'other.gcode.3mf');
      writeFileSync(outside, slicedPlate(['TPU']));
      await assert.rejects(start(home, outside, printer), /prints-out/);
      const stl = join(home, 'prints-out', 'part.stl');
      writeFileSync(stl, cubeStl());
      await assert.rejects(start(home, stl, printer), /\.gcode\.3mf/);
      const twoColours = join(home, 'prints-out', 'two.gcode.3mf');
      writeFileSync(twoColours, slicedPlate(['TPU', 'PLA']));
      await assert.rejects(start(home, twoColours, printer, 'TPU'), /2 filaments/);
      const otherPrinter = join(home, 'prints-out', 'x1.gcode.3mf');
      writeFileSync(otherPrinter, slicedPlate(['TPU'], { model: 'BL-P001' }));
      await assert.rejects(start(home, otherPrinter, printer), /not sliced for the A1/);
      const twoPlates = join(home, 'prints-out', 'plates.gcode.3mf');
      writeFileSync(twoPlates, slicedPlate(['TPU'], { plates: 2 }));
      await assert.rejects(start(home, twoPlates, printer), /exactly one plate/);
      assert.deepEqual(printer.ports, []);
    }));

  it('B-497-T04: a file changed after the slice is refused before anything is sent; a start without the hash still works', () =>
    withHome(async (home, plate) => {
      const sliced = createHash('sha256')
        .update(slicedPlate(['TPU']))
        .digest('hex');
      const run = (printer: FakePrinter, fileSha256?: string) =>
        startLanPrint(
          { home, gcode3mfPath: plate, material: 'TPU', ...(fileSha256 ? { fileSha256 } : {}) },
          { config: PRINTER, accessCode: CODE, connect: printer.connect, confirmMs: 200 },
        );
      const changed = fakePrinter({ after: 'PREPARE' });
      await assert.rejects(run(changed, 'a'.repeat(64)), /changed since it was sliced: nothing was sent/);
      assert.deepEqual(changed.ports, []);
      assert.equal(changed.starts.length, 0);
      const same = fakePrinter({ after: 'PREPARE' });
      assert.equal((await run(same, sliced)).printStarted, true);
      const older = fakePrinter({ after: 'PREPARE' });
      assert.equal((await run(older)).printStarted, true);
    }));

  it('F-087-T16: a start changes what a resume card is tied to, as a pause does', () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter({ after: 'PREPARE' });
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ base: { id: 'NERV-02', name: 'T' }, prints: { printer: PRINTER } }),
      );
      writePrinterAccessCode(home, CODE);
      const read = async () => (await readBasePrinter(home, printer.connect)).print!.id;
      // No start time and no line number: a second run of the same file reads the same.
      printer.set('PAUSE', { subtask_name: 'nerv-neutral.gcode.3mf', layer_num: 3, mc_percent: 5 });
      const before = await read();
      assert.equal(await read(), before);
      printer.set('IDLE');
      await start(home, plate, printer);
      printer.set('PAUSE');
      assert.notEqual(await read(), before);
    }));

  it('a connection that drops during the upload never gets the start command', () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter({ dropOnStore: true, after: 'PREPARE' });
      await assert.rejects(start(home, plate, printer), /dropped during the upload; the print was not started/);
      assert.equal(printer.starts.length, 0);
    }));

  it('a wrong access code stops at login, and the error never carries the code', () =>
    withHome(async (home, plate) => {
      const printer = fakePrinter();
      const error = await startLanPrint(
        { home, gcode3mfPath: plate, material: 'TPU' },
        { config: PRINTER, accessCode: 'zz99zz99', connect: printer.connect, confirmMs: 200 },
      ).catch((e: Error) => e);
      assert.ok(error instanceof Error);
      assert.match(error.message, /refused the LAN access code/);
      assert.doesNotMatch(error.message, /zz99zz99/);
      assert.equal(printer.files.size, 0);
      assert.equal(printer.starts.length, 0);
    }));

  it('the real connection refuses under the test runner', () => {
    assert.throws(() => tlsPrinterConnect(PRINTER)(8883), /must inject a printer connection/);
  });

  it('prints.printer takes a private IPv4 address and a serial only', () => {
    assert.deepEqual(validatePrintsConfig({ accept: ['NERV-01'], printer: PRINTER }).printer, PRINTER);
    for (const bad of [
      { host: '8.8.8.8', serial: PRINTER.serial },
      { host: 'printer.local', serial: PRINTER.serial },
      { host: '192.168.0.255', serial: PRINTER.serial },
      { host: PRINTER.host, serial: 'x' },
      { ...PRINTER, accessCode: CODE },
      { host: PRINTER.host, serial: PRINTER.serial },
    ])
      assert.throws(() => validateLanPrinterConfig(bad), /Invalid prints.printer/);
  });

  it('reads the material a plate was sliced for', () => {
    assert.equal(slicedPlateMaterial(slicedPlate(['tpu'])), 'TPU');
  });

  it("F-121-T08: a CLI slice with no printer_model_id is the A1's when its printer_model is Bambu Lab A1, nothing weaker", () => {
    assert.equal(slicedPlateMaterial(slicedPlate(['TPU'], { model: '', printerModel: 'Bambu Lab A1' })), 'TPU');
    for (const printerModel of ['Bambu Lab A1 mini', 'Bambu Lab P1S', ''])
      assert.throws(
        () => slicedPlateMaterial(slicedPlate(['TPU'], { model: '', printerModel })),
        /not sliced for the A1/,
        printerModel,
      );
    assert.throws(() => slicedPlateMaterial(slicedPlate(['TPU'], { model: '' })), /not sliced for the A1/);
    // Unreadable project settings are refused, never taken as the A1.
    assert.throws(
      () =>
        slicedPlateMaterial(
          storedZip({
            'Metadata/project_settings.config': '{"printer_model": "Bambu Lab A1"',
            'Metadata/slice_info.config':
              '<config><plate><metadata key="index" value="1"/><metadata key="printer_model_id" value=""/>' +
              '<filament id="1" type="TPU"/></plate></config>',
          }),
        ),
      /not sliced for the A1/,
    );
    // A non-empty id still decides alone.
    assert.throws(
      () => slicedPlateMaterial(slicedPlate(['TPU'], { model: 'C12', printerModel: 'Bambu Lab A1' })),
      /not sliced for the A1/,
    );
  });
});

describe('F-087-T08: printer.start through the gate', () => {
  it('a chat print on a base with a LAN printer proposes printer.start; it runs only from the owner card', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lan-gate-'));
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      const profiles = [
        {
          name: 'Test TPU 0.4',
          machineProfile: 'test-machine.json',
          materialProfile: 'test-tpu.json',
          processProfile: 'test-process.json',
          plateType: 'Textured PEI Plate',
        },
      ];
      writeFileSync(join(home, 'config.json'), JSON.stringify({ prints: { printer: PRINTER } }));
      writeFileSync(join(home, 'slicer-profiles.json'), JSON.stringify(profiles));
      mkdirSync(join(home, 'prints', 'kite-5'), { recursive: true });
      writeFileSync(join(home, 'prints', 'kite-5', 'foot.stl'), cubeStl('foot'));
      store.fleet.importFleet(
        {
          version: 1,
          models: [
            {
              name: 'Kite 5.1',
              parts: [
                {
                  name: 'motor foot',
                  aliases: ['piedini'],
                  file: 'kite-5/foot.stl',
                  count: 1,
                  profile: 'Test TPU 0.4',
                },
              ],
            },
          ],
          drones: [{ name: 'Wisp', model: 'Kite 5.1', parts: [] }],
        },
        undefined,
        { slicerProfiles: profiles.map((p) => p.name) },
      );
      store.slicerExec = (_bin, args) => {
        writeFileSync(args[args.indexOf('--export-3mf') + 1]!, slicedPlate(['TPU']));
        return 'estimated printing time: 42m\ntotal filament used [g] = 7.5\n';
      };
      const printer = fakePrinter({ after: 'RUNNING' });
      store.printerConnect = printer.connect;
      writePrinterAccessCode(home, CODE);

      // B-497-T03: through the gate, so the log holds the slice the card's arguments are checked against.
      const asked = store.ledger.openSortie(MISATO_SOURCE, 'stampa i piedini di Wisp', 'trusted');
      const print = { tool: 'fleet.print', stage: 'production' as const, args: { phrase: 'stampa i piedini di Wisp' } };
      // F-087-T21: the printer's spools are read before the slice.
      const reply = (await settledOutcome(store.runAction(asked, print))).result as PrintPartReply;
      assert.equal(reply.sliced, true, reply.reply);
      // B-497-T01: the arguments (and so the owner's card) name the part, the drone and the part file.
      assert.deepEqual(reply.lanPrint, {
        gcode3mfPath: reply.handoff!.gcode3mfPath,
        material: 'TPU',
        spool: 'External spool, TPU, head not known',
        plate: 'Textured PEI Plate, bed temperature unknown',
        estimate: '42m and 7.5 g',
        parts: 'motor foot x1',
        drone: 'Wisp (Kite 5.1)',
        sha256: reply.request!.part.sha256,
        // B-497-T04: sliced on this base, and still the hash of the sliced file.
        fileSha256: createHash('sha256').update(readFileSync(reply.lanPrint!.gcode3mfPath)).digest('hex'),
      });
      assert.match(reply.reply, /printer\.start/);

      const sortie = store.ledger.openSortie(MISATO_SOURCE, 'stampa i piedini di Wisp', 'trusted');
      const card = store.runAction(sortie, { tool: 'printer.start', stage: 'production', args: reply.lanPrint! });
      assert.equal(card.outcome, 'approval');
      assert.equal(card.pattern, 'blue');
      // F-087-T21: its status was read once before the slice, to name the spool; no file service, no start.
      assert.deepEqual(printer.ports, [8883], 'nothing is sent to the printer before the owner approves');
      assert.equal(printer.starts.length, 0);
      // The executor answers later; it settles into the ledger.
      const decided = await settledOutcome(store.decide(card.approvalId!, 'approve', 'owner'));
      assert.equal(decided.error, undefined);
      const result = decided.result as LanPrintResult;
      assert.equal(result.printStarted, true);
      assert.equal(printer.starts.length, 1);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('B-497-T01: printer.start refuses a non-string or oversized parts, drone or sha256 and an unknown argument', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lan-args-'));
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      const printer = fakePrinter();
      store.printerConnect = printer.connect;
      const args = { gcode3mfPath: join(home, 'prints-out', 'x.gcode.3mf'), material: 'TPU' };
      for (const key of ['parts', 'drone', 'sha256'])
        for (const bad of [4, 'x'.repeat(1001)])
          assert.throws(() => execute(store, 'printer.start', { ...args, [key]: bad }), /up to 1000 characters/);
      assert.throws(() => execute(store, 'printer.start', { ...args, copies: 2 }), /Arguments allowed/);
      assert.deepEqual(printer.ports, []);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a base without prints.printer or without the access code refuses and sends nothing', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lan-none-'));
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      const printer = fakePrinter();
      store.printerConnect = printer.connect;
      const args = { gcode3mfPath: join(home, 'prints-out', 'x.gcode.3mf'), material: 'TPU' };
      assert.throws(() => execute(store, 'printer.start', args), /use bambu.handoff instead/);
      writeFileSync(join(home, 'config.json'), JSON.stringify({ prints: { printer: PRINTER } }));
      assert.throws(() => execute(store, 'printer.start', args), /access code is not set/);
      assert.deepEqual(printer.ports, []);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
