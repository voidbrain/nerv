import type { KeptSettings } from './model-view.ts';

/**
 * F-121-T12: the settings of a dropped file's designer that may reach the slicer. The file is outside data: only these,
 * each a known word or a number in its range. Temperatures, plate, fans, acceleration, filament, G-code, scripts and
 * paths are never taken from it.
 */
const NUMBERS = {
  walls: ['wall_loops', 1, 20],
  infill: ['sparse_infill_density', 0, 100],
  brimWidth: ['brim_width', 0, 20],
  firstLayer: ['initial_layer_print_height', 0.1, 0.3],
  elephantFoot: ['elefant_foot_compensation', 0, 0.3],
} as const;
/** Millimetres a second; kept only where the profile is faster (`slowerOnly`). */
const SPEEDS = {
  outerWallSpeed: ['outer_wall_speed', 10, 500],
  firstLayerSpeed: ['initial_layer_speed', 10, 500],
  firstLayerInfillSpeed: ['initial_layer_infill_speed', 10, 500],
} as const;
const WHOLE: readonly string[] = ['walls', 'infill'];
const WORDS = {
  pattern: [
    'sparse_infill_pattern',
    'grid line cubic triangles tri-hexagon gyroid honeycomb 3dhoneycomb adaptivecubic alignedrectilinear crosshatch concentric zig-zag lightning',
  ],
  brim: ['brim_type', 'auto_brim outer_only inner_only outer_and_inner no_brim'],
  wallGenerator: ['wall_generator', 'classic arachne'],
} as const;

const entries = <T extends object>(table: T) => Object.entries(table) as [keyof T & string, T[keyof T]][];

/** Settings from the misc folder's list or another base: only the known ones, in range; undefined when it is no object. */
export function checkedSettings(value: unknown): KeptSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const given = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [name, [, min, max]] of entries({ ...NUMBERS, ...SPEEDS })) {
    const n = given[name];
    if (typeof n === 'number' && n >= min && n <= max && (!WHOLE.includes(name) || Number.isInteger(n))) out[name] = n;
  }
  for (const [name, [, known]] of entries(WORDS))
    if (typeof given[name] === 'string' && known.split(' ').includes(given[name])) out[name] = given[name];
  const { supports, supportType, asLaid } = given;
  if (typeof supports === 'boolean') out.supports = supports;
  if (supports === true && (supportType === 'normal(auto)' || supportType === 'tree(auto)'))
    out.supportType = supportType;
  if (asLaid === true) out.asLaid = asLaid;
  return out;
}

/** A value as Bambu Studio writes it: a text, or a list with one for each filament or nozzle. */
export const single = (value: unknown): string => {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' || typeof first === 'number' ? String(first).trim() : '';
};
const numberOf = (text: string): number | undefined =>
  /^\d{1,3}(?:\.\d{1,3})?$/.test(text) ? Number(text) : undefined;

/** What is kept of a 3MF's project settings. */
export function keptSettings(project: Record<string, unknown>): KeptSettings {
  const given: Record<string, unknown> = {};
  for (const [name, [key]] of entries({ ...NUMBERS, ...SPEEDS }))
    given[name] = numberOf(name === 'infill' ? single(project[key]).replace(/%$/, '') : single(project[key]));
  for (const [name, [key]] of entries(WORDS)) given[name] = single(project[key]);
  const on = single(project.enable_support);
  const supportType = single(project.support_type);
  // Manual ones are made only where they were painted, which one STL cannot carry: none, never automatic ones instead.
  const supports = on === '1' ? !supportType.endsWith('(manual)') : on === '0' ? false : undefined;
  return checkedSettings({ ...given, supports, supportType })!;
}

/** The settings without each speed the profile does not beat: nothing of a file makes the printer faster. */
export function slowerOnly(settings: KeptSettings, profile: Record<string, unknown>): KeptSettings {
  const out = { ...settings };
  for (const [name, [key]] of entries(SPEEDS)) {
    const own = [profile[key]].flat().map((v) => numberOf(single(v)) ?? 0);
    if (!own.some((speed) => speed > (settings[name] ?? Infinity))) delete out[name];
  }
  return out;
}

/** The settings as keys of Bambu Studio's process preset, over the profile's own (`profile`, for `slowerOnly`'s speeds). */
export function processKeys(settings: KeptSettings, profile: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, [key]] of entries(NUMBERS))
    if (settings[name] !== undefined) out[key] = `${settings[name]}${name === 'infill' ? '%' : ''}`;
  for (const [name, [key]] of entries(WORDS)) if (settings[name] !== undefined) out[key] = settings[name];
  for (const [name, [key]] of entries(SPEEDS)) {
    const most = settings[name];
    const slow = (v: unknown) => ((numberOf(single(v)) ?? 0) > most! ? String(most) : v);
    const own = profile[key];
    if (most !== undefined && own !== undefined) out[key] = Array.isArray(own) ? own.map(slow) : slow(own);
  }
  if (settings.supports !== undefined) out.enable_support = settings.supports ? '1' : '0';
  if (settings.supports && settings.supportType) out.support_type = settings.supportType;
  return out;
}
