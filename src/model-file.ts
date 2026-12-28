import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  MODEL_REFUSALS,
  type DroppedModel,
  type ModelAbout,
  type ModelRefusal,
  type KeptSettings,
  type ModelCheck,
} from './model-view.ts';
import { answerApart, askApart } from './apart.ts';
import { printLibraryRoot } from './print-library.ts';
import { checkPrintability, parseMesh, type PrintabilityReport } from './printability.ts';
import { word } from './printer-spools.ts';
import { checkedSettings, keptSettings, single } from './slice-settings.ts';

/**
 * F-121-T12: a model the owner drops on the page is outside data. NERV reads its triangles and, from a 3MF, the printer
 * it was made for and three settings, all within limits; then it writes an STL of its own into the print library's misc
 * folder. The dropped file itself is never kept or sliced, so nothing else in it (start code, scripts, profiles) can
 * reach the slicer or the printer, and no path in it is ever used on disk.
 */
export class ModelRefused extends Error {
  readonly code: ModelRefusal;
  constructor(code: ModelRefusal) {
    super(MODEL_REFUSALS[code]);
    this.code = code;
  }
}
const refuse = (code: ModelRefusal): never => {
  throw new ModelRefused(code);
};

const MAX_ENTRIES = 2000;
const MAX_UNPACKED = 128 * 1024 * 1024;
const MAX_CONFIG = 4 * 1024 * 1024;
/** As the printability check (src/printability.ts), which reads the kept file next. */
const MAX_TRIANGLES = 400_000;
const MAX_PLACED = 2000;
const MAX_DEPTH = 8;
/** The A1's bed is 256 x 256 mm; a little is left free at its edge. */
const BED = 256;
const USABLE = 250;
const GAP = 5;

type Vec = [number, number, number];
type Tri = readonly [Vec, Vec, Vec];
/** 3MF's 4 x 3 matrix, row by row; the last row moves. */
type Transform = readonly number[];
const SAME: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

// --- The archive --------------------------------------------------------------------------------------------------------

/** The texts of a zip by entry name, each unpacked only when it is asked for and within `MAX_UNPACKED` for all of them. */
function archive(content: Buffer): { names: string[]; text(name: string, max?: number): string | undefined } {
  const eocd = content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) refuse('damaged');
  const count = content.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) refuse('too-much');
  const entries = new Map<string, { method: number; packed: number; size: number; local: number }>();
  let at = content.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    // Encrypted entries have bit 0 of the flags set.
    if (content.readUInt32LE(at) !== 0x02014b50 || content.readUInt16LE(at + 8) & 1) refuse('damaged');
    const length = content.readUInt16LE(at + 28);
    const name = content.toString('utf8', at + 46, at + 46 + length);
    // Two entries of one name: readers disagree on which one counts.
    if (entries.has(name)) refuse('damaged');
    entries.set(name, {
      method: content.readUInt16LE(at + 10),
      packed: content.readUInt32LE(at + 20),
      size: content.readUInt32LE(at + 24),
      local: content.readUInt32LE(at + 42),
    });
    at += 46 + length + content.readUInt16LE(at + 30) + content.readUInt16LE(at + 32);
  }
  let left = MAX_UNPACKED;
  return {
    names: [...entries.keys()],
    text: (name, max = MAX_UNPACKED) => {
      const entry = entries.get(name);
      if (!entry) return undefined;
      const limit = Math.min(max, left);
      if (entry.size > limit) refuse('too-much');
      const { local } = entry;
      if (content.readUInt32LE(local) !== 0x04034b50) refuse('damaged');
      const start = local + 30 + content.readUInt16LE(local + 26) + content.readUInt16LE(local + 28);
      const data = content.subarray(start, start + entry.packed);
      if (entry.method !== 0 && entry.method !== 8) refuse('damaged');
      // What it says of its size is only a word: the unpacking stops at the limit.
      const out = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, limit) });
      if (out.length > limit) refuse('too-much');
      left -= out.length;
      return out.toString('utf8');
    },
  };
}

// --- 3MF geometry -------------------------------------------------------------------------------------------------------

interface Placed {
  id: string;
  path: string;
  transform: Transform;
}
interface Shape {
  triangles: Tri[];
  components: Placed[];
  /** Some of its triangles carry painted supports. */
  painted?: true;
}
const UNITS: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);
function amount(text: string | undefined): number {
  const n = text === undefined || !text.trim() ? NaN : Number(text);
  // A coordinate past ten metres is no part of anything printed.
  return Number.isFinite(n) && Math.abs(n) < 1e7 ? n : refuse('damaged');
}
function transformOf(tag: string): Transform {
  const text = attribute(tag, 'transform');
  if (text === undefined) return SAME;
  const out = text.trim().split(/\s+/).map(amount);
  return out.length === 12 ? out : refuse('damaged');
}
const apply = ([x, y, z]: Vec, m: Transform): Vec => [
  x * m[0]! + y * m[3]! + z * m[6]! + m[9]!,
  x * m[1]! + y * m[4]! + z * m[7]! + m[10]!,
  x * m[2]! + y * m[5]! + z * m[8]! + m[11]!,
];

/** One `.model` file: its objects, and the items its build places. */
function modelFile(xml: string, path: string): { shapes: Map<string, Shape>; items: Placed[]; scale: number } {
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) refuse('damaged');
  const shapes = new Map<string, Shape>();
  const items: Placed[] = [];
  let scale = 1;
  let shape: Shape | undefined;
  let vertices: Vec[] = [];
  let total = 0;
  const placed = (tag: string): Placed => ({
    id: attribute(tag, 'objectid') ?? refuse('damaged'),
    // The production extension's prefix is the file's own choice.
    path: attribute(tag, '(?:[\\w.-]+:)?path')?.replace(/^\//, '') ?? path,
    transform: transformOf(tag),
  });
  for (const [, name, tag] of xml.matchAll(
    /<(?:[\w.-]+:)?(model|object|vertex|triangle|component|item)(\s[^<>]*)?>/g,
  )) {
    const text = tag ?? '';
    if (name === 'model') scale = UNITS[attribute(text, 'unit') ?? 'millimeter'] ?? refuse('damaged');
    else if (name === 'object') {
      shape = { triangles: [], components: [] };
      vertices = [];
      // Supports and other helper objects are not the part.
      if (['model', 'solidsupport', undefined].includes(attribute(text, 'type')))
        shapes.set(attribute(text, 'id') ?? refuse('damaged'), shape);
    } else if (name === 'item') {
      if (attribute(text, '(?:[\\w.-]+:)?printable') !== '0') items.push(placed(text));
    } else if (!shape) refuse('damaged');
    else if (name === 'component') shape.components.push(placed(text));
    else if (name === 'vertex')
      vertices.push([amount(attribute(text, 'x')), amount(attribute(text, 'y')), amount(attribute(text, 'z'))]);
    else {
      const [a, b, c] = ['v1', 'v2', 'v3'].map((v) => vertices[amount(attribute(text, v))]);
      if (!a || !b || !c) return refuse('damaged');
      if ((total += 1) > MAX_TRIANGLES) refuse('too-much');
      shape.triangles.push([a, b, c]);
      if (/(?:paint|custom)_supports\s*=/.test(text)) shape.painted = true;
    }
    if (vertices.length > 3 * MAX_TRIANGLES) refuse('too-much');
  }
  return { shapes, items, scale };
}

/** What Bambu Studio says of the volumes inside an object: "modifier_part", "negative_part", "support_blocker", … */
function volumeKinds(config: string | undefined): Map<string, string> {
  const kinds = new Map<string, string>();
  for (const [, tag] of (config ?? '').matchAll(/<part(\s[^<>]*)>/g)) {
    const [id, kind] = [attribute(tag!, 'id'), attribute(tag!, 'subtype')];
    if (id !== undefined && kind !== undefined && kind !== 'normal_part') kinds.set(id, kind);
  }
  return kinds;
}

const ROOT = /^3D\/[^/]+\.model$/i;
const MODEL = /^3D\/(?:[^/\\]+\/){0,3}[^/\\]+\.model$/i;

/** Supports switched for one object alone, against the whole plate's setting. */
const ownSupports = (config: string | undefined, plate: string): boolean =>
  [...(config ?? '').matchAll(/<metadata(\s[^<>]*)>/g)].some(
    ([, tag]) => attribute(tag!, 'key') === 'enable_support' && attribute(tag!, 'value') !== plate,
  );

const projectOf = (zip: ReturnType<typeof archive>): Record<string, unknown> => {
  let settings: unknown;
  try {
    settings = JSON.parse(zip.text('Metadata/project_settings.config', MAX_CONFIG) ?? '{}');
  } catch (e) {
    if (e instanceof ModelRefused) throw e;
  }
  return settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {};
};

/** F-121-T14: a filament type as one plain word, or none: it is the file's text. */
const plainMaterial = (value: unknown): string | undefined =>
  typeof value === 'string' && value && word(value) === value.toUpperCase() ? word(value) : undefined;

/** F-121-T14: the one filament type the parts are set to; where one says nothing, the only one of the project. */
function partsMaterial(config: string | undefined, project: Record<string, unknown>): string | undefined {
  const types = [project.filament_type].flat().map(plainMaterial);
  // An object that does not say may be in any of the project's.
  const listed = [...new Set(types)].slice(0, 2);
  const used = new Set<string | undefined>();
  const objects = (config ?? '').split(/<object(?=[\s>])/).slice(1);
  for (const object of objects.length ? objects : ['']) {
    const set = [...object.matchAll(/<metadata(\s[^<>]*)>/g)]
      .filter(([, tag]) => attribute(tag!, 'key') === 'extruder')
      .map(([, tag]) => Number(attribute(tag!, 'value')))
      // 0: as the object it is in.
      .filter((n) => n !== 0);
    for (const type of set.length ? set.map((n) => types[n - 1]) : listed) used.add(type);
    if (used.size > 1) return undefined;
  }
  return [...used][0];
}

function read3mf(content: Buffer): {
  parts: Tri[][];
  material?: string;
  settings: Record<string, unknown>;
  modifiers: boolean;
  handSupports: boolean;
} {
  const zip = archive(content);
  if (zip.names.some((name) => /\.gcode$/i.test(name))) refuse('sliced');
  const root = zip.names.find((name) => ROOT.test(name)) ?? refuse('damaged');
  const config = zip.text('Metadata/model_settings.config', MAX_CONFIG);
  const kinds = volumeKinds(config);
  if ([...kinds.values()].includes('negative_part')) refuse('cuts');
  const files = new Map<string, ReturnType<typeof modelFile>>();
  const file = (path: string) => {
    let known = files.get(path);
    if (!known) {
      // A name in the archive's own list, in its 3D folder: it never leads to the disk.
      const xml = MODEL.test(path) && !path.split('/').includes('..') ? zip.text(path) : undefined;
      files.set(path, (known = modelFile(xml ?? refuse('damaged'), path)));
    }
    return known;
  };
  const { items, scale } = file(root);
  let placed = 0;
  let triangles = 0;
  let modifiers = false;
  let painted = false;
  const collect = (at: Placed, above: Transform[], out: Tri[], depth: number, inside: boolean) => {
    if (depth > MAX_DEPTH) refuse('damaged');
    if ((placed += 1) > MAX_PLACED) refuse('too-much');
    if (inside && kinds.has(at.id)) {
      if (kinds.get(at.id)!.startsWith('support_')) painted = true;
      else modifiers = true;
      return;
    }
    const shape = file(at.path).shapes.get(at.id);
    if (!shape) return;
    if (shape.painted) painted = true;
    const way = [at.transform, ...above];
    if ((triangles += shape.triangles.length) > MAX_TRIANGLES) refuse('too-much');
    const put = (v: Vec): Vec => way.reduce(apply, v);
    for (const [a, b, c] of shape.triangles) out.push([put(a), put(b), put(c)]);
    for (const component of shape.components) collect(component, way, out, depth + 1, true);
  };
  const size: Transform = [scale, 0, 0, 0, scale, 0, 0, 0, scale, 0, 0, 0];
  const parts = items.map((item) => {
    const out: Tri[] = [];
    collect(item, [size], out, 0, false);
    return out;
  });
  const project = projectOf(zip);
  const plate = single(project.enable_support);
  const material = partsMaterial(config, project);
  return {
    ...(material ? { material } : {}),
    parts: parts.filter((part) => part.length),
    settings: project,
    modifiers,
    // With supports off for the plate, paint and support volumes do nothing in Bambu Studio either.
    handSupports: (painted && plate !== '0') || ownSupports(config, plate),
  };
}

/** A printer's name as plain characters: it is the file's text, shown to the owner. */
const printerName = (value: unknown): string =>
  single(value)
    .replace(/[^\p{L}\p{N} ._+-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

// --- One plate ----------------------------------------------------------------------------------------------------------

function bounds(triangles: Iterable<Tri>): { min: Vec; max: Vec } {
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  for (const triangle of triangles)
    for (const v of triangle)
      for (let i = 0; i < 3; i += 1) {
        if (v[i]! < min[i]!) min[i] = v[i]!;
        if (v[i]! > max[i]!) max[i] = v[i]!;
      }
  return { min, max };
}
const move = (part: Tri[], by: Vec): Tri[] =>
  part.map((t) => t.map((v) => [v[0] + by[0], v[1] + by[1], v[2] + by[2]] as Vec) as unknown as Tri);

/** Every part down on the plate, where it lay; parts of several plates in rows on one, the deepest first. */
function onePlate(parts: Tri[][]): { triangles: Tri[]; moved: boolean } {
  const down = parts.map((part) => move(part, [0, 0, -bounds(part).min[2]]));
  const all = bounds(down.flat());
  if (all.max[2] > BED) refuse('too-large');
  if (all.max[0] - all.min[0] <= BED && all.max[1] - all.min[1] <= BED) return { triangles: down.flat(), moved: false };
  if (down.length === 1) refuse('too-large');
  const boxes = down.map((part) => {
    const { min, max } = bounds(part);
    return { part, min, width: max[0] - min[0], depth: max[1] - min[1] };
  });
  const out: Tri[] = [];
  let [x, y, row] = [0, 0, 0];
  for (const { part, min, width, depth } of boxes.sort((a, b) => b.depth - a.depth)) {
    if (x > 0 && x + width > USABLE) [x, y, row] = [0, y + row + GAP, 0];
    if (width > USABLE || y + depth > USABLE) refuse('too-large');
    for (const t of move(part, [x - min[0], y - min[1], 0])) out.push(t);
    x += width + GAP;
    row = Math.max(row, depth);
  }
  return { triangles: out, moved: true };
}

/** A binary STL of NERV's own, with nothing in its header. */
function writeStl(triangles: Tri[]): Buffer {
  const out = Buffer.alloc(84 + triangles.length * 50);
  out.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, i) => {
    triangle.flat().forEach((n, k) => out.writeFloatLE(n, 84 + i * 50 + 12 + k * 4));
  });
  return out;
}

export interface ReadModel {
  about: ModelAbout;
  stl: Buffer;
}

/** Reads a dropped file; anything wrong with it is a `ModelRefused`. */
export function readModel(name: string, content: Buffer): ReadModel {
  const kind = /[^/\\.][^/\\]*\.(stl|3mf)$/i.exec(name)?.[1]?.toLowerCase() ?? refuse('kind');
  if (/\.gcode\.3mf$/i.test(name)) refuse('sliced');
  try {
    let parts: Tri[][];
    let project: Record<string, unknown> = {};
    let modifiers = false;
    let handSupports = false;
    let material: string | undefined;
    if (kind === 'stl') {
      if (content.length >= 84) {
        const count = content.readUInt32LE(80);
        if (count > MAX_TRIANGLES && 84 + count * 50 === content.length) refuse('too-much');
      }
      const triangles = parseMesh(content, '.stl')! as unknown as Tri[];
      if (triangles.length > MAX_TRIANGLES) refuse('too-much');
      parts = triangles.length ? [triangles] : [];
    } else ({ parts, material, settings: project, modifiers, handSupports } = read3mf(content));
    if (!parts.length) refuse('empty');
    const { triangles, moved } = onePlate(parts);
    const { min, max } = bounds(triangles);
    const madeFor = printerName(project.printer_model);
    return {
      about: {
        size: [0, 1, 2].map((i) => Math.round((max[i]! - min[i]!) * 10) / 10) as Vec,
        parts: parts.length,
        triangles: triangles.length,
        project: Object.keys(project).length > 0,
        ...(madeFor && madeFor !== 'Bambu Lab A1' ? { madeFor } : {}),
        ...(material ? { material } : {}),
        settings: { ...keptSettings(project), ...(kind === '3mf' ? { asLaid: true as const } : {}) },
        ...(moved ? { moved: true as const } : {}),
        ...(modifiers ? { modifiers: true as const } : {}),
        ...(handSupports ? { handSupports: true as const } : {}),
      },
      stl: writeStl(triangles),
    };
  } catch (e) {
    if (e instanceof ModelRefused) throw e;
    // zlib's own word for an entry larger than the limit.
    return refuse((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'too-much' : 'damaged');
  }
}

// --- The misc folder ------------------------------------------------------------------------------------------------------

const LIST = '.dropped.json';
const KEPT_IN_LIST = 100;
interface Listed extends DroppedModel {
  sha256: string;
}
const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/** One word of plain letters, so a print phrase can name it whatever it was called. */
const plainName = (name: string): string =>
  name
    .replace(/\.[^.]*$/, '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 56)
    .replace(/-+$/, '') || 'model';

const listed = (folder: string): Listed[] => {
  try {
    const value: unknown = JSON.parse(readFileSync(join(folder, LIST), 'utf8'));
    return Array.isArray(value) ? (value as Listed[]).filter((v) => typeof v?.file === 'string') : [];
  } catch {
    return [];
  }
};
const miscFolder = (home: string) => join(printLibraryRoot(home), 'misc');

/** Writes the model NERV read into the misc folder, under a name that was free, and remembers it as the last one. */
export function keepModel(home: string, name: string, { about, stl }: ReadModel): DroppedModel {
  const folder = miscFolder(home);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (![printLibraryRoot(home), folder].every((path) => lstatSync(path).isDirectory())) refuse('folder');
  const base = plainName(name);
  for (let n = 1; n < 1000; n += 1) {
    const file = `${base}${n === 1 ? '' : `-${n}`}.stl`;
    try {
      writeFileSync(join(folder, file), stl, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    const kept: DroppedModel = { file, ...about };
    const list = [...listed(folder).filter((v) => v.file !== file), { ...kept, sha256: sha256(stl) }];
    const temp = join(folder, `${LIST}.tmp`);
    writeFileSync(temp, JSON.stringify(list.slice(-KEPT_IN_LIST), null, 2), { mode: 0o600 });
    renameSync(temp, join(folder, LIST));
    return kept;
  }
  return refuse('folder');
}

/** What was read when `file` (its name in misc) was dropped; undefined for any other file, or once it changed. */
export function droppedFor(home: string, file: string, content: Buffer): DroppedModel | undefined {
  const known = listed(miscFolder(home)).findLast((v) => v.file === file && v.sha256 === sha256(content));
  if (!known) return undefined;
  const { sha256: _hash, material: listedMaterial, ...about } = known;
  const material = plainMaterial(listedMaterial);
  return { ...about, ...(material ? { material } : {}), settings: checkedSettings(about.settings) ?? {} };
}

/** F-121-T14: the filament `file` of misc asks for: what was read when it was dropped, else what a 3MF says itself. */
export function miscMaterial(home: string, file: string, content: Buffer): string | undefined {
  if (!/\.3mf$/i.test(file)) return droppedFor(home, file, content)?.material;
  try {
    const zip = archive(content);
    return partsMaterial(zip.text('Metadata/model_settings.config', MAX_CONFIG), projectOf(zip));
  } catch {
    // The slicer or the check says what is wrong with it.
    return undefined;
  }
}

/** The last dropped file ("print this"), while it is still there as it was dropped. */
export function lastDropped(home: string): DroppedModel | undefined {
  const last = listed(miscFolder(home)).at(-1);
  if (!last || !/^[a-z0-9][a-z0-9-]*\.stl$/.test(last.file)) return undefined;
  try {
    return droppedFor(home, last.file, readFileSync(join(miscFolder(home), last.file)));
  } catch {
    return undefined;
  }
}

/**
 * The printability check of a file in misc, and the settings it is then sliced with: as its designer laid it, unless
 * one part alone would not stand like that.
 */
export function checkModel(
  content: Buffer,
  name: string,
  dropped: ModelAbout | undefined,
  language: 'it' | 'en',
): { check: PrintabilityReport; settings?: KeptSettings } {
  const measured = (face?: 'as-modelled') =>
    checkPrintability(content, name.slice(name.lastIndexOf('.')), language, face, dropped?.settings.supports);
  if (!dropped?.settings.asLaid) return { check: measured(), settings: dropped?.settings };
  const check = measured('as-modelled');
  if (check.ok || dropped.parts > 1) return { check, settings: dropped.settings };
  const settings = { ...dropped.settings };
  delete settings.asLaid;
  return { check: measured(), settings };
}

// --- Apart from the service ---------------------------------------------------------------------------------------------

const CHILD_FLAG = '--nerv-model-file';
const READ_MS = 10_000;
/** Each reading may take a few hundred MB: one at a time. */
let reading: Promise<unknown> = Promise.resolve();

export type Dropped = { about: DroppedModel; stl: string; check: ModelCheck } | { error: string; code: ModelRefusal };
const refusal = (code: ModelRefusal): Dropped => ({ error: MODEL_REFUSALS[code], code });

/** Reads and keeps a dropped file in a process of its own, killed when it takes too long; `data` is base64. */
export function dropModel(home: string, name: string, data: string): Promise<Dropped> {
  const next = reading.then(() =>
    askApart<Dropped>(import.meta.url, CHILD_FLAG, { home, name, data }, { ms: READ_MS, threads: 4 }).answer.catch(() =>
      refusal('late'),
    ),
  );
  reading = next;
  return next;
}

answerApart<{ home: string; name: string; data: string }>(CHILD_FLAG, async ({ home, name, data }) => {
  try {
    const model = readModel(name, Buffer.from(data, 'base64'));
    const about = keepModel(home, name, model);
    const [it, en] = (['it', 'en'] as const).map(
      (language) => checkModel(model.stl, about.file, about, language).check,
    );
    return { about, stl: model.stl.toString('base64'), check: { ok: en!.ok, text: { it: it!.text, en: en!.text } } };
  } catch (e) {
    if (!(e instanceof ModelRefused)) console.error(e);
    return refusal(e instanceof ModelRefused ? e.code : 'folder');
  }
});
