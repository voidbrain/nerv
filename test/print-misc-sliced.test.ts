import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { receivePartTransfer } from '../src/print-transfer.ts';
import { Store } from '../src/store.ts';
import { storedZip } from './fixtures/print-meshes.ts';

// F-121-T11: a sliced file in the misc folder prints as it is. Invented files only.
const sha = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/** A sliced plate as Bambu Studio writes it: A1, plate 1, one filament, time, grams, bed. */
function sliced(options: { printer?: string; material?: string } = {}): Buffer {
  return storedZip({
    'Metadata/project_settings.config': JSON.stringify({
      printer_model: options.printer ?? 'Bambu Lab A1',
      curr_bed_type: 'Textured PEI Plate',
      textured_plate_temp: ['60'],
    }),
    'Metadata/slice_info.config':
      '<?xml version="1.0" encoding="UTF-8"?><config><plate><metadata key="index" value="1"/>' +
      '<metadata key="prediction" value="2520"/><metadata key="weight" value="7.5"/>' +
      '<metadata key="printer_model_id" value=""/>' +
      `<filament id="1" type="${options.material ?? 'PLA'}" color="#808080" used_g="7.5"/></plate></config>`,
    'Metadata/plate_1.gcode': 'G28\n',
  });
}

function withSliced(file: Buffer, work: (store: Store, home: string, calls: string[][]) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'nerv-print-sliced-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const calls: string[][] = [];
  store.slicerExec = (bin, args) => {
    calls.push([bin, ...args]);
    return '';
  };
  try {
    writeFileSync(join(home, 'slicer-profiles.json'), '[]');
    mkdirSync(join(home, 'prints', 'misc'), { recursive: true });
    writeFileSync(join(home, 'prints', 'misc', 'hook.gcode.3mf'), file);
    work(store, home, calls);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const print = (store: Store, phrase: string) => execute(store, 'fleet.print', { phrase }) as PrintPartReply;

describe('F-121-T11: a sliced file in misc prints as it is', () => {
  it('goes to the hand-off with the plate, time and grams of the file, without slicing', () => {
    const file = sliced();
    withSliced(file, (store, home, calls) => {
      const reply = print(store, 'print hook from misc');
      assert.equal(reply.sliced, true, reply.reply);
      assert.equal(calls.length, 0);
      assert.equal(reply.handoff?.printTimeText, '42m');
      assert.equal(reply.handoff?.filamentGrams, 7.5);
      assert.match(String(reply.handoff?.gcode3mfPath), /prints-out[\\/].+\.gcode\.3mf$/);
      assert.deepEqual(readFileSync(String(reply.handoff?.gcode3mfPath)), file);
      assert.match(reply.reply, /Textured PEI Plate, 60 °C/);
      assert.match(reply.reply, /42m/);
      assert.ok(home);
    });
  });

  it('answers in Italian to an Italian phrase', () => {
    withSliced(sliced(), (store) => {
      const reply = print(store, 'stampa hook da misc');
      assert.equal(reply.sliced, true, reply.reply);
      assert.doesNotMatch(reply.reply, /Sliced|Not sliced/);
      assert.match(reply.reply, /già affettato|dal file/);
    });
  });

  it('refuses a file sliced for another printer, in both languages', () => {
    withSliced(sliced({ printer: 'Bambu Lab X1 Carbon' }), (store, _home, calls) => {
      const en = print(store, 'print hook from misc');
      assert.equal(en.sliced, false);
      assert.equal(en.handoff, undefined);
      assert.match(en.reply, /not sliced for the A1/);
      const it = print(store, 'stampa hook da misc');
      assert.equal(it.sliced, false);
      assert.match(it.reply, /non è affettato per l'A1/);
      assert.equal(calls.length, 0);
    });
  });
});

describe('F-121-T11: the slicing base gets a sliced file over the Kaji line', () => {
  const request = (file: Buffer) => ({
    version: 1,
    request: {
      version: 1,
      part: { file: 'misc/hook.gcode.3mf', sha256: sha(file), bytes: file.length },
      profileName: 'sliced file',
      prints: 1,
    },
  });

  it('keeps it in prints-out under its hash and reads time and grams from it, without a slicer', async () => {
    const file = sliced();
    const home = mkdtempSync(join(tmpdir(), 'nerv-print-sliced-recv-'));
    try {
      let ran = false;
      const exec = () => {
        ran = true;
        return '';
      };
      const answer = await receivePartTransfer(
        home,
        ['NERV-01'],
        'NERV-01',
        { ...request(file), content: file.toString('base64') },
        { exec, lanPrinter: true },
      );
      assert.equal(answer.status, 200, JSON.stringify(answer.value));
      const { sliced: plate } = answer.value as {
        sliced: { outputPath: string; estimate: unknown; fileSha256: string };
      };
      assert.equal(ran, false);
      assert.deepEqual(readFileSync(plate.outputPath), file);
      assert.equal(plate.fileSha256, sha(file));
      assert.deepEqual(plate.estimate, { printTimeText: '42m', filamentGrams: 7.5 });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('refuses a file for another printer, and one that does not match its hash', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-print-sliced-recv-'));
    try {
      const other = sliced({ printer: 'Bambu Lab X1 Carbon' });
      const refused = await receivePartTransfer(home, ['NERV-01'], 'NERV-01', {
        ...request(other),
        content: other.toString('base64'),
      });
      assert.equal(refused.status, 422);
      assert.match(JSON.stringify(refused.value), /not sliced for the A1/);
      const file = sliced();
      const wrong = await receivePartTransfer(home, ['NERV-01'], 'NERV-01', {
        ...request(file),
        content: sliced({ material: 'TPU' }).toString('base64'),
      });
      assert.equal(wrong.status, 422);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
