// F-121-T12: a dropped STL or 3MF is outside data. NERV writes a file of its own from its geometry and takes only a few
// settings from it. Invented models and archives only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, it } from 'node:test';
import { keepModel, readModel, ModelRefused, droppedFor, lastDropped } from '../src/model-file.ts';
import { aboutModel } from '../src/model-view.ts';
import { parseMesh } from '../src/printability.ts';
import { checkedSettings, processKeys } from '../src/slice-settings.ts';
import { boxTriangles, cubeStl, storedZip, threeMf } from './fixtures/print-meshes.ts';

type V = [number, number, number];
const CORE = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"';
const meshXml = (triangles: [V, V, V][]) =>
  `<mesh><vertices>${triangles
    .flat()
    .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
    .join('')}</vertices><triangles>${triangles
    .map((_, i) => `<triangle v1="${3 * i}" v2="${3 * i + 1}" v3="${3 * i + 2}"/>`)
    .join('')}</triangles></mesh>`;
const box = (x: number, y: number, z: number) => boxTriangles([0, 0, 0], [x, y, z]);
const model = (resources: string, build: string, attrs = 'unit="millimeter"') =>
  `<?xml version="1.0" encoding="UTF-8"?><model ${attrs} ${CORE}><resources>${resources}</resources><build>${build}</build></model>`;
const SETTINGS = {
  printer_model: 'Bambu Lab A1 mini',
  wall_loops: '3',
  sparse_infill_density: '25%',
  enable_support: '1',
  layer_height: '0.12',
  machine_start_gcode: 'M999 ; from the archive',
  post_process: ['/bin/invented'],
};
const project = (settings: unknown = SETTINGS) => ({ 'Metadata/project_settings.config': JSON.stringify(settings) });
const one = (extra: Record<string, string> = {}) =>
  storedZip({
    '3D/3dmodel.model': model(
      `<object id="1" type="model">${meshXml(box(20, 30, 10))}</object>`,
      '<item objectid="1"/>',
    ),
    ...extra,
  });
const refused = (code: string) => (e: unknown) => e instanceof ModelRefused && e.code === code;

describe('F-121-T12: what is read from a dropped file', () => {
  it('an STL gives its size and one part', () => {
    const read = readModel('My clip.STL', Buffer.from(cubeStl('clip')));
    assert.deepEqual(read.about.size, [20, 20, 20]);
    assert.equal(read.about.parts, 1);
    assert.equal(read.about.triangles, 12);
    assert.equal(read.about.madeFor, undefined);
    assert.deepEqual(read.about.settings, {});
    assert.equal(parseMesh(read.stl, '.stl')!.length, 12);
  });

  it('a 3MF gives the geometry, its printer and four settings; nothing else of it goes on', () => {
    const { about, stl } = readModel('stand.3mf', one(project()));
    assert.deepEqual(about.size, [20, 30, 10]);
    assert.equal(about.madeFor, 'Bambu Lab A1 mini');
    assert.deepEqual(about.settings, { asLaid: true, walls: 3, infill: 25, supports: true });
    assert.doesNotMatch(stl.toString('latin1'), /M999|invented|mini/);
    assert.doesNotMatch(JSON.stringify(about), /M999|invented|0\.12/);
  });

  it('more of its designer: only from a fixed list, each value a known word or in range', () => {
    const read = (settings: unknown) => readModel('x.3mf', one(project(settings))).about.settings;
    const all = {
      sparse_infill_pattern: 'gyroid',
      brim_type: 'outer_only',
      brim_width: '7.5',
      wall_generator: 'arachne',
      initial_layer_print_height: '0.25',
      outer_wall_speed: ['60', '60'],
      initial_layer_speed: ['30'],
      initial_layer_infill_speed: ['40'],
      elefant_foot_compensation: '0',
    };
    const kept = {
      asLaid: true,
      pattern: 'gyroid',
      brim: 'outer_only',
      brimWidth: 7.5,
      wallGenerator: 'arachne',
      firstLayer: 0.25,
      outerWallSpeed: 60,
      firstLayerSpeed: 30,
      firstLayerInfillSpeed: 40,
      elephantFoot: 0,
    };
    assert.deepEqual(read(all), kept);
    assert.deepEqual(checkedSettings({ ...kept, post_process: 'x', nozzle_temperature: 300 }), kept);
    for (const hostile of [
      'gyroid\nM999',
      '../../x',
      '',
      '999',
      '-1',
      '1e9',
      'NaN',
      '0x10',
      '60;M104 S300',
      {},
      null,
      true,
    ])
      assert.deepEqual(
        read(Object.fromEntries(Object.keys(all).map((key) => [key, hostile]))),
        { asLaid: true },
        String(hostile),
      );
    // Never from the file, whatever its value.
    assert.deepEqual(
      read({
        nozzle_temperature: ['300'],
        curr_bed_type: 'Cool Plate',
        fan_max_speed: ['0'],
        default_acceleration: ['20000'],
        filament_type: ['ABS'],
        machine_start_gcode: 'M999',
        layer_change_gcode: 'M999',
        post_process: ['/bin/invented'],
        sparse_infill_speed: ['900'],
      }),
      { asLaid: true },
    );
  });

  it("names what is kept in a few words, and says that the rest is the profile's", () => {
    const { about } = readModel(
      'x.3mf',
      one(
        project({
          wall_loops: '4',
          sparse_infill_density: '10%',
          sparse_infill_pattern: 'gyroid',
          wall_generator: 'arachne',
          brim_type: 'no_brim',
          initial_layer_print_height: '0.2',
          elefant_foot_compensation: '0',
          outer_wall_speed: ['60'],
        }),
      ),
    );
    assert.match(
      aboutModel(about, 'en'),
      /Kept from its designer: 4 walls, 10% gyroid infill, the way it lies, arachne walls, no brim, first layer 0\.2 mm, elephant foot 0 mm, slower speeds where the profile is faster\. The rest comes from the profile/,
    );
    assert.match(aboutModel(about, 'it'), /riempimento 10% gyroid.*senza brim.*Il resto viene dal profilo/);
    // After the slice: only what was really slower.
    assert.match(aboutModel(about, 'en', { outerWallSpeed: 60 }), /Kept from its designer: outer wall 60 mm\/s\./);
    assert.doesNotMatch(aboutModel(about, 'en', { walls: 4 }), /mm\/s|slower/);
  });

  // Seen on a real MakerWorld file, 2026-12-28: supports on, but "normal(manual)" with nothing painted: none are made.
  describe('supports keep the way they were set', () => {
    const set = (settings: Record<string, string>, extra: Record<string, string> = {}) =>
      readModel('x.3mf', one({ ...project(settings), ...extra })).about;
    const painted = (attribute: string) => ({
      '3D/3dmodel.model': model(
        `<object id="1" type="model">${meshXml(box(20, 30, 10)).replace('<triangle ', `<triangle ${attribute} `)}</object>`,
        '<item objectid="1"/>',
      ),
    });
    const manual = { enable_support: '1', support_type: 'normal(manual)' };

    it('manual with nothing painted is no supports, never automatic ones', () => {
      for (const support_type of ['normal(manual)', 'tree(manual)']) {
        const about = set({ enable_support: '1', support_type });
        assert.deepEqual(about.settings, { asLaid: true, supports: false });
        assert.equal(about.handSupports, undefined);
        assert.deepEqual(processKeys(about.settings), { enable_support: '0' });
        assert.match(aboutModel(about, 'en'), /no supports/);
      }
    });

    it("automatic ones keep their kind; an unknown kind is the profile's", () => {
      for (const support_type of ['normal(auto)', 'tree(auto)']) {
        const { settings } = set({ enable_support: '1', support_type });
        assert.deepEqual(processKeys(settings), { enable_support: '1', support_type });
      }
      assert.deepEqual(processKeys(set({ enable_support: '1', support_type: 'M999' }).settings), {
        enable_support: '1',
      });
      assert.match(
        aboutModel(set({ enable_support: '1', support_type: 'tree(auto)' }), 'it'),
        /supporti ad albero automatici/,
      );
    });

    it('painted ones are lost in one STL: none are made, and it is said', () => {
      for (const attribute of ['paint_supports="4"', 'slic3rpe:custom_supports="4"']) {
        const about = set(manual, painted(attribute));
        assert.equal(about.handSupports, true);
        assert.equal(about.settings.supports, false);
        assert.match(aboutModel(about, 'en'), /supports set by hand.*are lost.*prints without them/i);
        assert.match(aboutModel(about, 'it'), /supporti messi a mano.*si perdono.*senza/i);
      }
      const both = set({ enable_support: '1', support_type: 'tree(auto)' }, painted('paint_supports="8"'));
      assert.deepEqual([both.handSupports, both.settings.supports], [true, true]);
      assert.match(aboutModel(both, 'en'), /are lost.*only the automatic ones/i);
      // With supports off the paint does nothing in Bambu Studio either.
      assert.equal(set({ enable_support: '0' }, painted('paint_supports="4"')).handSupports, undefined);
    });

    it('a support volume, and supports switched for one object alone, are said too', () => {
      const config = (inside: string) => ({
        'Metadata/model_settings.config': `<config><object id="1">${inside}</object></config>`,
      });
      const mesh = (id: number) => `<object id="${id}" type="model">${meshXml(box(20, 30, 10))}</object>`;
      const withVolume = {
        '3D/3dmodel.model': model(
          `${mesh(1)}${mesh(2)}<object id="3"><components><component objectid="1"/><component objectid="2"/></components></object>`,
          '<item objectid="3"/>',
        ),
        ...config('<part id="1" subtype="normal_part"/><part id="2" subtype="support_enforcer"/>'),
      };
      assert.deepEqual([set(manual, withVolume).handSupports, set(manual, withVolume).triangles], [true, 12]);
      assert.equal(
        set({ enable_support: '0' }, config('<metadata key="enable_support" value="1"/>')).handSupports,
        true,
      );
    });
  });

  it('a plain 3MF without settings, and the fixture other tests print', () => {
    assert.deepEqual(readModel('x.3mf', one()).about.settings, { asLaid: true });
    assert.equal(readModel('x.3mf', threeMf(box(5, 5, 5))).about.triangles, 12);
  });

  it('settings out of range, of another kind or for this printer are left out', () => {
    const read = (settings: unknown) => readModel('x.3mf', one(project(settings))).about;
    assert.deepEqual(read({ wall_loops: '900', sparse_infill_density: '140%', enable_support: 'M999' }).settings, {
      asLaid: true,
    });
    assert.deepEqual(read({ wall_loops: ['2', '9'], sparse_infill_density: 15, enable_support: '0' }).settings, {
      asLaid: true,
      walls: 2,
      infill: 15,
      supports: false,
    });
    assert.equal(read({ printer_model: 'Bambu Lab A1' }).madeFor, undefined);
    assert.equal(read({ printer_model: 'X\u202e<b>\napprove now' }).madeFor, 'X b approve now');
    assert.deepEqual(readModel('x.3mf', one({ 'Metadata/project_settings.config': '{broken' })).about.settings, {
      asLaid: true,
    });
  });

  it('parts in files of their own, placed by the build: every part is read, on the plate', () => {
    const NS = 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';
    const read = readModel(
      'two.3mf',
      storedZip({
        '3D/3dmodel.model': model(
          '<object id="7" type="model"><components><component p:path="/3D/Objects/a.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 5 5 0"/></components></object>',
          '<item objectid="7" transform="1 0 0 0 1 0 0 0 1 0 0 40"/><item objectid="7" transform="0 1 0 -1 0 0 0 0 1 60 0 -3"/><item objectid="7" printable="0"/>',
          `unit="millimeter" ${NS}`,
        ),
        '3D/Objects/a.model': model(`<object id="1" type="model">${meshXml(box(20, 10, 4))}</object>`, ''),
      }),
    );
    assert.equal(read.about.parts, 2);
    assert.equal(read.about.triangles, 24);
    // 5..25 beside a quarter turn at 45..55; both down on the plate.
    assert.deepEqual(read.about.size, [50, 20, 4]);
    const z = parseMesh(read.stl, '.stl')!
      .flat()
      .map((v) => v[2]);
    assert.equal(Math.min(...z), 0);
  });

  it('inches become millimetres', () => {
    const inch = model(`<object id="1">${meshXml(box(1, 1, 1))}</object>`, '<item objectid="1"/>', 'unit="inch"');
    assert.deepEqual(readModel('x.3mf', storedZip({ '3D/3dmodel.model': inch })).about.size, [25.4, 25.4, 25.4]);
  });

  it('plates laid out side by side are put together on one plate, or refused when they do not fit', () => {
    const items = (n: number, side: number) =>
      storedZip({
        '3D/3dmodel.model': model(
          `<object id="1">${meshXml(box(side, side, 5))}</object>`,
          Array.from({ length: n }, (_, i) => `<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${i * 400} 0 0"/>`).join(
            '',
          ),
        ),
      });
    const { about } = readModel('plates.3mf', items(3, 100));
    assert.equal(about.parts, 3);
    assert.ok(about.size[0] <= 250 && about.size[1] <= 250, about.size.join(' x '));
    assert.equal(about.moved, true);
    assert.throws(() => readModel('plates.3mf', items(9, 100)), refused('too-large'));
    assert.throws(() => readModel('big.stl', Buffer.from(cubeStl('x').replaceAll('20', '300'))), refused('too-large'));
  });

  it('modifiers are left out and said; a part that cuts another one is refused', () => {
    const parts = (subtype: string) =>
      storedZip({
        '3D/3dmodel.model': model(
          `<object id="1">${meshXml(box(20, 20, 5))}</object><object id="2">${meshXml(box(5, 5, 50))}</object>` +
            '<object id="3"><components><component objectid="1"/><component objectid="2"/></components></object>',
          '<item objectid="3"/>',
        ),
        'Metadata/model_settings.config': `<config><object id="3"><part id="1" subtype="normal_part"/><part id="2" subtype="${subtype}"/></object></config>`,
      });
    const { about } = readModel('x.3mf', parts('modifier_part'));
    assert.deepEqual([about.triangles, about.size[2], about.modifiers], [12, 5, true]);
    assert.throws(() => readModel('x.3mf', parts('negative_part')), refused('cuts'));
  });
});

describe('F-121-T12: what is refused', () => {
  it('another kind of file, a sliced one, an empty one', () => {
    for (const name of ['x.step', 'x.gcode', 'x', '.stl', 'x.zip'])
      assert.throws(() => readModel(name, Buffer.from(cubeStl())), refused('kind'), name);
    assert.throws(() => readModel('x.gcode.3mf', one()), refused('sliced'));
    assert.throws(() => readModel('x.3mf', one({ 'Metadata/plate_1.gcode': 'G28' })), refused('sliced'));
    assert.throws(() => readModel('x.stl', Buffer.from('solid x\nendsolid x\n')), refused('empty'));
    assert.throws(() => readModel('x.3mf', Buffer.from('not a zip')), refused('damaged'));
    assert.throws(() => readModel('x.stl', Buffer.from('vertex 1 2')), refused('empty'));
  });

  it('an archive with too much in it, before it is unpacked', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 2100; i += 1) many[`Metadata/${i}`] = '';
    assert.throws(() => readModel('x.3mf', one(many)), refused('too-much'));
    const large = deflated('3D/3dmodel.model', Buffer.alloc(200 * 1024 * 1024, 0x20));
    assert.ok(large.length < 1024 * 1024);
    assert.throws(() => readModel('x.3mf', large), refused('too-much'));
    // One that says it is small and is not.
    assert.throws(
      () => readModel('x.3mf', deflated('3D/3dmodel.model', Buffer.alloc(200 * 1024 * 1024, 0x20), 10)),
      (e) => ['too-much', 'damaged'].includes((e as ModelRefused).code),
    );
  });

  it('parts that hold themselves, too many copies, and too many triangles', () => {
    const loop = model(
      '<object id="1"><components><component objectid="1"/></components></object>',
      '<item objectid="1"/>',
    );
    assert.throws(() => readModel('x.3mf', storedZip({ '3D/3dmodel.model': loop })), refused('damaged'));
    const levels = Array.from(
      { length: 7 },
      (_, i) =>
        `<object id="${i + 2}"><components>${`<component objectid="${i + 1}"/>`.repeat(20)}</components></object>`,
    ).join('');
    const bomb = model(`<object id="1">${meshXml(box(1, 1, 1))}</object>${levels}`, '<item objectid="8"/>');
    assert.throws(() => readModel('x.3mf', storedZip({ '3D/3dmodel.model': bomb })), refused('too-much'));
    const head = Buffer.alloc(84);
    head.writeUInt32LE(400_001, 80);
    assert.throws(() => readModel('x.stl', Buffer.concat([head, Buffer.alloc(400_001 * 50)])), refused('too-much'));
  });

  it('a document type or a path out of the 3D folder is not followed', () => {
    const doc = `<!DOCTYPE m [<!ENTITY a "b">]>${model(`<object id="1">${meshXml(box(1, 1, 1))}</object>`, '<item objectid="1"/>')}`;
    assert.throws(() => readModel('x.3mf', storedZip({ '3D/3dmodel.model': doc })), refused('damaged'));
    for (const path of ['/../../etc/hosts', '/etc/hosts', '/Metadata/x.model', 'http://127.0.0.1/x.model'])
      assert.throws(
        () =>
          readModel(
            'x.3mf',
            storedZip({
              '3D/3dmodel.model': model(
                `<object id="7"><components><component p:path="${path}" objectid="1"/></components></object>`,
                '<item objectid="7"/>',
              ),
              'Metadata/x.model': model(`<object id="1">${meshXml(box(1, 1, 1))}</object>`, ''),
            }),
          ),
        refused('damaged'),
        path,
      );
  });

  it('a broken archive is always a refusal, never another error', () => {
    const good = one(project());
    for (let i = 0; i < 300; i += 1) {
      const bad = Buffer.from(good);
      bad[(i * 7919) % bad.length] = (i * 31) & 0xff;
      for (const content of [bad, bad.subarray(0, (i * 104729) % bad.length)])
        try {
          readModel('x.3mf', content);
        } catch (e) {
          assert.ok(e instanceof ModelRefused, String(e));
        }
    }
  });
});

describe('F-121-T12: where it is kept', () => {
  const withHome = (work: (home: string) => void) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-model-'));
    try {
      work(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
  const drop = (home: string, name: string, content = one(project())) =>
    keepModel(home, name, readModel(name, content));

  it('lands in misc under a plain name, never over another file', () =>
    withHome((home) => {
      assert.equal(drop(home, 'Pick + storage (v2).3mf').file, 'pick-storage-v2.stl');
      assert.equal(drop(home, 'pick storage v2.3mf').file, 'pick-storage-v2-2.stl');
      for (const name of ['../../up.stl', '..\\up.stl', '\u202e.stl', '-.stl', `${'x'.repeat(300)}.stl`])
        assert.match(drop(home, name, Buffer.from(cubeStl())).file, /^[a-z0-9][a-z0-9-]{0,63}\.stl$/, name);
      assert.deepEqual(readdirSync(home), ['prints']);
      assert.deepEqual(readdirSync(join(home, 'prints')), ['misc']);
    }));

  it('a misc folder that leads elsewhere takes no file', () =>
    withHome((home) => {
      mkdirSync(join(home, 'prints'));
      mkdirSync(join(home, 'other'));
      symlinkSync(join(home, 'other'), join(home, 'prints', 'misc'));
      assert.throws(() => drop(home, 'x.stl', Buffer.from(cubeStl())), refused('folder'));
      assert.deepEqual(readdirSync(join(home, 'other')), []);
    }));

  it('the last one is remembered, with what was read, only while its file is still the same', () =>
    withHome((home) => {
      assert.equal(lastDropped(home), undefined);
      drop(home, 'first.3mf');
      drop(home, 'second.stl', Buffer.from(cubeStl()));
      assert.equal(lastDropped(home)!.file, 'second.stl');
      const first = join(home, 'prints', 'misc', 'first.stl');
      assert.deepEqual(droppedFor(home, 'first.stl', readFileSync(first))!.settings, {
        asLaid: true,
        walls: 3,
        infill: 25,
        supports: true,
      });
      writeFileSync(first, cubeStl('other'));
      assert.equal(droppedFor(home, 'first.stl', readFileSync(first)), undefined);
      rmSync(join(home, 'prints', 'misc', 'second.stl'));
      assert.equal(lastDropped(home), undefined);
      writeFileSync(join(home, 'prints', 'misc', '.dropped.json'), '{broken');
      assert.equal(lastDropped(home), undefined);
    }));
});

/** A zip of one deflated entry; `says`: the unpacked size it claims. */
function deflated(name: string, data: Buffer, says = data.length): Buffer {
  const packed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(says, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(says, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return Buffer.concat([local, Buffer.from(name), packed, central, Buffer.from(name), end]);
}
