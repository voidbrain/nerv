// F-087-T05: invented meshes for the printability check: boxes, an overhang and a thin wall, as STL, OBJ or 3MF.
import { crc32 } from 'node:zlib';

type V = [number, number, number];

/** The 12 outward-facing triangles of a box from `min` to `max`. */
export function boxTriangles(min: V, max: V): [V, V, V][] {
  const [x0, y0, z0] = min,
    [x1, y1, z1] = max;
  const c = (i: number): V => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  // Each face as four corners in counter-clockwise order seen from outside.
  const faces = [
    [0, 2, 3, 1], // bottom (-z)
    [4, 5, 7, 6], // top (+z)
    [0, 1, 5, 4], // front (-y)
    [2, 6, 7, 3], // back (+y)
    [0, 4, 6, 2], // left (-x)
    [1, 3, 7, 5], // right (+x)
  ];
  return faces.flatMap(([a, b, d, e]) => [
    [c(a!), c(b!), c(d!)],
    [c(a!), c(d!), c(e!)],
  ]);
}

export function asciiStl(name: string, triangles: [V, V, V][]): string {
  const facets = triangles
    .map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`)
    .join('\n');
  return `solid ${name}\n${facets}\nendsolid ${name}\n`;
}

/** A 20 mm cube on the plate: prints as modelled. */
export const cubeStl = (name = 'cube') => asciiStl(name, boxTriangles([0, 0, 0], [20, 20, 20]));

/** A minimal 3MF (a stored zip) holding the given triangles. */
export function threeMf(triangles: [V, V, V][]): Buffer {
  const vertices = triangles.flat();
  const model =
    '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>' +
    vertices.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('') +
    '</vertices><triangles>' +
    triangles.map((_, i) => `<triangle v1="${3 * i}" v2="${3 * i + 1}" v3="${3 * i + 2}"/>`).join('') +
    '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
  return storedZip({ '3D/3dmodel.model': model });
}

/** A zip of stored (uncompressed) text entries. */
export function storedZip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [entry, text] of Object.entries(entries)) {
    const name = Buffer.from(entry);
    const data = Buffer.from(text);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** F-087-T08: an invented sliced plate (.gcode.3mf): plate 1, its G-code and the filaments it was sliced for. */
export function slicedPlate(
  materials: string[] = ['TPU'],
  options: { model?: string; plates?: number; printerModel?: string } = {},
): Buffer {
  return storedZip({
    // F-121-T08: the printer preset's printer_model, as Bambu Studio's CLI writes it.
    ...(options.printerModel !== undefined
      ? { 'Metadata/project_settings.config': JSON.stringify({ printer_model: options.printerModel }) }
      : {}),
    'Metadata/slice_info.config':
      '<?xml version="1.0" encoding="UTF-8"?><config>' +
      '<plate><metadata key="index" value="2"/></plate>'.repeat((options.plates ?? 1) - 1) +
      `<plate><metadata key="index" value="1"/><metadata key="printer_model_id" value="${options.model ?? 'N2S'}"/>` +
      materials.map((type, i) => `<filament id="${i + 1}" type="${type}" color="#808080" used_g="7.5"/>`).join('') +
      '</plate></config>',
    'Metadata/plate_1.gcode': 'G28\nG1 X10 Y10\n',
  });
}
