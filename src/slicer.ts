import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, resolve, win32 } from 'node:path';
import type { KeptSettings } from './model-view.ts';
import { processKeys } from './slice-settings.ts';
import { duration } from './print-reply-text.ts';
import { parseMesh, readZipText } from './printability.ts';
import { PLATE_TYPES, platePlan, type SlicePlate, type SliceWarning } from './print-plate.ts';

export interface SlicerProfile {
  name: string;
  machineProfile: string;
  materialProfile: string;
  /** F-121-T07: the process preset; Bambu Studio's CLI refuses to slice (-17) with the machine preset alone. */
  processProfile?: string;
  /** B-613: the build plate on the printer, by Bambu Studio's name ("Textured PEI Plate"); no slice without it. */
  plateType?: string;
}

export interface SliceEstimate {
  printTimeText: string;
  filamentGrams?: number;
  filamentMeters?: number;
}

/** F-087-T05: one quarter or half turn about X or Y that puts the chosen face on the plate. */
export type SliceRotation = { rotateX: 90 | -90 | 180 } | { rotateY: 90 | -90 };

export interface SliceRequest {
  inputPath: string;
  outputPath: string;
  profileName: string;
  rotation?: SliceRotation;
  /** F-121-T06: every model on one plate, one path per copy; with more than one the slicer orients and arranges them. */
  plate?: string[];
  settings?: KeptSettings;
  slicerBin?: string;
  timeoutMs?: number;
}

export interface SliceResult {
  outputPath: string;
  profile: SlicerProfile;
  estimate: SliceEstimate;
  /** B-613: the plate it was made for, and the bed temperature its filament profile gives for it. */
  plate: SlicePlate;
  /** B-613-T02: what the slicer warned of; empty when nothing. */
  warnings: SliceWarning[];
  settings?: KeptSettings;
  command: string[];
}

/** B-494: `cwd` is the slice's temp folder; Bambu Studio writes result.json there, never into the service's checkout. */
export type SlicerExecFn = (bin: string, args: string[], timeoutMs: number, cwd: string) => string;
/** F-121-T04: the slicer runner on a slicing base that serves other bases; it must not block the event loop. */
export type SlicerExecAsyncFn = (
  bin: string,
  args: string[],
  timeoutMs: number,
  cwd: string,
) => string | Promise<string>;

const ALLOWED_INPUT_EXTENSIONS = new Set(['.stl', '.3mf', '.obj', '.step']);
const DEFAULT_SLICER_BIN = 'bambu-studio';
const INSTALLED_SLICER_BIN: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe',
  darwin: '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio',
};

/**
 * F-121-T07: the slicer to run: `prints.slicerBin`, else `bambu-studio` when PATH has it, else the platform's
 * default install (a service's PATH often lacks Bambu Studio's folder).
 */
export function resolveSlicerBin(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
  pathEnv: string = process.env.PATH ?? '',
  exists: (file: string) => boolean = existsSync,
): string {
  if (configured?.trim()) return configured.trim();
  // The tested platform's path rules, whatever machine runs this; Bambu Studio installs bambu-studio.exe on Windows.
  const paths = platform === 'win32' ? win32 : posix;
  const file = platform === 'win32' ? `${DEFAULT_SLICER_BIN}.exe` : DEFAULT_SLICER_BIN;
  const onPath = pathEnv.split(paths.delimiter).some((dir) => dir && exists(paths.join(dir, file)));
  return onPath ? DEFAULT_SLICER_BIN : (INSTALLED_SLICER_BIN[platform] ?? DEFAULT_SLICER_BIN);
}
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Resolves a named material/machine profile from the base's explicit allowlist,
 * refusing unknown profiles before any slicer process runs (F-087-T02).
 */
export function resolveAllowedSlicerProfile(profileName: string, allowlist: readonly SlicerProfile[]): SlicerProfile {
  const normalized = profileName.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Slicer profile name is required.');
  }
  const match = allowlist.find((entry) => entry.name.trim().toLowerCase() === normalized);
  if (!match) {
    const known = allowlist.map((entry) => entry.name).join(', ') || '(none)';
    throw new Error(`Unknown slicer profile "${profileName}". Allowed profiles: ${known}.`);
  }
  return match;
}

/**
 * F-121-T01: the base's slicer profile allowlist, `<NERV home>/slicer-profiles.json`, in the same shape
 * `nerv slice` takes. A missing file is an empty allowlist, so every profile is refused.
 */
/**
 * B-517: parse a UTF-8 JSON file, stripping a single leading byte-order mark (`\uFEFF`) first. Windows-authored files,
 * including Bambu Studio's own presets, often start with a BOM that makes a bare JSON.parse throw, so NERV refused to
 * slice a profile and a requested print never happened. A BOM-less file is unchanged; invalid JSON still throws as before.
 */
function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

export function readSlicerProfiles(home: string): SlicerProfile[] {
  const path = join(home, 'slicer-profiles.json');
  if (!existsSync(path)) return [];
  let raw: unknown;
  try {
    raw = readJsonFile(path);
  } catch (error) {
    throw new Error(`${path} is not readable JSON: ${(error as Error).message}`);
  }
  const text = (entry: Record<string, unknown>, key: string) =>
    typeof entry[key] === 'string' && Boolean(entry[key].trim());
  const valid =
    Array.isArray(raw) &&
    raw.every(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        ['name', 'machineProfile', 'materialProfile'].every((key) => text(entry, key)) &&
        // F-121-T07: an entry written before processProfile still loads; its slice names what is missing.
        // B-613: the same for plateType.
        ['processProfile', 'plateType'].every((key) => !(key in entry) || text(entry, key)),
    );
  if (!valid)
    throw new Error(
      `${path} must be an array of { name, machineProfile, materialProfile, processProfile, plateType } strings.`,
    );
  return raw as SlicerProfile[];
}

/**
 * Parses estimated print time and filament usage from Bambu Studio / OrcaSlicer output.
 */
export function parseSlicerEstimate(output: string): SliceEstimate {
  const timeMatch = output.match(/estimated\s+printing\s+time(?:\s*\([^)]*\))?\s*[:=]\s*([^\r\n]+)/i);
  const gramsMatch = output.match(/total\s+filament\s+used\s*\[g\]\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i);
  const metersMatch = output.match(/total\s+filament\s+used\s*\[m\]\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i);
  const mmMatch = output.match(/total\s+filament\s+used\s*\[mm\]\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i);

  const printTimeText = timeMatch?.[1]?.trim() || 'unknown';
  const filamentGrams = gramsMatch ? Number(gramsMatch[1]) : undefined;
  const filamentMeters = metersMatch
    ? Number(metersMatch[1])
    : mmMatch
      ? Number((Number(mmMatch[1]) / 1000).toFixed(2))
      : undefined;

  return {
    printTimeText,
    ...(filamentGrams !== undefined && Number.isFinite(filamentGrams) ? { filamentGrams } : {}),
    ...(filamentMeters !== undefined && Number.isFinite(filamentMeters) ? { filamentMeters } : {}),
  };
}

/**
 * F-121-T04: runs the slicer as a child process without blocking; at `timeoutMs` the slicer is killed (SIGKILL; on
 * Windows TerminateProcess) and the promise rejects. No shell: arguments are passed as they are.
 */
export function execSlicerAsync(bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      bin,
      args,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        cwd,
      },
      (error, stdout) => {
        if (!error) return done(stdout);
        const timedOut = (error as { killed?: boolean }).killed || (error as { signal?: string }).signal === 'SIGKILL';
        fail(
          new Error(
            timedOut
              ? `Slicer timed out after ${timeoutMs / 1000} s and was killed.`
              : `Slicer failed: ${error.message.slice(0, 300)}`,
          ),
        );
      },
    );
  });
}

function defaultExecSlicer(bin: string, args: string[], timeoutMs: number, cwd: string): string {
  return execFileSync(bin, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
  });
}

/**
 * Slices a model with an allowlisted material profile and reports estimated time and material (F-087-T02).
 */
export function sliceModelWithProfile(
  request: SliceRequest,
  allowlist: readonly SlicerProfile[],
  execFn: SlicerExecFn = defaultExecSlicer,
): SliceResult {
  const plan = planSlice(request, allowlist);
  try {
    return finishSlice(plan, request, execFn(plan.bin, plan.args, plan.timeoutMs, plan.workDir));
  } finally {
    rmSync(plan.workDir, { recursive: true, force: true });
  }
}

/** F-121-T04: the same slice, with the slicer run asynchronously (a slicing base keeps answering meanwhile). */
export async function sliceModelWithProfileAsync(
  request: SliceRequest,
  allowlist: readonly SlicerProfile[],
  execFn: SlicerExecAsyncFn = execSlicerAsync,
): Promise<SliceResult> {
  const plan = planSlice(request, allowlist);
  try {
    return finishSlice(plan, request, await execFn(plan.bin, plan.args, plan.timeoutMs, plan.workDir));
  } finally {
    rmSync(plan.workDir, { recursive: true, force: true });
  }
}

interface SlicePlan {
  profile: SlicerProfile;
  plate: SlicePlate;
  bin: string;
  args: string[];
  timeoutMs: number;
  /** F-121-T08: the flattened profile copies, removed after the slice. B-494: also the slicer's cwd, for its result.json. */
  workDir: string;
}

/**
 * F-121-T08: Bambu Studio's CLI does not resolve a profile's `inherits` chain (a system TPU preset sliced as PLA), so a
 * profile that inherits is merged with its parents (`<inherits>.json` in the same folder, parent first) and passed as a
 * copy in `workDir`. B-489: nor its `include` templates (`<name>.json` in the same folder), where the A1 preset keeps its
 * start and end gcode; they apply over the parents, under the profile's own keys. A profile with neither, or a file that
 * does not exist here, is passed as it is.
 * B-613: a parent is looked for beside the file that names it, then in `vendorDir`, nowhere else. `set` goes over all.
 */
function flattenProfile(
  path: string,
  workDir: string,
  kind: string,
  { vendorDir, set }: { vendorDir?: string; set?: Record<string, unknown> } = {},
): string {
  if (!existsSync(path)) return path;
  const read = (file: string): Record<string, unknown> => readJsonFile(file) as Record<string, unknown>;
  const first = read(path);
  // B-494: the slicer runs in workDir, so a relative path is resolved here.
  if (typeof first.inherits !== 'string' && first.include === undefined && !set) return resolve(path);
  const relative = (name: unknown, relation: string, from: string): string => {
    const of = basename(from);
    if (typeof name !== 'string' || /[/\\]|\.\./.test(name))
      throw new Error(
        `Slicer profile ${of} ${relation} "${String(name)}", which is not a profile name in its folder. Nothing was sliced.`,
      );
    const folders = [dirname(from), ...(vendorDir ? [vendorDir] : [])];
    const file = folders.map((folder) => join(folder, `${name}.json`)).find((candidate) => existsSync(candidate));
    if (!file)
      throw new Error(
        `Slicer profile ${of} ${relation} ${name}.json, which is not in ${[...new Set(folders)].join(' or ')}. Nothing was sliced.`,
      );
    return file;
  };
  const seen = new Set<string>();
  const resolveProfile = (file: string): Record<string, unknown> => {
    if (seen.has(resolve(file)))
      throw new Error(`Slicer profile ${basename(path)} inherits itself through ${basename(file)}.`);
    seen.add(resolve(file));
    const { inherits, include, ...own } = read(file);
    const parent = typeof inherits === 'string' ? resolveProfile(relative(inherits, 'inherits', file)) : {};
    const templates = (Array.isArray(include) ? include : include === undefined ? [] : [include]).map((name) => {
      const { name: _name, instantiation: _instantiation, ...keys } = read(relative(name, 'includes', file));
      return keys;
    });
    return Object.assign({}, parent, ...templates, own);
  };
  const flat = { ...resolveProfile(path), ...set };
  mkdirSync(join(workDir, kind));
  const copy = join(workDir, kind, basename(path));
  writeFileSync(copy, JSON.stringify(flat, null, 2));
  return copy;
}

/**
 * B-489: an A1 machine profile must carry the A1's own start gcode. One that lost its include templates (a hand-flattened
 * copy) carries fdm_machine_common's, which cancelled one print and shook the A1 hard on the next. Only the A1 is checked:
 * NERV prints on no other model; a profile that names no printer_model is refused, so it cannot skip the check.
 */
function refuseForeignStartGcode(machinePath: string): void {
  if (!existsSync(machinePath)) return;
  const machine = readJsonFile(machinePath) as Record<string, unknown>;
  if (typeof machine.printer_model !== 'string' || !machine.printer_model)
    throw new Error(
      `Slicer profile ${basename(machinePath)} names no printer_model, so it cannot be checked for the A1: point slicer-profiles.json at Bambu Studio's profile folder, not at a flattened copy. Nothing was sliced.`,
    );
  if (machine.printer_model !== 'Bambu Lab A1') return;
  const start = machine.machine_start_gcode;
  if (typeof start === 'string' && start.includes(';===== machine: A1')) return;
  throw new Error(
    `Slicer profile ${basename(machinePath)}: its start gcode is not the A1's own start gcode (no ";===== machine: A1"): point slicer-profiles.json at Bambu Studio's profile folder, not at a flattened copy. Nothing was sliced.`,
  );
}

function planSlice(request: SliceRequest, allowlist: readonly SlicerProfile[]): SlicePlan {
  const profile = resolveAllowedSlicerProfile(request.profileName, allowlist);
  const plate = request.plate && request.plate.length > 1 ? request.plate : undefined;
  for (const input of plate ?? [request.inputPath]) {
    const ext = extname(input).toLowerCase();
    if (!ALLOWED_INPUT_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported model extension "${ext || '(none)'}". Expected .stl, .3mf, .obj, or .step.`);
    }
  }
  if (!request.outputPath.trim().endsWith('.gcode.3mf')) {
    throw new Error('Output path must end with .gcode.3mf.');
  }
  if (!profile.processProfile) {
    throw new Error(
      `Slicer profile "${profile.name}" has no processProfile (a process preset such as "0.20mm Standard @BBL A1.json"); add it to its entry in slicer-profiles.json. Nothing was sliced.`,
    );
  }
  const plateType = PLATE_TYPES.find((type) => type.toLowerCase() === profile.plateType?.trim().toLowerCase());
  if (!plateType) {
    throw new Error(
      `Slicer profile "${profile.name}" ${profile.plateType ? `names the build plate "${profile.plateType}", which is not one Bambu Studio knows` : 'does not say which build plate is on the printer'}: add "plateType": "Textured PEI Plate" to its entry in slicer-profiles.json, or the name of the plate that is on it (${PLATE_TYPES.join(', ')}). Nothing was sliced.`,
    );
  }
  const configuredBin = resolveSlicerBin(request.slicerBin);
  // B-494: the slicer runs in workDir, so relative paths are resolved against this process's cwd first.
  const bin = /[/\\]/.test(configuredBin) ? resolve(configuredBin) : configuredBin;
  mkdirSync(dirname(resolve(request.outputPath)), { recursive: true, mode: 0o700 });
  const workDir = mkdtempSync(join(tmpdir(), 'nerv-slice-profiles-'));
  let flat: string[];
  let made: SlicePlate;
  try {
    flat = [
      flattenProfile(profile.machineProfile, workDir, 'machine'),
      flattenProfile(profile.processProfile, workDir, 'process', {
        set: { curr_bed_type: plateType, ...processKeys(request.settings ?? {}) },
      }),
      flattenProfile(profile.materialProfile, workDir, 'filament', {
        // <vendor>/machine/<machine>.json → <vendor>/filament
        vendorDir: join(dirname(dirname(profile.machineProfile)), 'filament'),
      }),
    ];
    refuseForeignStartGcode(flat[0]!);
    made = platePlan(plateType, existsSync(flat[2]!) ? (readJsonFile(flat[2]!) as Record<string, unknown>) : {});
  } catch (error) {
    rmSync(workDir, { recursive: true, force: true });
    throw error;
  }
  const args = [
    '--slice',
    '0',
    '--load-settings',
    `${flat[0]};${flat[1]}`,
    '--load-filaments',
    flat[2]!,
    '--export-3mf',
    resolve(request.outputPath),
    // F-121-T06: several models are oriented and arranged on the plate by Bambu Studio itself.
    ...(plate
      ? ['--orient', request.settings?.asLaid ? '0' : '1', '--arrange', '1', ...plate.map((model) => resolve(model))]
      : [
          ...(request.rotation && 'rotateX' in request.rotation
            ? ['--rotate-x', String(request.rotation.rotateX)]
            : []),
          ...(request.rotation && 'rotateY' in request.rotation
            ? ['--rotate-y', String(request.rotation.rotateY)]
            : []),
          // Bambu Studio turns a part about its centre and leaves the lower half under the bed, where it is not printed.
          ...(request.rotation ? ['--ensure-on-bed'] : []),
          resolve(request.inputPath),
        ]),
  ];
  return { profile, plate: made, bin, args, timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS, workDir };
}

/**
 * B-613-T02: Bambu Studio's result.json in the slice's temp folder: seconds (`total_predication`), grams
 * (`total_used_g`, on the plate or for each filament) and `warning_message` of every sliced plate. A missing or broken
 * file, or a value that is no amount, gives nothing.
 */
function readSliceResult(workDir: string): { estimate: Partial<SliceEstimate>; warnings: SliceWarning[] } {
  let plates: Record<string, unknown>[] = [];
  try {
    const raw = readJsonFile(join(workDir, 'result.json')) as { sliced_plates?: unknown } | null;
    if (Array.isArray(raw?.sliced_plates))
      plates = raw.sliced_plates.filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null);
  } catch {
    // No file, or not JSON: the slicer's text is all there is.
  }
  const amount = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
  const sum = (values: unknown[]) => values.reduce<number>((total, n) => total + amount(n), 0);
  const time = Math.round(sum(plates.map((p) => p.total_predication)));
  const grams = sum(
    plates.map(
      (p) =>
        amount(p.total_used_g) ||
        sum(
          (Array.isArray(p.filaments) ? p.filaments : []).map(
            (f: { total_used_g?: unknown } | null) => f?.total_used_g,
          ),
        ),
    ),
  );
  const said = plates.map((p) => p.warning_message).filter((m) => typeof m === 'string' && m.trim()) as string[];
  const FLOATING =
    /(?:It seems object .*? has )?floating regions\.?(?:\s*Please re-orient the object or enable support generation\.?)?/gi;
  const floating = said.some((message) => /floating regions/i.test(message));
  return {
    estimate: {
      ...(time ? { printTimeText: duration(time) } : {}),
      ...(grams ? { filamentGrams: Math.round(grams * 100) / 100 } : {}),
    },
    warnings: [
      ...(floating ? (['floating'] as const) : []),
      ...(said.some((message) => message.replace(FLOATING, '').trim()) ? (['other'] as const) : []),
    ],
  };
}

/** A slice may end this much under the part's top: its last layer is a whole layer or none. */
const SHORT_MM = 0.5;

/**
 * Refuses a slice lower than the part as it lies: some of the part is under the bed and would not be printed. Only a
 * lone STL or OBJ is measured (a 3MF can place its parts itself), and a slice that states no height is not judged.
 */
function refuseCutPart(request: SliceRequest): void {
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

function finishSlice(plan: SlicePlan, request: SliceRequest, stdout: string): SliceResult {
  if (!existsSync(request.outputPath)) {
    throw new Error(`Slicer completed without producing expected file: ${request.outputPath}`);
  }
  refuseCutPart(request);
  const { estimate, warnings } = readSliceResult(plan.workDir);
  return {
    outputPath: request.outputPath,
    profile: plan.profile,
    plate: plan.plate,
    warnings,
    ...(request.settings ? { settings: request.settings } : {}),
    estimate: { ...parseSlicerEstimate(stdout), ...estimate },
    command: [plan.bin, ...plan.args],
  };
}

export interface BambuChecklistInput {
  profileName: string;
  printTimeText?: string;
  filamentGrams?: number;
  printerName?: string;
  plateType?: string;
  nozzleSize?: string;
  amsMapping?: string;
  /** F-121-T02: the library file the plate was sliced from, relative to the print library. */
  sourceFile?: string;
  /** F-121-T02: times to print this plate. */
  repeats?: number;
}

export interface BambuHandoffRequest extends BambuChecklistInput {
  gcode3mfPath: string;
}

export type BambuConnectLauncher = (importLink: string) => { opened: boolean; reason?: string };

export interface BambuHandoffResult {
  status: 'handed-off' | 'staged-waiting-login';
  opened: boolean;
  printStarted: false;
  importLink: string;
  checklist: string[];
  reason?: string;
  message: string;
}

export function buildBambuImportLink(gcode3mfPath: string): string {
  const trimmed = gcode3mfPath.trim();
  if (!trimmed.endsWith('.gcode.3mf')) {
    throw new Error('Bambu Connect hand-off requires a .gcode.3mf file.');
  }
  if (!existsSync(trimmed)) {
    throw new Error(`Sliced file does not exist: ${trimmed}`);
  }
  return `bambu-connect://import-file?path=${encodeURIComponent(resolve(trimmed))}`;
}

export function buildBambuOwnerChecklist(input: BambuChecklistInput): string[] {
  const materialDetail = [
    input.amsMapping ?? input.profileName,
    input.filamentGrams !== undefined ? `${input.filamentGrams} g` : undefined,
    input.printTimeText ? `est. ${input.printTimeText}` : undefined,
  ]
    .filter(Boolean)
    .join(', ');

  return [
    ...(input.sourceFile ? [`Model file: ${input.sourceFile}`] : []),
    ...(input.repeats && input.repeats > 1
      ? [`Repeat: print this plate ${input.repeats} times (one plate per print)`]
      : []),
    `Printer: ${input.printerName?.trim() || 'confirm target printer'}`,
    `Build plate: ${input.plateType?.trim() || 'confirm clean, matching build plate'}`,
    `Nozzle: ${input.nozzleSize?.trim() || 'confirm installed nozzle matches profile'}`,
    `Filament & AMS mapping: ${materialDetail}`,
    'Clear plate: verify the build plate is empty before starting',
    'First layer: have someone nearby to watch the first layer',
    'Press Print in Bambu Connect (NERV has not started the print)',
  ];
}

/**
 * Set by the test runner (NODE_TEST_CONTEXT) and passed to NERV's child processes under it (NERV_TEST_RUNNER).
 * B-583-T03: a test file run with plain `node` or with --test-isolation=none has no such variable, so the command line
 * says it too: a `--test…` flag, or a `*.test.*` script.
 */
export function underTestRunner(): boolean {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
    process.env.NERV_TEST_RUNNER ||
    process.execArgv.some((arg) => arg.startsWith('--test')) ||
    /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? ''),
  );
}

function defaultBambuLauncher(importLink: string): { opened: boolean; reason?: string } {
  // F-121-T02: a test never opens the real app on the developer's desktop.
  if (underTestRunner()) {
    throw new Error('A test must inject a bambuLauncher: the default launcher opens Bambu Connect on this desktop.');
  }
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Process', importLink], { stdio: 'ignore' });
    return { opened: true };
  }
  if (process.platform === 'darwin') {
    execFileSync('open', [importLink], { stdio: 'ignore' });
    return { opened: true };
  }
  execFileSync('xdg-open', [importLink], { stdio: 'ignore' });
  return { opened: true };
}

/**
 * Hands off a sliced .gcode.3mf job to Bambu Connect via its import link with the owner pre-print checklist (F-087-T03).
 * Never reports the print as started; when no desktop session is active, stages the link for login.
 */
export function handOffToBambuConnect(
  request: BambuHandoffRequest,
  launcher: BambuConnectLauncher = defaultBambuLauncher,
): BambuHandoffResult {
  const importLink = buildBambuImportLink(request.gcode3mfPath);
  const checklist = buildBambuOwnerChecklist(request);
  const launch = launcher(importLink);
  if (!launch.opened) {
    return {
      status: 'staged-waiting-login',
      opened: false,
      printStarted: false,
      importLink,
      checklist,
      ...(launch.reason ? { reason: launch.reason } : {}),
      message:
        'Sliced file is staged for Bambu Connect and waiting for an active desktop login. Print has not started.',
    };
  }
  return {
    status: 'handed-off',
    opened: true,
    printStarted: false,
    importLink,
    checklist,
    message:
      'Opened in Bambu Connect for owner review. Review the checklist and press Print in Bambu Connect; print has not started.',
  };
}
