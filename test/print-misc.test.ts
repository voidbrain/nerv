import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import { parseMiscPhrase } from '../src/print-misc.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { Store } from '../src/store.ts';
import { cubeStl } from './fixtures/print-meshes.ts';

// F-121-T10: invented files and profiles only.
const profile = (name: string, material: string) => ({
  name,
  machineProfile: 'm.json',
  materialProfile: `${material}.json`,
  processProfile: 'p.json',
  plateType: 'Textured PEI Plate',
});

function withMisc(profiles: unknown[], work: (store: Store, home: string, calls: string[][]) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'nerv-print-misc-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const calls: string[][] = [];
  store.slicerExec = (bin, args) => {
    calls.push([bin, ...args]);
    writeFileSync(args[args.indexOf('--export-3mf') + 1]!, 'PK-sliced');
    return 'estimated printing time: 42m\ntotal filament used [g] = 7.5\n';
  };
  try {
    writeFileSync(join(home, 'slicer-profiles.json'), JSON.stringify(profiles));
    mkdirSync(join(home, 'prints', 'misc'), { recursive: true });
    writeFileSync(join(home, 'prints', 'misc', 'cable-clip.stl'), cubeStl('clip'));
    writeFileSync(join(home, 'prints', 'misc', 'spool-holder-a.stl'), cubeStl('holder a'));
    writeFileSync(join(home, 'prints', 'misc', 'spool-holder-b.stl'), cubeStl('holder b'));
    work(store, home, calls);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const print = (store: Store, phrase: string) => execute(store, 'fleet.print', { phrase }) as PrintPartReply;
const PLA = profile('Test PLA 0.4', 'pla');
const TPU = profile('Test TPU 0.4', 'tpu');

describe('F-121-T10: the misc folder phrase', () => {
  for (const [phrase, expected] of [
    ['stampa cable clip da misc', { name: 'cable clip' }],
    ['stampa il cable clip da misc, 2 copie', { name: 'cable clip', count: 2 }],
    ['print cable clip from misc x3 in tpu', { name: 'cable clip', count: 3, material: 'TPU' }],
    ['print 2 cable clip from the misc folder.', { name: 'cable clip', count: 2 }],
    ['stampa 2 copie di clip da misc', { name: 'clip', count: 2 }],
    ['stampa due clip da misc', { name: 'clip', count: 2 }],
    ['stampa clip da misc in due copie', { name: 'clip', count: 2 }],
    ['print two copies of clip from misc in PLA', { name: 'clip', count: 2, material: 'PLA' }],
    ['stampa clip in PLA da misc per favore', { name: 'clip', material: 'PLA' }],
    ['stampa la clip dalla cartella misc', { name: 'clip' }],
    ['stampa supporto di bobina da misc', { name: 'supporto di bobina' }],
    ['stampa clip di TPU da misc', { name: 'clip', material: 'TPU' }],
  ] as const) {
    it(`parses "${phrase}"`, () => assert.deepEqual(parseMiscPhrase(phrase), expected));
  }
  it('leaves a part phrase alone', () => assert.equal(parseMiscPhrase('print the feet for Wisp'), undefined));
});

describe('F-121-T10: printing from misc', () => {
  it('slices the file it names, with the count, and says which file it picked', () => {
    withMisc([PLA], (store, home, calls) => {
      const reply = print(store, 'print cable clip from misc, 2 copies');
      assert.equal(reply.sliced, true);
      assert.match(reply.reply, /misc\/cable-clip\.stl from misc: 2 copies, profile Test PLA 0\.4 \(PLA/);
      assert.equal(reply.request?.part.file, 'misc/cable-clip.stl');
      assert.equal(reply.request?.copies, 2);
      assert.equal(calls.length, 1);
      assert.equal(readFileSync(join(home, 'prints', 'misc', 'cable-clip.stl'), 'utf8').length > 0, true);
      assert.ok(reply.handoff);
    });
  });

  it('takes the material the owner names, in Italian too', () => {
    withMisc([PLA, TPU], (store) => {
      const reply = print(store, 'stampa cable clip da misc in TPU');
      assert.equal(reply.request?.profileName, 'Test TPU 0.4');
      assert.match(reply.reply, /bobina esterna/);
    });
  });

  it('asks which material when the base has several and none is named', () => {
    withMisc([PLA, TPU], (store, _home, calls) => {
      const reply = print(store, 'print cable clip from misc');
      assert.equal(reply.needsAnswer, true);
      assert.match(reply.reply, /Which material\? Allowed profiles: Test PLA 0\.4, Test TPU 0\.4/);
      assert.equal(calls.length, 0);
    });
  });

  it('asks when several files match', () => {
    withMisc([PLA], (store, _home, calls) => {
      const reply = print(store, 'print spool holder from misc');
      assert.equal(reply.needsAnswer, true);
      assert.match(reply.reply, /several files in misc: spool-holder-a\.stl, spool-holder-b\.stl/);
      assert.equal(calls.length, 0);
    });
  });

  it('lists the folder when nothing matches', () => {
    withMisc([PLA], (store, _home, calls) => {
      const reply = print(store, 'print gancio from misc');
      assert.equal(reply.needsAnswer, true);
      assert.match(
        reply.reply,
        /No file in misc matches "gancio"\. Files in misc: cable-clip\.stl, spool-holder-a\.stl/,
      );
      assert.equal(calls.length, 0);
    });
  });

  it('refuses a profile the base does not allow', () => {
    withMisc([PLA], (store, _home, calls) => {
      const reply = print(store, 'print cable clip from misc in PETG');
      assert.equal(reply.needsAnswer, true);
      assert.match(reply.reply, /No slicer profile for PETG/);
      assert.equal(calls.length, 0);
    });
  });

  it('answers an Italian phrase in Italian: the question and the slice', () => {
    withMisc([PLA, TPU], (store) => {
      assert.match(print(store, 'stampa cable clip da misc').reply, /^misc\/cable-clip\.stl: Quale materiale\?/);
      assert.match(print(store, 'stampa spool holder da misc').reply, /corrisponde a più file in misc/);
      assert.match(print(store, 'stampa gancio da misc').reply, /Nessun file in misc corrisponde a "gancio"/);
      const reply = print(store, 'stampa cable clip da misc in TPU, 2 copie').reply;
      assert.match(
        reply,
        /^Affettato misc\/cable-clip\.stl da misc: 2 copie, profilo Test TPU 0\.4 \(TPU, bobina esterna/,
      );
    });
  });

  it('does not slice a file that is already sliced', () => {
    withMisc([PLA], (store, home, calls) => {
      writeFileSync(join(home, 'prints', 'misc', 'hook.gcode.3mf'), 'PK-sliced');
      const reply = print(store, 'print hook from misc');
      assert.equal(reply.sliced, false);
      assert.match(reply.reply, /hook\.gcode\.3mf is already sliced/);
      assert.equal(calls.length, 0);
    });
  });

  it('takes the filament from the profile, not from another word of its name', () => {
    withMisc([TPU], (store) => {
      const reply = print(store, 'print cable clip from misc in test');
      assert.match(reply.reply, /\(TPU, external spool/);
    });
  });
});
