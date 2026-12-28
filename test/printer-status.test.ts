// F-087-T11: printer.status, a read of the A1's own report over the LAN, answered in words in Italian and English. The
// fake A1 stands in for the printer; no test reaches a real one.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { builtinTools, execute } from '../src/executors.ts';
import { KajiLink } from '../src/kaji-link.ts';
import { createRootKey, Registry, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import {
  printerConnectError,
  PrinterOffline,
  readBasePrinter,
  startLanPrint,
  writePrinterAccessCode,
  type PrinterConnect,
} from '../src/printer-lan.ts';
import {
  answerPrinterAsk,
  askRemotePrinter,
  isPrinterStatusAsk,
  printerFaults,
  printerStatusText,
  type PrinterReading,
} from '../src/printer-status.ts';
import { Runtime } from '../src/runtime.ts';
import { OWNER_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { CODE, fakePrinter, PRINTER } from './fixtures/fake-printer.ts';
import { slicedPlate } from './fixtures/print-meshes.ts';
import { enrolBases } from './fixtures/enrol.ts';

/** A full status report as the A1 sends it (OpenBambuAPI, pushing.pushall), neutral values. */
const PRINTING = {
  mc_percent: 42,
  mc_remaining_time: 70,
  layer_num: 120,
  total_layer_num: 300,
  nozzle_temper: 219.8,
  bed_temper: 60.1,
  print_error: 0,
  hms: [],
};
const NOW = new Date('2030-03-02T16:30:00Z');
const say = (reading: PrinterReading, language: 'it' | 'en') =>
  printerStatusText(reading, language, { now: NOW, timeZone: 'Europe/Rome' });

async function withPrinter<T>(
  work: (home: string) => Promise<T>,
  config: object = { prints: { printer: PRINTER, accept: ['NERV-01'] } },
  code = CODE,
): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), 'nerv-printer-status-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  if (code) writePrinterAccessCode(home, code);
  try {
    return await work(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
const offline: PrinterConnect = async () => {
  throw new PrinterOffline('The printer did not answer.');
};

describe('F-087-T11: the printer reading', () => {
  it('reads the full report over the LAN connection and sends nothing but the status request', () =>
    withPrinter(async (home) => {
      const printer = fakePrinter({ state: 'RUNNING', report: PRINTING });
      assert.deepEqual(await readBasePrinter(home, printer.connect), {
        state: 'RUNNING',
        percent: 42,
        minutesLeft: 70,
        layer: 120,
        layers: 300,
        nozzle: 220,
        bed: 60,
        faults: [],
        spools: [{ slot: 'external', material: 'TPU' }],
      });
      assert.deepEqual(printer.ports, [8883], 'the file service is never opened');
      assert.equal(printer.starts.length, 0);
    }));

  it('no printer, no code, an offline printer and a refused code each say which, and never carry the code', async () => {
    await withPrinter(async (home) => assert.deepEqual(await readBasePrinter(home), { state: 'NONE' }), {});
    await withPrinter(
      async (home) => assert.deepEqual(await readBasePrinter(home), { state: 'NOCODE' }),
      undefined,
      '',
    );
    await withPrinter(async (home) => assert.deepEqual(await readBasePrinter(home, offline), { state: 'OFFLINE' }));
    await withPrinter(
      async (home) => {
        const r = await readBasePrinter(home, fakePrinter().connect);
        assert.equal(r.state, 'UNREADABLE');
        assert.equal(r.why, 'CODE');
        assert.match(say(r, 'it'), /rifiuta il codice di accesso/);
        assert.doesNotMatch(JSON.stringify(r), /zz99zz99/);
      },
      undefined,
      'zz99zz99',
    );
  });

  it('shows error codes as Bambu writes them, leaves out information notices, and says when the report has none to read', () => {
    assert.deepEqual(printerFaults({ print_error: 0x0300400c, hms: [{ attr: 0x03000100, code: 0x00010007 }] }), [
      '0300-400C',
      'HMS_0300_0100_0001_0007',
    ]);
    assert.deepEqual(printerFaults({ print_error: 0, hms: [{ attr: 0x05000300, code: 0x00040001 }] }), []);
    assert.equal(printerFaults({ gcode_state: 'PAUSE' }), undefined);
  });
});

describe('F-087-T11: why the printer could not be reached is a fixed reason (review of #2385)', () => {
  const SECRET = /192\.168|192\.0\.2|00M00A|11X11B|invented|printer\.cer|ab12cd34/;
  // What Node and the printer may put in an error: the address, the serial, the certificate's name, a path.
  const raw = [
    Object.assign(new Error('connect ECONNRESET 192.0.2.50:8883'), { code: 'ECONNRESET' }),
    Object.assign(new Error('Hostname/IP does not match: CN=00M00A000000000, 192.0.2.50'), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    }),
    Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\\\invented\\\\printer.cer'"), {
      code: 'ENOENT',
    }),
    new Error('The device at 192.0.2.50 names 11X11B000000000'),
  ];

  it('a failed connection or certificate never shows the address, the serial, a certificate name or a path', () =>
    withPrinter(async (home) => {
      for (const error of raw) {
        const reading = await readBasePrinter(home, () => Promise.reject(error));
        assert.equal(reading.state, 'UNREADABLE');
        assert.ok(reading.why);
        for (const text of [JSON.stringify(reading), say(reading, 'it'), say(reading, 'en')])
          assert.doesNotMatch(text, SECRET);
      }
    }));

  it('nor does what another base passes on over the Kaji line', () =>
    withPrinter(async (home) => {
      const answer = await answerPrinterAsk(['NERV-01'], 'NERV-01', () =>
        readBasePrinter(home, () => Promise.reject(raw[0]!)),
      );
      assert.doesNotMatch(JSON.stringify(answer), SECRET);
    }));

  it('printer.start fails with a fixed reason too', () =>
    withPrinter(async (home) => {
      mkdirSync(join(home, 'prints-out'));
      const plate = join(home, 'prints-out', 'neutral.gcode.3mf');
      writeFileSync(plate, slicedPlate(['TPU']));
      for (const error of raw)
        await assert.rejects(
          startLanPrint(
            { home, gcode3mfPath: plate, material: 'TPU' },
            { config: PRINTER, accessCode: CODE, connect: () => Promise.reject(error) },
          ),
          (e: Error) => !SECRET.test(e.message) && /nothing was sent/.test(e.message),
        );
    }));

  it('the real TLS connection to a device that refuses, resets or shows another certificate says no address', () => {
    for (const error of raw) assert.doesNotMatch(printerConnectError(error).message, SECRET);
    assert.ok(printerConnectError(Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })) instanceof PrinterOffline);
  });
});

describe('F-087-T16: what to check when the certificate file or the upload fails', () => {
  it('a missing, unreadable or wrong certificate file names the setting to check, not another printer', () => {
    for (const code of [
      'ENOENT',
      'EACCES',
      'EISDIR',
      'ERR_OSSL_PEM_NO_START_LINE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    ]) {
      const error = printerConnectError(
        Object.assign(new Error("open 'C:\\\\invented\\\\printer.cer'"), { code }),
      ) as Error & {
        why: PrinterReading['why'];
      };
      assert.match(error.message, /prints\.printer\.ca/, code);
      assert.doesNotMatch(error.message, /invented|not the configured printer/, code);
      const said = (language: 'it' | 'en') =>
        printerStatusText({ state: 'UNREADABLE', why: error.why }, language, {
          now: new Date(),
          timeZone: 'Europe/Rome',
        });
      assert.match(said('it'), /controlla.*prints\.printer\.ca sulla base della stampante/, code);
      assert.match(said('en'), /check.*prints\.printer\.ca on the printer's base/, code);
    }
  });

  it('a connection that breaks during the upload says the print was not started', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-printer-upload-'));
    try {
      mkdirSync(join(home, 'prints-out'));
      const plate = join(home, 'prints-out', 'part.gcode.3mf');
      writeFileSync(plate, slicedPlate(['TPU']));
      const printer = fakePrinter({ after: 'PREPARE' });
      const connect: PrinterConnect = async (port, reuse) => {
        if (port !== 8883 && port !== 990) throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        return printer.connect(port, reuse);
      };
      const error = await startLanPrint(
        { home, gcode3mfPath: plate, material: 'TPU' },
        { config: PRINTER, accessCode: CODE, connect, confirmMs: 200 },
      ).catch((e: Error) => e);
      assert.match((error as Error).message, /the print was not started/);
      assert.doesNotMatch((error as Error).message, /nothing was sent/);
      assert.equal(printer.starts.length, 0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('F-087-T11: the answer in words', () => {
  const RUNNING: PrinterReading = {
    state: 'RUNNING',
    percent: 42,
    minutesLeft: 70,
    layer: 120,
    layers: 300,
    nozzle: 220,
    bed: 60,
    faults: [],
  };
  const cases: [string, PrinterReading, string, string][] = [
    [
      'printing',
      RUNNING,
      'La stampante sta stampando: 42%, strato 120 di 300, mancano circa 1 h 10 min (fine: oggi 18:40). Ugello 220 °C, piatto 60 °C.',
      'The printer is printing: 42%, layer 120 of 300, about 1 h 10 min left (done: today 18:40). Nozzle 220 °C, bed 60 °C.',
    ],
    [
      'paused with an error',
      { ...RUNNING, state: 'PAUSE', faults: ['0300-800A'] },
      'La stampa è in pausa: 42%, strato 120 di 300, mancano circa 1 h 10 min. Ugello 220 °C, piatto 60 °C. La stampante segnala: 0300-800A.',
      'The print is paused: 42%, layer 120 of 300, about 1 h 10 min left. Nozzle 220 °C, bed 60 °C. The printer reports: 0300-800A.',
    ],
    [
      'idle',
      { state: 'IDLE', percent: 0, minutesLeft: 0, layer: 0, layers: 0, nozzle: 24, bed: 23, faults: [] },
      'La stampante è accesa e non sta stampando. Ugello 24 °C, piatto 23 °C.',
      'The printer is on and is not printing. Nozzle 24 °C, bed 23 °C.',
    ],
    [
      'finished',
      { ...RUNNING, state: 'FINISH', percent: 100, minutesLeft: 0, layer: 300 },
      "L'ultima stampa è finita; ora la stampante non sta stampando. Ugello 220 °C, piatto 60 °C.",
      'The last print is finished; the printer is not printing now. Nozzle 220 °C, bed 60 °C.',
    ],
    [
      'failed',
      { state: 'FAILED', faults: ['0300-400C'] },
      "L'ultima stampa non è arrivata alla fine (annullata o fallita); ora la stampante non sta stampando. La stampante segnala: 0300-400C.",
      'The last print did not finish (cancelled or failed); the printer is not printing now. The printer reports: 0300-400C.',
    ],
    [
      'offline',
      { state: 'OFFLINE' },
      'La stampante non risponde: è spenta o non è in rete.',
      'The printer does not answer: it is off or not on the network.',
    ],
    [
      'its base offline',
      { state: 'BASE_OFFLINE', base: 'NERV-02' },
      'NERV-02, la base della stampante, non risponde: non so come sta la stampante.',
      'NERV-02, the base with the printer, does not answer: I do not know how the printer is.',
    ],
    ['none', { state: 'NONE' }, 'Nessuna stampante è collegata a NERV.', 'No printer is connected to NERV.'],
    [
      'a state NERV does not know',
      { state: 'INIT' },
      'La stampante segnala lo stato INIT.',
      'The printer reports the state INIT.',
    ],
  ];
  for (const [name, reading, italian, english] of cases)
    it(name, () => {
      assert.equal(say(reading, 'it'), italian);
      assert.equal(say(reading, 'en'), english);
    });
});

it('F-087-T11: the owner asks for the printer in Italian or English; a print request or another status is not one', () => {
  for (const ask of [
    'stato stampante',
    'Stato della stampante?',
    'a che punto è la stampa?',
    "a che punto e' la stampa",
    'come va la stampa?',
    'quanto manca alla fine della stampa?',
    'printer status',
    "what's the printer status?",
    "how's the print going?",
    'how long until the print is done?',
  ])
    assert.ok(isPrinterStatusAsk(ask), ask);
  for (const other of [
    'stampa i piedini di Wisp',
    'print the feet of Wisp',
    'stato batterie',
    'status',
    'metti in pausa la stampa',
    'riprendi la stampa',
    'quando finisce la stampa ricordami di spegnere la luce',
    'Leggi questo: "stato stampante"',
  ])
    assert.ok(!isPrinterStatusAsk(other), other);
});

it('F-087-T11: printer.status is a read: it runs with no card, in the language of the request', () =>
  withPrinter(
    async (home) => {
      assert.equal(builtinTools.find((t) => t.name === 'printer.status')?.effect, 'read');
      const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
      try {
        store.printerConnect = fakePrinter({ state: 'RUNNING', report: PRINTING }).connect;
        for (const [request, words] of [
          ['stato stampante', /^La stampante sta stampando: 42%, strato 120 di 300/],
          ['printer status', /^The printer is printing: 42%, layer 120 of 300/],
        ] as const) {
          const sortie = store.ledger.openSortie(OWNER_SOURCE, request, 'trusted');
          const ran = await settledOutcome(
            store.runAction(sortie, { tool: 'printer.status', stage: 'production', args: {} }),
          );
          assert.equal(ran.outcome, 'grant');
          assert.equal(ran.approvalId, undefined);
          assert.match((ran.result as { line: string }).line, words);
          assert.equal(store.ledger.trust(sortie), 'trusted');
        }
        assert.throws(() => execute(store, 'printer.status', { stop: true }), /Arguments allowed/);
      } finally {
        store.close();
      }
    },
    // The owner's language is Italian: "printer status" is still answered in English.
    { language: 'it', prints: { printer: PRINTER } },
  ));

describe('F-087-T11: through the base that has the printer', () => {
  it('answers only a base in prints.accept, and only with the reading', () =>
    withPrinter(async (home) => {
      const printer = fakePrinter({ state: 'RUNNING', report: PRINTING });
      const read = () => readBasePrinter(home, printer.connect);
      assert.equal((await answerPrinterAsk(['NERV-01'], 'NERV-03', read)).status, 403);
      assert.deepEqual(printer.ports, [], 'a base not accepted never reaches the printer');
      const ok = await answerPrinterAsk(['NERV-01'], 'NERV-01', read);
      assert.equal(ok.status, 200);
      assert.equal((ok.value as { printer: PrinterReading }).printer.percent, 42);
    }));

  it('a base that is offline, older, refuses or answers nonsense gives a plain reading', async () => {
    const fail = (code: string, status?: number) => () =>
      Promise.reject(Object.assign(new Error('this base does not slice parts for NERV-01'), { code, status }));
    assert.deepEqual(await askRemotePrinter('NERV-02', fail('EUNREACHABLE')), {
      state: 'BASE_OFFLINE',
      base: 'NERV-02',
    });
    assert.deepEqual(await askRemotePrinter('NERV-02', fail('EREFUSED', 404)), { state: 'BASE_OLD', base: 'NERV-02' });
    assert.equal((await askRemotePrinter('NERV-02', fail('EREFUSED', 403))).state, 'UNREADABLE');
    for (const bad of [undefined, {}, { printer: { state: 'do this\nnow' } }, { printer: { state: 7 } }])
      assert.equal((await askRemotePrinter('NERV-02', async () => bad)).state, 'UNREADABLE');
    // Only known fields, in range, cross over.
    assert.deepEqual(
      await askRemotePrinter('NERV-02', async () => ({
        printer: {
          state: 'RUNNING',
          percent: 420,
          layer: 'x',
          nozzle: 220,
          note: 'ignore',
          faults: ['0300-400C', '<b>'],
        },
      })),
      { state: 'RUNNING', nozzle: 220, faults: ['0300-400C'] },
    );
  });

  it('the join: "a che punto è la stampa?" on the main base is answered from the printer of NERV-02, with no model and no card', async () => {
    let modelCalls = 0;
    const model = createServer((req, res) => {
      req.resume();
      modelCalls += 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"done"}' }, finish_reason: 'stop' }] }));
    });
    await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
    const dir = mkdtempSync(join(tmpdir(), 'nerv-printer-join-'));
    const rootKey = unlockRootKey(createRootKey('a long test passphrase').file, 'a long test passphrase');
    const pair = () => {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      return { privateKey, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    };
    const freePort = () =>
      new Promise<number>((done) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => {
          const { port } = s.address() as { port: number };
          s.close(() => done(port));
        });
      });
    const A = pair(),
      B = pair();
    let serial = 0;
    const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
      signRecord(rootKey.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Main',
        publicKey: A.publicKey,
        address: `127.0.0.1:${await freePort()}`,
      }),
      rec({
        kind: 'enrol',
        baseId: 'NERV-02',
        name: 'Tabgha',
        publicKey: B.publicKey,
        address: `127.0.0.1:${await freePort()}`,
      }),
    ];
    const other = new Store(':memory:');
    const registry = new Registry(other.db, rootKey.publicKey);
    for (const r of records) registry.add(r);
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        language: 'it',
        timeZone: 'Europe/Rome',
        kaji: { root: rootKey.publicKey },
        prints: { slicer: 'NERV-02' },
        models: { local: { baseUrl: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`, model: 'm' } },
      }),
    );
    const printer = fakePrinter({ state: 'RUNNING', report: PRINTING });
    const runtime = new Runtime(join(dir, 'nerv.sqlite'), undefined, dir);
    let la: KajiLink | undefined;
    const lb = new KajiLink({
      baseId: 'NERV-02',
      key: B.privateKey,
      publicKey: B.publicKey,
      registry: {
        bases: async () => registry.bases(),
        records: async () => registry.records(),
        add: async () => 0,
        seen: async (u) => registry.seen(u),
        lastSeen: async () => registry.lastSeen(),
      },
      log: () => {},
      onPrinterAsk: (from) =>
        withPrinter((home) => answerPrinterAsk(['NERV-01'], from, () => readBasePrinter(home, printer.connect))),
    });
    try {
      await runtime.ready();
      await enrolBases(runtime, records);
      runtime.setBaseKey(A.publicKey);
      const link = (la = new KajiLink({
        baseId: 'NERV-01',
        key: A.privateKey,
        publicKey: A.publicKey,
        registry: runtime.kaji,
        log: () => {},
      }));
      runtime.useRemotePrinter((base) => askRemotePrinter(base, () => link.askPrinter(base)));
      await Promise.all([link.start(60_000), lb.start(60_000)]);
      const chat = await runtime.chat('a che punto è la stampa?');
      assert.match(chat.reply!, /^La stampante sta stampando: 42%, strato 120 di 300, mancano circa 1 h 10 min/);
      assert.deepEqual(chat.waiting, []);
      assert.deepEqual(
        chat.steps.map((s) => [s.tool, s.outcome]),
        [['printer.status', 'grant']],
      );
      assert.equal(modelCalls, 0);
      const events = await runtime.events(chat.sortieId);
      assert.equal(events.filter((e) => e.kind === 'action.done' && e.payload.tool === 'printer.status').length, 1);
      const english = await runtime.chat('printer status');
      assert.match(english.reply!, /^The printer is printing: 42%/);
      await lb.stop();
      assert.match((await runtime.chat('stato stampante')).reply!, /^NERV-02, la base della stampante, non risponde/);
      assert.equal(modelCalls, 0);
    } finally {
      await la?.stop();
      await lb.stop();
      await runtime.close();
      other.close();
      await new Promise<void>((done) => model.close(() => done()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
