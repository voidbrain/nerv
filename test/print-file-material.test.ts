// F-121-T14: a 3MF prints in the material written in it when the owner names none. Invented models and profiles only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { execute } from '../src/executors.ts';
import { keepModel, miscMaterial, readModel } from '../src/model-file.ts';
import { aboutModel } from '../src/model-view.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { Store } from '../src/store.ts';
import { boxTriangles, cubeStl, storedZip, threeMf } from './fixtures/print-meshes.ts';

/** A 3MF whose project lists `types`, its parts set to the filaments `used` (from 1), as Bambu Studio writes it. */
function madeIn(types: unknown, used: (number | undefined)[] = []): Buffer {
  const text = threeMf(boxTriangles([0, 0, 0], [40, 30, 10])).toString('utf8');
  return storedZip({
    '3D/3dmodel.model': text.slice(text.indexOf('<?xml'), text.indexOf('</model>') + '</model>'.length),
    'Metadata/project_settings.config': JSON.stringify({ filament_type: types }),
    'Metadata/model_settings.config': `<config>${used
      .map(
        (n, i) => `<object id="${i + 1}">${n === undefined ? '' : `<metadata key="extruder" value="${n}"/>`}</object>`,
      )
      .join('')}</config>`,
  });
}
const material = (content: Buffer) => readModel('x.3mf', content).about.material;

describe('F-121-T14: the material written in a 3MF', () => {
  it('is the one its parts are set to, not every filament of the project', () => {
    assert.equal(material(madeIn(['PLA'])), 'PLA');
    assert.equal(material(madeIn(['PLA', 'PLA'])), 'PLA');
    assert.equal(material(madeIn(['PLA', 'PLA', 'TPU'], [2, 2])), 'PLA');
    assert.equal(material(madeIn(['PLA', 'TPU'], [2])), 'TPU');
  });
  it('is none when the parts are of several, when nothing says it, or when it is no plain word', () => {
    assert.equal(material(madeIn(['PLA', 'TPU'], [1, 2])), undefined);
    assert.equal(material(madeIn(['PLA', 'TPU'])), undefined);
    assert.equal(material(madeIn(['PLA'], [7])), undefined);
    for (const odd of [[], [''], 'PLA; M999', ['PLA <b>'], [3], [null], { a: 1 }, 'P'.repeat(40)])
      assert.equal(material(madeIn(odd)), undefined, JSON.stringify(odd));
  });
  it('is none when an object does not say which of several filaments it is in', () => {
    assert.equal(material(madeIn(['PLA', 'TPU'], [undefined, 2])), undefined);
    assert.equal(material(madeIn(['PLA', 'TPU'], [0, 2])), undefined);
    assert.equal(material(madeIn(['PLA', 'PLA'], [undefined, 2])), 'PLA');
  });
  it('is found in a moment in a file made to be slow: many objects that say nothing, many filaments', () => {
    const settings = {
      'Metadata/project_settings.config': JSON.stringify({ filament_type: Array(300_000).fill('PLA') }),
      'Metadata/model_settings.config': '<object>'.repeat(300_000),
    };
    const start = performance.now();
    assert.equal(miscMaterial('unused', 'x.3mf', storedZip(settings)), 'PLA');
    assert.ok(performance.now() - start < 3000);
  });
  it('is said on the page, also one NERV does not know', () => {
    const { about } = readModel('x.3mf', madeIn(['PA-CF']));
    assert.equal(about.material, 'PA-CF');
    assert.match(aboutModel(about, 'en'), /The file's filament is PA-CF\./);
    assert.match(aboutModel(about, 'it'), /Il filamento del file è PA-CF\./);
  });
});

function homeWith(t: TestContext, profiles = ['Test PLA', 'Test TPU']) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-file-material-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'process.json'), JSON.stringify({ name: 'p' }));
  const profile = (name: string) => ({
    name,
    machineProfile: 'm.json',
    materialProfile: 'f.json',
    processProfile: join(home, 'process.json'),
    plateType: 'Textured PEI Plate',
  });
  writeFileSync(join(home, 'slicer-profiles.json'), JSON.stringify(profiles.map(profile)));
  mkdirSync(join(home, 'prints', 'misc'), { recursive: true });
  store.slicerExec = (_bin, args) => {
    writeFileSync(args[args.indexOf('--export-3mf') + 1]!, 'PK-sliced');
    return 'estimated printing time: 42m\ntotal filament used [g] = 7.5\n';
  };
  return {
    put: (name: string, content: Buffer) => writeFileSync(join(home, 'prints', 'misc', name), content),
    drop: (name: string, content: Buffer) => keepModel(home, name, readModel(name, content)),
    print: (phrase: string, answer?: string) =>
      execute(store, 'fleet.print', { phrase, ...(answer ? { answer } : {}) }) as PrintPartReply,
  };
}

describe('F-121-T14: printing it', () => {
  for (const how of ['put', 'drop'] as const)
    it(`takes the file's own material and says so (${how})`, (t) => {
      const base = homeWith(t);
      base[how]('stand.3mf', madeIn(['PLA', 'PLA', 'TPU'], [2]));
      const en = base.print('print stand from misc');
      assert.equal(en.sliced, true, en.reply);
      assert.equal(en.request!.profileName, 'Test PLA');
      assert.match(en.reply, /\(PLA, the file's own, AMS, /);
      assert.match(base.print('stampa stand da misc').reply, /\(PLA, quello del file, AMS, /);
    });

  it('"print this" too', (t) => {
    const { drop, print } = homeWith(t);
    drop('stand.3mf', madeIn(['TPU']));
    assert.equal(print('print this').request!.profileName, 'Test TPU');
  });

  it('the material the owner names always wins, also as an answer', (t) => {
    const { put, print } = homeWith(t);
    put('stand.3mf', madeIn(['PLA']));
    for (const said of [print('print stand from misc in TPU'), print('print stand from misc', 'in TPU')]) {
      assert.equal(said.request!.profileName, 'Test TPU', said.reply);
      assert.doesNotMatch(said.reply, /the file's own/);
    }
  });

  it('no profile for it: says which one the file asks for and asks, never another in its place', (t) => {
    // One profile alone would be taken for a file that says nothing.
    const { put, print } = homeWith(t, ['Test PLA']);
    put('stand.3mf', madeIn(['PETG']));
    const en = print('print stand from misc');
    assert.equal(en.needsAnswer, true, en.reply);
    assert.equal(en.sliced, undefined);
    assert.match(en.reply, /The file's filament is PETG\. No slicer profile for PETG/);
    assert.match(print('stampa stand da misc').reply, /Il filamento del file è PETG\. Nessun profilo per PETG/);
    assert.equal(print('print stand from misc', 'PLA').request!.profileName, 'Test PLA');
  });

  it('a word that is no filament NERV knows never chooses a profile by a word of its name', (t) => {
    for (const profiles of [['Test PLA'], ['Test PLA', 'Fast TPU']]) {
      const { put, print } = homeWith(t, profiles);
      put('stand.3mf', madeIn(['TEST']));
      const said = print('print stand from misc');
      assert.equal(said.needsAnswer, true, said.reply);
      assert.match(said.reply, /The file's filament is TEST\. No slicer profile for TEST/);
      assert.equal(print('print stand from misc', 'PLA').request!.profileName, 'Test PLA');
    }
  });

  it('several filaments, an STL, or a file that is no archive: as before', (t) => {
    const { put, print } = homeWith(t);
    put('two.3mf', madeIn(['PLA', 'TPU'], [1, 2]));
    put('cube.stl', Buffer.from(cubeStl()));
    put('broken.3mf', Buffer.from('PK not an archive'));
    for (const name of ['two', 'cube', 'broken'])
      assert.match(print(`print ${name} from misc`).reply, /Which material\?/, name);
  });

  it("an answer about the spool is no profile's name once the file says its material", (t) => {
    const { put, print } = homeWith(t, ['Test PLA', 'Test TPU 2']);
    put('stand.3mf', madeIn(['PLA']));
    assert.equal(print('print stand from misc', '2').request!.profileName, 'Test PLA');
  });
});
