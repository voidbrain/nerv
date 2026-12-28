import { readFileSync, rmSync } from 'node:fs';
import { extname } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * F-087-T05: before slicing, a part is measured against FDM rules for the Bambu Lab A1 (0.4 mm nozzle): overhangs
 * past 45°, walls under two nozzle widths, flat bridges, and the first layer's contact with the plate. Six
 * orientations (each face of the bounding box down) are compared and the best is chosen. A part that will fail
 * (walls thinner than the nozzle, or almost no contact with the plate in every orientation) stops before the slicer.
 */

type Vec = readonly [number, number, number];
export type Triangle = readonly [Vec, Vec, Vec];

export const NOZZLE_MM = 0.4;
const MIN_WALL_MM = 2 * NOZZLE_MM;
const OVERHANG_NZ = -Math.cos(Math.PI / 4);
const FLAT_NZ = -0.996;
const MAX_BRIDGE_MM = 10;
const MIN_CONTACT_MM2 = 10;
/** Facets cast for the wall check; a larger mesh is sampled evenly so the check stays bounded. */
const WALL_SAMPLES = 2000;
const MAX_TRIANGLES = 400_000;

/** The rotation that puts one face down, as the slicer applies it (degrees about X or Y). */
export interface Orientation {
  readonly id: 'as-modelled' | 'top-down' | 'front-down' | 'back-down' | 'left-down' | 'right-down';
  readonly rotateX?: 90 | -90 | 180;
  readonly rotateY?: 90 | -90;
}

const ORIENTATIONS: readonly (Orientation & { map: (v: Vec) => Vec })[] = [
  { id: 'as-modelled', map: (v) => v },
  { id: 'top-down', rotateX: 180, map: ([x, y, z]) => [x, -y, -z] },
  { id: 'front-down', rotateX: 90, map: ([x, y, z]) => [x, -z, y] },
  { id: 'back-down', rotateX: -90, map: ([x, y, z]) => [x, z, -y] },
  { id: 'left-down', rotateY: -90, map: ([x, y, z]) => [-z, y, x] },
  { id: 'right-down', rotateY: 90, map: ([x, y, z]) => [z, y, -x] },
];

export interface OrientationMeasure {
  readonly orientation: Orientation;
  /** mm² of downward facets steeper than 45° that are not on the plate. */
  readonly overhangMm2: number;
  /** mm² of the first layer on the plate. */
  readonly contactMm2: number;
  /** The longest flat bridge span, mm (the shorter side of a flat downward area above the plate). */
  readonly longestBridgeMm: number;
}

export interface PrintabilityReport {
  readonly ok: boolean;
  readonly best?: OrientationMeasure;
  /** The thinnest wall found, mm; undefined when none under two nozzle widths. */
  readonly thinnestWallMm?: number;
  /** Plain-words findings and, when not ok, the reason it stops. */
  readonly text: string;
  /** Set when the format cannot be measured (STEP): the part is sliced as before, unchecked. */
  readonly unchecked?: true;
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec) => Math.sqrt(dot(a, a));

function finite(values: number[]): Vec {
  if (values.length !== 3 || values.some((n) => !Number.isFinite(n))) throw new Error('A vertex is not three numbers.');
  return values as unknown as Vec;
}

/** Binary or ASCII STL. */
function parseStl(content: Buffer): Triangle[] {
  if (content.length >= 84) {
    const count = content.readUInt32LE(80);
    if (84 + count * 50 === content.length) {
      if (count > MAX_TRIANGLES) throw new Error(`More than ${MAX_TRIANGLES} triangles.`);
      const out: Triangle[] = [];
      for (let i = 0; i < count; i += 1) {
        const at = 84 + i * 50 + 12;
        const v = (k: number) => finite([0, 1, 2].map((j) => content.readFloatLE(at + k * 12 + j * 4)));
        out.push([v(0), v(1), v(2)]);
      }
      return out;
    }
  }
  const vertices = [...content.toString('latin1').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) =>
    finite([Number(m[1]), Number(m[2]), Number(m[3])]),
  );
  if (vertices.length % 3 !== 0) throw new Error('An STL facet does not have three vertices.');
  const out: Triangle[] = [];
  for (let i = 0; i < vertices.length; i += 3) out.push([vertices[i]!, vertices[i + 1]!, vertices[i + 2]!]);
  return out;
}

function parseObj(content: Buffer): Triangle[] {
  const vertices: Vec[] = [];
  const out: Triangle[] = [];
  for (const line of content.toString('utf8').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'v') vertices.push(finite(parts.slice(1, 4).map(Number)));
    else if (parts[0] === 'f') {
      const idx = parts.slice(1).map((p) => {
        const n = Number(p.split('/')[0]);
        return n < 0 ? vertices.length + n : n - 1;
      });
      for (let i = 1; i + 1 < idx.length; i += 1) {
        const a = vertices[idx[0]!],
          b = vertices[idx[i]!],
          c = vertices[idx[i + 1]!];
        if (!a || !b || !c) throw new Error('An OBJ face names a missing vertex.');
        out.push([a, b, c]);
      }
    }
  }
  return out;
}

/** The first entry of a zip (a 3MF) whose name matches, as text, stored or deflated; undefined when none does. */
export function readZipText(content: Buffer, name: RegExp): string | undefined {
  const eocd = content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('The 3MF is not a zip file.');
  let at = content.readUInt32LE(eocd + 16);
  const entries = content.readUInt16LE(eocd + 10);
  for (let i = 0; i < entries; i += 1) {
    if (content.readUInt32LE(at) !== 0x02014b50) throw new Error('The 3MF zip directory is damaged.');
    const method = content.readUInt16LE(at + 10);
    const size = content.readUInt32LE(at + 20);
    const nameLength = content.readUInt16LE(at + 28);
    const extra = content.readUInt16LE(at + 30);
    const comment = content.readUInt16LE(at + 32);
    const local = content.readUInt32LE(at + 42);
    const entry = content.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extra + comment;
    if (!name.test(entry)) continue;
    const start = local + 30 + content.readUInt16LE(local + 26) + content.readUInt16LE(local + 28);
    const data = content.subarray(start, start + size);
    if (method === 0) return data.toString('utf8');
    if (method === 8) return inflateRawSync(data, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8');
    throw new Error('The 3MF model is compressed in a way NERV does not read.');
  }
  return undefined;
}

/** The `3D/*.model` part of a 3MF (a zip), stored or deflated. */
function threeMfModel(content: Buffer): string {
  const model = readZipText(content, /^3D\/[^/]+\.model$/i);
  if (model === undefined) throw new Error('The 3MF has no 3D model.');
  return model;
}

function parse3mf(content: Buffer): Triangle[] {
  const out: Triangle[] = [];
  for (const mesh of threeMfModel(content)
    .split(/<mesh[\s>]/)
    .slice(1)) {
    const vertices = [...mesh.matchAll(/<vertex\b([^>]*)>/g)].map((m) =>
      finite(['x', 'y', 'z'].map((k) => Number(new RegExp(`\\b${k}="([^"]*)"`).exec(m[1]!)?.[1]))),
    );
    for (const m of mesh.matchAll(/<triangle\b([^>]*)>/g)) {
      const idx = ['v1', 'v2', 'v3'].map((k) => Number(new RegExp(`\\b${k}="(\\d+)"`).exec(m[1]!)?.[1]));
      const [a, b, c] = idx.map((i) => vertices[i!]);
      if (!a || !b || !c) throw new Error('A 3MF triangle names a missing vertex.');
      out.push([a, b, c]);
    }
  }
  return out;
}

/** The triangles of an STL, OBJ or 3MF part; undefined for a format NERV cannot measure (STEP). */
export function parseMesh(content: Buffer, extension: string): Triangle[] | undefined {
  const ext = extension.toLowerCase();
  const triangles =
    ext === '.stl'
      ? parseStl(content)
      : ext === '.obj'
        ? parseObj(content)
        : ext === '.3mf'
          ? parse3mf(content)
          : undefined;
  if (triangles && triangles.length > MAX_TRIANGLES) throw new Error(`More than ${MAX_TRIANGLES} triangles.`);
  return triangles;
}

function measure(triangles: readonly Triangle[], o: (typeof ORIENTATIONS)[number]): OrientationMeasure {
  const placed = triangles.map((t) => t.map(o.map) as unknown as Triangle);
  const minZ = placed.reduce((low, t) => Math.min(low, t[0][2], t[1][2], t[2][2]), Infinity);
  let overhang = 0,
    contact = 0;
  const flats = new Map<number, [number, number, number, number]>();
  for (const t of placed) {
    const n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
    const area = len(n) / 2;
    if (area === 0) continue;
    const nz = n[2] / (2 * area);
    if (nz > OVERHANG_NZ) continue;
    const onPlate = t.every((v) => v[2] - minZ < 0.05);
    if (onPlate && nz <= FLAT_NZ) {
      contact += area;
      continue;
    }
    overhang += area;
    if (nz <= FLAT_NZ) {
      // Flat ceilings at one height make one bridge; its span is the shorter side of their footprint.
      const level = Math.round(t[0][2] * 10);
      const box = flats.get(level) ?? [Infinity, Infinity, -Infinity, -Infinity];
      for (const v of t) {
        box[0] = Math.min(box[0], v[0]);
        box[1] = Math.min(box[1], v[1]);
        box[2] = Math.max(box[2], v[0]);
        box[3] = Math.max(box[3], v[1]);
      }
      flats.set(level, box);
    }
  }
  const spans = [...flats.values()].map((b) => Math.min(b[2] - b[0], b[3] - b[1]));
  return {
    orientation: {
      id: o.id,
      ...(o.rotateX !== undefined ? { rotateX: o.rotateX } : {}),
      ...(o.rotateY !== undefined ? { rotateY: o.rotateY } : {}),
    },
    overhangMm2: Math.round(overhang * 10) / 10,
    contactMm2: Math.round(contact * 10) / 10,
    longestBridgeMm: Math.round(Math.max(0, ...spans) * 10) / 10,
  };
}

/** Möller–Trumbore: the distance along `dir` from `from` to the triangle, or undefined. */
function hit(from: Vec, dir: Vec, t: Triangle): number | undefined {
  const e1 = sub(t[1], t[0]),
    e2 = sub(t[2], t[0]);
  const p = cross(dir, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return undefined;
  const s = sub(from, t[0]);
  const u = dot(s, p) / det;
  if (u < 0 || u > 1) return undefined;
  const q = cross(s, e1);
  const v = dot(dir, q) / det;
  if (v < 0 || u + v > 1) return undefined;
  const d = dot(e2, q) / det;
  return d > 1e-6 ? d : undefined;
}

/** The thinnest wall under two nozzle widths: from facet centres, inward to the opposite surface. */
function thinnestWall(triangles: readonly Triangle[]): number | undefined {
  // About 20 million ray tests at most: fewer samples on a large mesh.
  const samples = Math.max(50, Math.min(WALL_SAMPLES, Math.floor(20_000_000 / triangles.length)));
  const step = Math.max(1, Math.ceil(triangles.length / samples));
  let thinnest: number | undefined;
  for (let i = 0; i < triangles.length; i += step) {
    const t = triangles[i]!;
    const n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
    const l = len(n);
    if (l === 0) continue;
    const inward: Vec = [-n[0] / l, -n[1] / l, -n[2] / l];
    const centre: Vec = [0, 1, 2].map((k) => (t[0][k]! + t[1][k]! + t[2][k]!) / 3) as unknown as Vec;
    for (let j = 0; j < triangles.length; j += 1) {
      if (j === i) continue;
      const d = hit(centre, inward, triangles[j]!);
      if (d !== undefined && d < MIN_WALL_MM && (thinnest === undefined || d < thinnest)) thinnest = d;
    }
  }
  return thinnest === undefined ? undefined : Math.round(thinnest * 100) / 100;
}

const FACE: Record<Orientation['id'], { it: string; en: string }> = {
  'as-modelled': { it: 'com’è modellato', en: 'as modelled' },
  'top-down': { it: 'capovolto (la faccia di sopra sul piatto)', en: 'upside down (its top on the plate)' },
  'front-down': { it: 'con la faccia davanti sul piatto', en: 'with its front face on the plate' },
  'back-down': { it: 'con la faccia dietro sul piatto', en: 'with its back face on the plate' },
  'left-down': { it: 'con il fianco sinistro sul piatto', en: 'with its left side on the plate' },
  'right-down': { it: 'con il fianco destro sul piatto', en: 'with its right side on the plate' },
};

const cm2 = (mm2: number) => Math.round(mm2 / 10) / 10;

/** Measure a part file for the A1 and choose its orientation, unless the owner chose it (`face`); `language` is the owner's. */
export function checkPrintability(
  content: Buffer,
  extension: string,
  language: 'it' | 'en',
  face?: Orientation['id'],
  /** False when it is sliced without supports. */
  supports = true,
): PrintabilityReport {
  const it = language === 'it';
  let triangles: Triangle[] | undefined;
  try {
    triangles = parseMesh(content, extension);
  } catch (error) {
    const why = error instanceof Error ? error.message : 'unreadable';
    return {
      ok: false,
      text: it
        ? `Il file non si legge come mesh (${why}): non lo affetto.`
        : `The file does not read as a mesh (${why}): not sliced.`,
    };
  }
  if (!triangles) {
    return {
      ok: true,
      unchecked: true,
      text: it ? 'Un file STEP non è controllato prima di affettarlo.' : 'A STEP file is not checked before slicing.',
    };
  }
  if (!triangles.length) {
    return {
      ok: false,
      text: it ? 'Il file non ha triangoli: non lo affetto.' : 'The file has no triangles: not sliced.',
    };
  }
  const measures = ORIENTATIONS.map((o) => measure(triangles, o));
  const standing = measures.filter((m) => m.contactMm2 >= MIN_CONTACT_MM2);
  const best =
    measures.find((m) => m.orientation.id === face) ??
    [...(standing.length ? standing : measures)].sort(
      (a, b) => a.overhangMm2 - b.overhangMm2 || b.contactMm2 - a.contactMm2,
    )[0]!;
  const wall = thinnestWall(triangles);
  const way = FACE[best.orientation.id][language];
  if (wall !== undefined && wall < NOZZLE_MM) {
    return {
      ok: false,
      best,
      thinnestWallMm: wall,
      text: it
        ? `Non lo affetto: una parete è spessa ${wall} mm, meno dell’ugello da ${NOZZLE_MM} mm, quindi non si stampa. Ingrossala ad almeno ${MIN_WALL_MM} mm.`
        : `Not sliced: one wall is ${wall} mm thick, thinner than the ${NOZZLE_MM} mm nozzle, so it will not print. Make it at least ${MIN_WALL_MM} mm.`,
    };
  }
  if (!standing.length) {
    return {
      ok: false,
      best,
      ...(wall !== undefined ? { thinnestWallMm: wall } : {}),
      text: it
        ? `Non lo affetto: in nessun verso tocca il piatto per almeno ${MIN_CONTACT_MM2} mm² (al massimo ${Math.max(...measures.map((m) => m.contactMm2))} mm²), quindi il primo strato si stacca. Aggiungi una base piatta.`
        : `Not sliced: in no orientation does it touch the plate over ${MIN_CONTACT_MM2} mm² (at most ${Math.max(...measures.map((m) => m.contactMm2))} mm²), so the first layer comes loose. Add a flat base.`,
    };
  }
  if (best.contactMm2 < MIN_CONTACT_MM2) {
    return {
      ok: false,
      best,
      ...(wall !== undefined ? { thinnestWallMm: wall } : {}),
      text: it
        ? `Non lo affetto: ${way} tocca il piatto per soli ${best.contactMm2} mm² (ne servono ${MIN_CONTACT_MM2}), quindi il primo strato si stacca. Scegli un altro verso.`
        : `Not sliced: ${way} it touches the plate over only ${best.contactMm2} mm² (it needs ${MIN_CONTACT_MM2}), so the first layer comes loose. Choose another way up.`,
    };
  }
  const found: string[] = [];
  found.push(it ? `Lo stampo ${way}` : `Printing it ${way}`);
  found.push(
    best.overhangMm2 > 0
      ? it
        ? `${cm2(best.overhangMm2)} cm² sporgono oltre 45°${supports ? ' e vogliono i supporti del profilo' : ', stampati senza supporti'}`
        : `${cm2(best.overhangMm2)} cm² overhang past 45°${supports ? " and need the profile's supports" : ', printed without supports'}`
      : it
        ? 'nessuna sporgenza oltre 45°'
        : 'no overhang past 45°',
  );
  if (best.longestBridgeMm > MAX_BRIDGE_MM)
    found.push(
      it
        ? `un ponte di ${best.longestBridgeMm} mm, oltre i ${MAX_BRIDGE_MM} mm che l’A1 fa senza supporto`
        : `a ${best.longestBridgeMm} mm bridge, past the ${MAX_BRIDGE_MM} mm the A1 spans unsupported`,
    );
  if (wall !== undefined)
    found.push(
      it
        ? `una parete di ${wall} mm, sotto due larghezze d’ugello (${MIN_WALL_MM} mm): esce fragile`
        : `a ${wall} mm wall, under two nozzle widths (${MIN_WALL_MM} mm): it will be fragile`,
    );
  found.push(it ? `primo strato su ${cm2(best.contactMm2)} cm²` : `first layer on ${cm2(best.contactMm2)} cm²`);
  return { ok: true, best, ...(wall !== undefined ? { thinnestWallMm: wall } : {}), text: found.join('; ') + '.' };
}

/** A slice may end this much under the part's top: its last layer is a whole layer or none. */
const SHORT_MM = 0.5;

/**
 * Refuses a slice lower than the part as it lies: some of the part is under the bed and would not be printed. Only a
 * lone STL or OBJ is measured (a 3MF can place its parts itself), and a slice that states no height is not judged.
 */
export function refuseCutPart(request: {
  inputPath: string;
  outputPath: string;
  plate?: string[];
  rotation?: { rotateX: number } | { rotateY: number };
}): void {
  const extension = extname(request.inputPath).toLowerCase();
  if ((request.plate?.length ?? 0) > 1 || !['.stl', '.obj'].includes(extension)) return;
  let printed: number;
  let min = Infinity,
    max = -Infinity;
  try {
    const gcode = readZipText(readFileSync(request.outputPath), /^Metadata\/plate_1\.gcode$/) ?? '';
    printed = Number(/^; max_z_height: ([\d.]+)/m.exec(gcode.slice(0, 20_000))?.[1]);
    const turn = request.rotation;
    const axis = !turn || ('rotateX' in turn && turn.rotateX === 180) ? 2 : 'rotateX' in turn ? 1 : 0;
    for (const triangle of parseMesh(readFileSync(request.inputPath), extension) ?? [])
      for (const vertex of triangle) {
        min = Math.min(min, vertex[axis]);
        max = Math.max(max, vertex[axis]);
      }
  } catch {
    return; // Not a readable plate or mesh: other checks say so.
  }
  const height = max - min;
  if (!Number.isFinite(printed) || !Number.isFinite(height) || printed >= height - SHORT_MM) return;
  rmSync(request.outputPath, { force: true });
  const mm = (n: number) => String(Math.round(n * 10) / 10);
  throw new Error(
    `The slicer would print only ${mm(printed)} mm of the part's ${mm(height)} mm: the rest is under the bed. Its file is removed; nothing is printed.`,
  );
}
