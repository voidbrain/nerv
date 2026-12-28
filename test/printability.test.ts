// F-087-T05: FDM rules for the Bambu Lab A1 on invented meshes: overhangs, walls, bridges, first layer, orientation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPrintability, parseMesh } from '../src/printability.ts';
import { asciiStl, boxTriangles, cubeStl, threeMf } from './fixtures/print-meshes.ts';

type V = [number, number, number];
const stl = (triangles: [V, V, V][]) => Buffer.from(asciiStl('part', triangles));

test('a cube prints as modelled with no findings beyond its first layer', () => {
  const report = checkPrintability(Buffer.from(cubeStl()), '.stl', 'en');
  assert.equal(report.ok, true);
  assert.deepEqual(report.best, {
    orientation: { id: 'as-modelled' },
    overhangMm2: 0,
    contactMm2: 400,
    longestBridgeMm: 0,
  });
  assert.equal(report.text, 'Printing it as modelled; no overhang past 45°; first layer on 4 cm².');
});

test('overhangs past 45° choose another orientation; with no way out they ask for supports', () => {
  const tee = stl([...boxTriangles([15, 0, 0], [25, 10, 20]), ...boxTriangles([0, 0, 20], [40, 10, 24])]);
  const turned = checkPrintability(tee, '.stl', 'en');
  assert.equal(turned.best!.orientation.id, 'front-down');
  assert.equal(turned.best!.overhangMm2, 0);
  // A 3D cross: wings overhang whichever face is down.
  const cross = stl([
    ...boxTriangles([10, 10, 0], [20, 20, 30]),
    ...boxTriangles([0, 10, 10], [30, 20, 20]),
    ...boxTriangles([10, 0, 10], [20, 30, 20]),
  ]);
  const report = checkPrintability(cross, '.stl', 'it');
  assert.equal(report.ok, true);
  assert.ok(report.best!.overhangMm2 > 0);
  assert.match(report.text, /cm² sporgono oltre 45° e vogliono i supporti del profilo/);
});

test('F-087: a way the owner chose that barely touches the plate stops', () => {
  const pin = stl([...boxTriangles([0, 0, 0], [20, 20, 5]), ...boxTriangles([9, 9, 5], [11, 11, 15])]);
  assert.equal(checkPrintability(pin, '.stl', 'en').ok, true);
  const report = checkPrintability(pin, '.stl', 'en', 'top-down');
  assert.equal(report.ok, false);
  assert.match(report.text, /^Not sliced: upside down \(its top on the plate\) it touches the plate over only 4 mm²/);
});

test('a flat bridge longer than 10 mm is named in every orientation of a closed hollow box', () => {
  const inner = boxTriangles([2, 2, 2], [28, 28, 28]).map(([a, b, c]) => [a, c, b] as [V, V, V]);
  const report = checkPrintability(stl([...boxTriangles([0, 0, 0], [30, 30, 30]), ...inner]), '.stl', 'en');
  assert.equal(report.ok, true);
  assert.equal(report.best!.longestBridgeMm, 26);
  assert.match(report.text, /a 26 mm bridge, past the 10 mm the A1 spans unsupported/);
});

test('walls: under the nozzle stops, under two nozzle widths warns', () => {
  const fin = checkPrintability(stl(boxTriangles([0, 0, 0], [20, 0.3, 10])), '.stl', 'en');
  assert.equal(fin.ok, false);
  assert.equal(fin.thinnestWallMm, 0.3);
  assert.match(fin.text, /^Not sliced: one wall is 0\.3 mm thick/);
  const thin = checkPrintability(stl(boxTriangles([0, 0, 0], [20, 0.6, 10])), '.stl', 'it');
  assert.equal(thin.ok, true);
  assert.match(thin.text, /una parete di 0\.6 mm, sotto due larghezze d’ugello \(0\.8 mm\): esce fragile/);
});

test('a part that barely touches the plate in every orientation stops', () => {
  // An octahedron: a point or an edge down whichever box face is down.
  const p: V[] = [
    [10, 0, 0],
    [-10, 0, 0],
    [0, 10, 0],
    [0, -10, 0],
    [0, 0, 10],
    [0, 0, -10],
  ];
  const faces: [number, number, number][] = [
    [0, 2, 4],
    [2, 1, 4],
    [1, 3, 4],
    [3, 0, 4],
    [2, 0, 5],
    [1, 2, 5],
    [3, 1, 5],
    [0, 3, 5],
  ];
  const report = checkPrintability(stl(faces.map(([a, b, c]) => [p[a]!, p[b]!, p[c]!])), '.stl', 'en');
  assert.equal(report.ok, false);
  assert.match(report.text, /^Not sliced: in no orientation does it touch the plate over 10 mm²/);
});

test('STL binary and ASCII, OBJ and 3MF read alike; STEP is not checked; a bad file stops', () => {
  const tris = boxTriangles([0, 0, 0], [10, 10, 10]);
  const binary = Buffer.alloc(84 + tris.length * 50);
  binary.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.flat().forEach((n, j) => binary.writeFloatLE(n, 84 + i * 50 + 12 + j * 4)));
  const obj = Buffer.from(
    tris
      .flat()
      .map((v) => `v ${v.join(' ')}`)
      .join('\n') +
      '\n' +
      tris.map((_, i) => `f ${3 * i + 1} ${3 * i + 2} ${3 * i + 3}`).join('\n'),
  );
  for (const [content, ext] of [
    [stl(tris), '.stl'],
    [binary, '.stl'],
    [obj, '.obj'],
    [threeMf(tris), '.3mf'],
  ] as const) {
    assert.equal(parseMesh(content, ext)!.length, 12, ext);
    assert.equal(checkPrintability(content, ext, 'en').best!.contactMm2, 100, ext);
  }
  const step = checkPrintability(Buffer.from('ISO-10303-21;'), '.step', 'en');
  assert.equal(step.ok, true);
  assert.equal(step.unchecked, true);
  assert.equal(checkPrintability(Buffer.from('solid x\nendsolid x\n'), '.stl', 'en').ok, false);
  assert.match(checkPrintability(Buffer.from('junk'), '.3mf', 'en').text, /does not read as a mesh/);
});

test('a detailed model (over 125,000 triangles) is measured, not refused by the size of a call', () => {
  // One box of a MakerWorld model had 130,000 (2026-12-28): the lowest point was looked for in one call's arguments.
  const n = 12_000;
  const content = Buffer.alloc(84 + n * 12 * 50);
  content.writeUInt32LE(n * 12, 80);
  const box = boxTriangles([0, 0, 0], [20, 20, 20]);
  for (let i = 0; i < n * 12; i += 1)
    box[i % 12]!.flat().forEach((v, k) => content.writeFloatLE(v, 84 + i * 50 + 12 + k * 4));
  assert.equal(checkPrintability(content, '.stl', 'en', 'as-modelled').ok, true);
});

test('F-121-T12: an overhang of a model that prints without supports does not speak of supports to come', () => {
  const table = Buffer.from(
    asciiStl('table', [...boxTriangles([0, 0, 0], [20, 20, 10]), ...boxTriangles([0, 0, 10], [60, 20, 14])]),
  );
  assert.match(checkPrintability(table, '.stl', 'en', 'as-modelled').text, /need the profile's supports/);
  const without = checkPrintability(table, '.stl', 'en', 'as-modelled', false).text;
  assert.match(without, /overhang past 45°, printed without supports/);
  assert.match(checkPrintability(table, '.stl', 'it', 'as-modelled', false).text, /oltre 45°, stampati senza supporti/);
});
