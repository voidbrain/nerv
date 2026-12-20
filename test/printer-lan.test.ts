// F-087-T08: printer.start against a fake A1 (an MQTT broker and an FTPS file-service double over in-memory streams).
// The test runner can never reach a real printer: the real connection refuses under it, and every test injects this one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair, type Duplex } from 'node:stream';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import { validatePrintsConfig } from '../src/print-transfer.ts';
import {
  slicedPlateMaterial,
  startLanPrint,
  tlsPrinterConnect,
  validateLanPrinterConfig,
  writePrinterAccessCode,
  type LanPrintResult,
  type PrinterConnect,
} from '../src/printer-lan.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { MISATO_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { cubeStl, slicedPlate, storedZip } from './fixtures/print-meshes.ts';

// Invented printer identity and code: documentation addresses only.
const PRINTER = { host: '192.168.0.50', serial: '00M00A000000000', ca: 'C:\\invented\\printer.cer' };
const CODE = 'ab12cd34';
const DATA_PORT = 4 * 256 + 1;

interface FakeOptions {
  state?: string;
  tray?: string;
  /** The state the printer reports after the start command; none: it never confirms. */
  after?: string;
  /** The broker drops the connection when the file service is asked to store. */
  dropOnStore?: boolean;
}

interface FakePrinter {
  connect: PrinterConnect;
  ports: number[];
  starts: Record<string, unknown>[];
  files: Map<string, Buffer>;
  logins: string[];
}

function mqttPacket(type: number, body: Buffer): Buffer {
  const length: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    length.push(byte);
  } while (n > 0);
  return Buffer.concat([Buffer.from([type, ...length]), body]);
}
const mqttString = (text: string) => {
  const b = Buffer.from(text);
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
};

/** A fake A1: its local broker answers pushall with `state` and the external spool's `tray`; its file service stores. */
function fakePrinter(options: FakeOptions = {}): FakePrinter {
  const ports: number[] = [];
  const starts: Record<string, unknown>[] = [];
  const files = new Map<string, Buffer>();
  const logins: string[] = [];
  let storing: { name: string; done: (bytes: Buffer) => void } | undefined;
  let mqttServer: Duplex | undefined;
  const report = (server: Duplex, print: Record<string, unknown>) =>
    server.write(
      mqttPacket(
        0x30,
        Buffer.concat([mqttString(`device/${PRINTER.serial}/report`), Buffer.from(JSON.stringify({ print }))]),
      ),
    );
  const broker = (server: Duplex) => {
    mqttServer = server;
    let buffer = Buffer.alloc(0);
    server.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let length = 0,
          shift = 0,
          at = 1;
        for (; at < buffer.length; at += 1) {
          length += (buffer[at]! & 0x7f) << shift;
          shift += 7;
          if ((buffer[at]! & 0x80) === 0) break;
        }
        if (buffer.length < at + 1 + length) return;
        const type = buffer[0]! >> 4;
        const body = buffer.subarray(at + 1, at + 1 + length);
        buffer = buffer.subarray(at + 1 + length);
        if (type === 1) {
          // CONNECT: protocol name (6), level, flags, keep-alive (4), then client id, user and password.
          let i = 10;
          const field = () => {
            const n = body.readUInt16BE(i);
            const value = body.toString('utf8', i + 2, i + 2 + n);
            i += 2 + n;
            return value;
          };
          field();
          const user = field();
          const password = field();
          logins.push(user);
          server.write(Buffer.from([0x20, 2, 0, user === 'bblp' && password === CODE ? 0 : 5]));
        } else if (type === 8) server.write(Buffer.from([0x90, 3, body[0]!, body[1]!, 0]));
        else if (type === 3) {
          const topicLength = body.readUInt16BE(0);
          assert.equal(body.toString('utf8', 2, 2 + topicLength), `device/${PRINTER.serial}/request`);
          const message = JSON.parse(body.subarray(2 + topicLength).toString('utf8'));
          if (message.pushing?.command === 'pushall') {
            // A partial update first: it has no external spool, so it decides nothing.
            report(server, { gcode_state: 'RUNNING' });
            report(server, { gcode_state: options.state ?? 'IDLE', vt_tray: { tray_type: options.tray ?? 'TPU' } });
          }
          if (message.print?.command === 'project_file') {
            starts.push(message.print);
            if (options.after) report(server, { gcode_state: options.after });
          }
        }
      }
    });
  };
  const fileService = (server: Duplex) => {
    server.write('220-Welcome\r\n220 ready\r\n');
    let text = '';
    server.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
      let end: number;
      while ((end = text.indexOf('\r\n')) >= 0) {
        const line = text.slice(0, end);
        text = text.slice(end + 2);
        const [verb, ...rest] = line.split(' ');
        const arg = rest.join(' ');
        if (verb === 'USER') server.write('331 password\r\n');
        else if (verb === 'PASS') server.write(arg === CODE ? '230 in\r\n' : '530 no\r\n');
        else if (verb === 'PBSZ' || verb === 'PROT' || verb === 'TYPE') server.write('200 ok\r\n');
        // Another address in the reply: NERV must still connect to the configured printer only.
        else if (verb === 'PASV') server.write(`227 Entering Passive Mode (203,0,113,9,4,1)\r\n`);
        else if (verb === 'STOR') {
          if (options.dropOnStore) mqttServer?.destroy();
          storing = {
            name: arg,
            done: (bytes) => {
              files.set(arg, bytes);
              server.write('226 stored\r\n');
            },
          };
          server.write('150 go\r\n');
        } else if (verb === 'QUIT') server.write('221 bye\r\n');
      }
    });
  };
  const dataService = (server: Duplex) => {
    const chunks: Buffer[] = [];
    server.on('data', (chunk: Buffer) => chunks.push(chunk));
    server.on('end', () => {
      storing?.done(Buffer.concat(chunks));
      server.end();
    });
  };
  return {
    ports,
    starts,
    files,
    logins,
    connect: async (port) => {
      ports.push(port);
      const [client, server] = duplexPair();
      if (port === 8883) broker(server);
      else if (port === 990) fileService(server);
      else if (port === DATA_PORT) dataService(server);
      else throw new Error(`unexpected port ${port}`);
      return client;
    },
  };
}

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

      const reply = execute(store, 'fleet.print', { phrase: 'stampa i piedini di Wisp' }) as PrintPartReply;
      assert.equal(reply.sliced, true, reply.reply);
      // B-497-T01: the arguments (and so the owner's card) name the part, the drone and the part file.
      assert.deepEqual(reply.lanPrint, {
        gcode3mfPath: reply.handoff!.gcode3mfPath,
        material: 'TPU',
        parts: 'motor foot x1',
        drone: 'Wisp (Kite 5.1)',
        sha256: reply.request!.part.sha256,
      });
      assert.match(reply.reply, /printer\.start/);

      const sortie = store.ledger.openSortie(MISATO_SOURCE, 'stampa i piedini di Wisp', 'trusted');
      const card = store.runAction(sortie, { tool: 'printer.start', stage: 'production', args: reply.lanPrint! });
      assert.equal(card.outcome, 'approval');
      assert.equal(card.pattern, 'blue');
      assert.deepEqual(printer.ports, [], 'nothing reaches the printer before the owner approves');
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
