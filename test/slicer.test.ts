import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  handOffToBambuConnect,
  parseSlicerEstimate,
  readSlicerProfiles,
  resolveSlicerBin,
  sliceModelWithProfile,
  sliceModelWithProfileAsync,
  type BambuHandoffResult,
  type SlicerProfile,
  type SliceRotation,
} from '../src/slicer.ts';
import { Store } from '../src/store.ts';
import { storedZip } from './fixtures/print-meshes.ts';

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-slicer-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const ALLOWLIST: SlicerProfile[] = [
  {
    name: 'PLA-Basic',
    machineProfile: 'C:/profiles/Bambu_Lab_A1_0.4.json',
    materialProfile: 'C:/profiles/Generic_PLA_Basic.json',
    processProfile: 'C:/profiles/0.20mm_Standard_A1.json',
    plateType: 'Textured PEI Plate',
  },
  {
    name: 'PETG-HF',
    machineProfile: 'C:/profiles/Bambu_Lab_A1_0.4.json',
    materialProfile: 'C:/profiles/Generic_PETG_HF.json',
    processProfile: 'C:/profiles/0.20mm_Standard_A1.json',
    plateType: 'Textured PEI Plate',
  },
];

describe('F-087-T02 slice with a material profile', () => {
  it('applies an allowlisted material profile, produces .gcode.3mf, and reports time and material', () => {
    const dir = makeDir();
    const inputPath = join(dir, 'bracket.stl');
    const outputPath = join(dir, 'bracket.gcode.3mf');
    writeFileSync(inputPath, 'solid bracket\nendsolid bracket\n', 'utf8');

    let capturedCommand: string[] = [];
    const result = sliceModelWithProfile(
      { inputPath, outputPath, profileName: 'pla-basic', slicerBin: 'bambu-studio' },
      ALLOWLIST,
      (bin, args) => {
        capturedCommand = [bin, ...args];
        writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
        return [
          '; estimated printing time (normal mode) = 1h 24m 10s',
          '; total filament used [g] = 34.5',
          '; total filament used [mm] = 11520',
        ].join('\n');
      },
    );

    assert.equal(result.outputPath, outputPath);
    assert.equal(result.profile.name, 'PLA-Basic');
    assert.deepEqual(capturedCommand, [
      'bambu-studio',
      '--slice',
      '0',
      '--load-settings',
      'C:/profiles/Bambu_Lab_A1_0.4.json;C:/profiles/0.20mm_Standard_A1.json',
      '--load-filaments',
      'C:/profiles/Generic_PLA_Basic.json',
      '--export-3mf',
      outputPath,
      inputPath,
    ]);
    assert.equal(result.estimate.printTimeText, '1h 24m 10s');
    assert.equal(result.estimate.filamentGrams, 34.5);
    assert.equal(result.estimate.filamentMeters, 11.52);
  });

  it('makes the output folder first: the first slice on a new base has none (seen 2026-12-28)', () => {
    const dir = makeDir();
    const inputPath = join(dir, 'bracket.stl');
    writeFileSync(inputPath, 'solid bracket', 'utf8');
    const outputPath = join(dir, 'prints-out', 'first', 'bracket.gcode.3mf');
    sliceModelWithProfile({ inputPath, outputPath, profileName: 'PLA-Basic' }, ALLOWLIST, () => {
      writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
      return '';
    });
    assert.ok(existsSync(outputPath));
  });

  it('refuses an unknown material profile before invoking the slicer', () => {
    const dir = makeDir();
    const inputPath = join(dir, 'bracket.stl');
    const outputPath = join(dir, 'bracket.gcode.3mf');
    let called = false;

    assert.throws(
      () =>
        sliceModelWithProfile({ inputPath, outputPath, profileName: 'ABS-Unknown' }, ALLOWLIST, () => {
          called = true;
          return '';
        }),
      /Unknown slicer profile "ABS-Unknown"/,
    );
    assert.equal(called, false);
  });

  it('parses meter-based filament output cleanly', () => {
    const estimate = parseSlicerEstimate(
      'estimated printing time: 42m\ntotal filament used [g] = 12.2\ntotal filament used [m] = 4.1',
    );
    assert.equal(estimate.printTimeText, '42m');
    assert.equal(estimate.filamentGrams, 12.2);
    assert.equal(estimate.filamentMeters, 4.1);
  });
});

describe('F-121-T08 a profile with inherits is flattened before slicing', () => {
  const profiles = (dir: string, files: Record<string, object>) => {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(body));
  };

  it('merges the parent chain from the profile folder, drops inherits, and passes the flattened copy', () => {
    const dir = makeDir();
    profiles(dir, {
      'fdm_filament_common.json': { filament_type: ['PLA'], nozzle_temperature: ['200'], filament_density: ['1.24'] },
      'fdm_filament_tpu.json': { inherits: 'fdm_filament_common', filament_type: ['TPU'], nozzle_temperature: ['240'] },
      'Generic TPU @BBL A1.json': { inherits: 'fdm_filament_tpu', name: 'Generic TPU @BBL A1' },
      'machine.json': {
        name: 'Bambu Lab A1 0.4 nozzle',
        printer_model: 'Bambu Lab A1',
        machine_start_gcode: ';===== machine: A1 =====',
      },
      'process.json': { name: '0.20mm Standard @BBL A1' },
    });
    const inputPath = join(dir, 'foot.stl');
    const outputPath = join(dir, 'foot.gcode.3mf');
    writeFileSync(inputPath, 'solid foot\nendsolid foot\n', 'utf8');
    let material: Record<string, unknown> = {};
    let settings = '';
    let flattened = '';
    sliceModelWithProfile(
      { inputPath, outputPath, profileName: 'TPU' },
      [
        {
          name: 'TPU',
          machineProfile: join(dir, 'machine.json'),
          processProfile: join(dir, 'process.json'),
          plateType: 'Textured PEI Plate',
          materialProfile: join(dir, 'Generic TPU @BBL A1.json'),
        },
      ],
      (_bin, args) => {
        settings = args[args.indexOf('--load-settings') + 1]!;
        flattened = args[args.indexOf('--load-filaments') + 1]!;
        material = JSON.parse(readFileSync(flattened, 'utf8')) as Record<string, unknown>;
        writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
        return '';
      },
    );
    assert.deepEqual(material, {
      filament_type: ['TPU'],
      nozzle_temperature: ['240'],
      filament_density: ['1.24'],
      name: 'Generic TPU @BBL A1',
    });
    // A profile without inherits is passed as it is, but the process one, which gets the plate (B-613); the copies are
    // gone after the slice.
    const [machine, process] = settings.split(';') as [string, string];
    assert.equal(machine, join(dir, 'machine.json'));
    assert.notEqual(process, join(dir, 'process.json'));
    assert.equal(existsSync(process), false);
    assert.notEqual(flattened, join(dir, 'Generic TPU @BBL A1.json'));
    assert.equal(existsSync(flattened), false);
  });

  const refusedBeforeSlicing = (dir: string, material: object, pattern: RegExp) => {
    profiles(dir, { 'Generic TPU @BBL A1.json': material, 'machine.json': {}, 'process.json': {} });
    let called = false;
    assert.throws(
      () =>
        sliceModelWithProfile(
          { inputPath: join(dir, 'foot.stl'), outputPath: join(dir, 'foot.gcode.3mf'), profileName: 'TPU' },
          [
            {
              name: 'TPU',
              machineProfile: join(dir, 'machine.json'),
              processProfile: join(dir, 'process.json'),
              plateType: 'Textured PEI Plate',
              materialProfile: join(dir, 'Generic TPU @BBL A1.json'),
            },
          ],
          () => {
            called = true;
            return '';
          },
        ),
      pattern,
    );
    assert.equal(called, false);
  };

  it('an inherits name that leaves the profile folder is refused, and nothing is sliced', () => {
    const outer = makeDir();
    const dir = join(outer, 'profiles');
    mkdirSync(dir);
    writeFileSync(join(outer, 'evil.json'), JSON.stringify({ nozzle_temperature: ['300'] }));
    for (const inherits of ['../evil', 'sub/evil', 'sub\\evil', '..'])
      refusedBeforeSlicing(dir, { inherits }, /inherits .* is not a profile name/);
  });

  it('an inherits cycle is an error, and nothing is sliced', () => {
    const dir = makeDir();
    profiles(dir, { 'a.json': { inherits: 'b' }, 'b.json': { inherits: 'a' } });
    refusedBeforeSlicing(dir, { inherits: 'a' }, /inherits itself/);
  });

  it('a missing parent is an error naming it, and nothing is sliced', () => {
    const dir = makeDir();
    profiles(dir, {
      'Generic TPU @BBL A1.json': { inherits: 'fdm_filament_tpu' },
      'machine.json': {},
      'process.json': {},
    });
    let called = false;
    assert.throws(
      () =>
        sliceModelWithProfile(
          { inputPath: join(dir, 'foot.stl'), outputPath: join(dir, 'foot.gcode.3mf'), profileName: 'TPU' },
          [
            {
              name: 'TPU',
              machineProfile: join(dir, 'machine.json'),
              processProfile: join(dir, 'process.json'),
              plateType: 'Textured PEI Plate',
              materialProfile: join(dir, 'Generic TPU @BBL A1.json'),
            },
          ],
          () => {
            called = true;
            return '';
          },
        ),
      /fdm_filament_tpu\.json/,
    );
    assert.equal(called, false);
  });

  // B-489: the A1 machine preset takes its start and end gcode from `include` templates, not from its parents; a
  // flattened copy without them slices the generic fdm_machine_common start gcode, and the A1 cancels the print.
  const machineSlice = (dir: string): Record<string, unknown> => {
    const inputPath = join(dir, 'foot.stl');
    const outputPath = join(dir, 'foot.gcode.3mf');
    writeFileSync(inputPath, 'solid foot\nendsolid foot\n', 'utf8');
    profiles(dir, { 'material.json': {}, 'process.json': {} });
    let machine: Record<string, unknown> = {};
    sliceModelWithProfile(
      { inputPath, outputPath, profileName: 'TPU' },
      [
        {
          name: 'TPU',
          machineProfile: join(dir, 'Bambu Lab A1 0.4 nozzle.json'),
          processProfile: join(dir, 'process.json'),
          plateType: 'Textured PEI Plate',
          materialProfile: join(dir, 'material.json'),
        },
      ],
      (_bin, args) => {
        const settings = args[args.indexOf('--load-settings') + 1]!;
        machine = JSON.parse(readFileSync(settings.split(';')[0]!, 'utf8')) as Record<string, unknown>;
        writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
        return '';
      },
    );
    return machine;
  };

  it('B-489: the start and end gcode come from the include templates, over the parents, and include is dropped', () => {
    const dir = makeDir();
    profiles(dir, {
      'fdm_machine_common.json': {
        machine_start_gcode: 'G0 Z20 F9000\nG28',
        machine_end_gcode: 'M400',
        gcode_flavor: 'marlin',
      },
      'fdm_bbl_3dp_001_common.json': { inherits: 'fdm_machine_common', machine_end_gcode: 'G1 X65 Y245' },
      'Bambu Lab A1 0.4 nozzle template machine_start_gcode.json': {
        name: 'Bambu Lab A1 0.4 nozzle template machine_start_gcode',
        instantiation: 'false',
        machine_start_gcode: ';===== machine: A1 =====\nG392 S0',
      },
      'Bambu Lab A1 0.4 nozzle template machine_end_gcode.json': {
        name: 'Bambu Lab A1 0.4 nozzle template machine_end_gcode',
        instantiation: 'false',
        machine_end_gcode: ';===== A1 end =====',
      },
      'Bambu Lab A1 0.4 nozzle.json': {
        name: 'Bambu Lab A1 0.4 nozzle',
        instantiation: 'true',
        inherits: 'fdm_bbl_3dp_001_common',
        include: [
          'Bambu Lab A1 0.4 nozzle template machine_start_gcode',
          'Bambu Lab A1 0.4 nozzle template machine_end_gcode',
        ],
        printer_model: 'Bambu Lab A1',
      },
    });
    assert.deepEqual(machineSlice(dir), {
      machine_start_gcode: ';===== machine: A1 =====\nG392 S0',
      machine_end_gcode: ';===== A1 end =====',
      gcode_flavor: 'marlin',
      name: 'Bambu Lab A1 0.4 nozzle',
      instantiation: 'true',
      printer_model: 'Bambu Lab A1',
    });
  });

  it('B-489: a missing include template is an error naming it, and nothing is sliced', () => {
    const dir = makeDir();
    profiles(dir, {
      'Bambu Lab A1 0.4 nozzle.json': {
        name: 'Bambu Lab A1 0.4 nozzle',
        include: ['Bambu Lab A1 0.4 nozzle template machine_start_gcode'],
        machine_start_gcode: 'G0 Z20 F9000\nG28',
      },
    });
    assert.throws(() => machineSlice(dir), /Bambu Lab A1 0\.4 nozzle template machine_start_gcode\.json/);
  });

  it('B-489: an include name that leaves the profile folder is refused, and nothing is sliced', () => {
    const outer = makeDir();
    const dir = join(outer, 'profiles');
    mkdirSync(dir);
    writeFileSync(join(outer, 'evil.json'), JSON.stringify({ nozzle_temperature: ['300'] }));
    for (const include of ['../evil', 'sub/evil', 'sub\\evil', '..', ['../evil']])
      refusedBeforeSlicing(dir, { include }, /includes .* is not a profile name/);
  });

  it("B-489: the profile's own key wins over an include template's", () => {
    const dir = makeDir();
    profiles(dir, {
      'A1 start.json': { name: 'A1 start', machine_start_gcode: ';===== machine: A1 =====\nG392 S0' },
      'A1 end.json': { name: 'A1 end', machine_end_gcode: ';===== template end =====' },
      'Bambu Lab A1 0.4 nozzle.json': {
        name: 'Bambu Lab A1 0.4 nozzle',
        include: ['A1 start', 'A1 end'],
        machine_end_gcode: ';===== own end =====',
        printer_model: 'Bambu Lab A1',
      },
    });
    const machine = machineSlice(dir);
    assert.equal(machine.machine_end_gcode, ';===== own end =====');
    assert.equal(machine.machine_start_gcode, ';===== machine: A1 =====\nG392 S0');
  });

  it("B-489: an A1 machine profile without the A1's own start gcode is refused, naming the fix, and nothing is sliced", () => {
    // Tabgha's hand-flattened copies (2026-12-17) have neither inherits nor include, and carry fdm_machine_common's.
    for (const start of [{ machine_start_gcode: 'G0 Z20 F9000\nG92 E0; G1 E-10 F1200\nG28' }, {}]) {
      const dir = makeDir();
      profiles(dir, {
        'Bambu Lab A1 0.4 nozzle.json': { name: 'Bambu Lab A1 0.4 nozzle', printer_model: 'Bambu Lab A1', ...start },
      });
      assert.throws(
        () => machineSlice(dir),
        /not the A1's own start gcode.*point slicer-profiles\.json at Bambu Studio's profile folder/s,
      );
    }
    // Only the A1 is checked: NERV prints on no other model, and other start gcodes carry other markers.
    const other = makeDir();
    profiles(other, {
      'Bambu Lab A1 0.4 nozzle.json': { printer_model: 'Bambu Lab X1 Carbon', machine_start_gcode: 'G28' },
    });
    assert.equal(machineSlice(other).machine_start_gcode, 'G28');
  });

  it('B-489: a machine profile with no printer_model is refused, so it cannot skip the A1 check, and nothing is sliced', () => {
    // NERV sends prints only to the A1: a copy that lost printer_model is not trusted to be for another printer.
    const dir = makeDir();
    profiles(dir, {
      'Bambu Lab A1 0.4 nozzle.json': { name: 'Bambu Lab A1 0.4 nozzle', machine_start_gcode: 'G0 Z20 F9000\nG28' },
    });
    assert.throws(
      () => machineSlice(dir),
      /names no printer_model.*point slicer-profiles\.json at Bambu Studio's profile folder/s,
    );
  });

  // B-517: Bambu Studio's own presets are Windows-authored and can carry a UTF-8 BOM; it must not make a preset unreadable.
  it('B-517: a machine preset written with a UTF-8 BOM flattens to the same merged preset as the BOM-less file', () => {
    const dir = makeDir();
    // Both the preset and its parent carry a leading BOM, as a Windows-authored Bambu Studio preset does.
    writeFileSync(join(dir, 'fdm_machine_common.json'), '\uFEFF' + JSON.stringify({ gcode_flavor: 'marlin' }), 'utf8');
    writeFileSync(
      join(dir, 'Bambu Lab A1 0.4 nozzle.json'),
      '\uFEFF' +
        JSON.stringify({
          name: 'Bambu Lab A1 0.4 nozzle',
          inherits: 'fdm_machine_common',
          printer_model: 'Bambu Lab A1',
          machine_start_gcode: ';===== machine: A1 =====\nG392 S0',
          machine_end_gcode: ';===== A1 end =====',
        }),
      'utf8',
    );
    assert.deepEqual(machineSlice(dir), {
      gcode_flavor: 'marlin',
      name: 'Bambu Lab A1 0.4 nozzle',
      printer_model: 'Bambu Lab A1',
      machine_start_gcode: ';===== machine: A1 =====\nG392 S0',
      machine_end_gcode: ';===== A1 end =====',
    });
  });

  it('B-517: the A1 start-gcode check reads a BOM-prefixed preset without refusing it as unreadable', () => {
    // A valid A1 preset with no inherits/include is passed as it is, so refuseForeignStartGcode reads the BOM file itself.
    const dir = makeDir();
    profiles(dir, { 'material.json': {}, 'process.json': {} });
    const inputPath = join(dir, 'foot.stl');
    const outputPath = join(dir, 'foot.gcode.3mf');
    writeFileSync(inputPath, 'solid foot\nendsolid foot\n', 'utf8');
    writeFileSync(
      join(dir, 'Bambu Lab A1 0.4 nozzle.json'),
      '\uFEFF' +
        JSON.stringify({
          name: 'Bambu Lab A1 0.4 nozzle',
          printer_model: 'Bambu Lab A1',
          machine_start_gcode: ';===== machine: A1 =====\nG392 S0',
          machine_end_gcode: ';===== A1 end =====',
        }),
      'utf8',
    );
    assert.doesNotThrow(() =>
      sliceModelWithProfile(
        { inputPath, outputPath, profileName: 'TPU' },
        [
          {
            name: 'TPU',
            machineProfile: join(dir, 'Bambu Lab A1 0.4 nozzle.json'),
            processProfile: join(dir, 'process.json'),
            plateType: 'Textured PEI Plate',
            materialProfile: join(dir, 'material.json'),
          },
        ],
        () => {
          writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
          return '';
        },
      ),
    );
  });
});

describe('F-087-T03 hand off to Bambu Connect with the owner checklist', () => {
  it("requires the owner's approval (Blue), opens Bambu Connect import link, returns owner checklist, and never says print started", () => {
    const dir = makeDir();
    const gcodePath = join(dir, 'bracket.gcode.3mf');
    writeFileSync(gcodePath, 'PK_MOCK_3MF', 'utf8');

    const store = new Store(join(dir, 'nerv.db'));
    let launchedUrl = '';
    store.bambuLauncher = (url) => {
      launchedUrl = url;
      return { opened: true };
    };

    const sortie = store.ledger.openSortie('owner', 'Print bracket in PLA', 'trusted');
    const proposal = store.runAction(sortie, {
      tool: 'bambu.handoff',
      stage: 'production',
      args: {
        gcode3mfPath: gcodePath,
        profileName: 'PLA-Basic',
        printTimeText: '1h 24m 10s',
        filamentGrams: 34.5,
        printerName: 'Bambu A1',
        plateType: 'Textured PEI',
        nozzleSize: '0.4mm',
        amsMapping: 'Slot 1 (PLA Basic)',
      },
    });
    assert.equal(proposal.outcome, 'approval');
    // Owner decision 2026-11-24 (F-121): the hand-off is Blue, always the owner's card (was Orange in F-087-T03).
    assert.equal(proposal.pattern, 'blue');
    assert.equal(launchedUrl, '');

    const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
    assert.equal(decided.decision, 'approve');
    const handoff = decided.result as BambuHandoffResult;
    assert.equal(handoff.status, 'handed-off');
    assert.equal(handoff.opened, true);
    assert.equal(handoff.printStarted, false);
    assert.match(launchedUrl, /^bambu-connect:\/\/import-file\?path=/);
    assert.equal(handoff.importLink, launchedUrl);
    assert.ok(handoff.checklist.some((item) => /Bambu A1/.test(item)));
    assert.ok(handoff.checklist.some((item) => /Textured PEI/.test(item)));
    assert.ok(handoff.checklist.some((item) => /0\.4mm/.test(item)));
    assert.ok(handoff.checklist.some((item) => /Slot 1 \(PLA Basic\)/.test(item)));
    assert.ok(handoff.checklist.some((item) => /Clear plate/i.test(item)));
    assert.ok(handoff.checklist.some((item) => /first layer/i.test(item)));
    assert.match(handoff.message, /has not started/i);
    store.close();
  });

  it('stages the import link when no desktop session is active without pretending Bambu Connect opened', () => {
    const dir = makeDir();
    const gcodePath = join(dir, 'bracket.gcode.3mf');
    writeFileSync(gcodePath, 'PK_MOCK_3MF', 'utf8');

    const result = handOffToBambuConnect({ gcode3mfPath: gcodePath, profileName: 'PLA-Basic' }, () => ({
      opened: false,
      reason: 'no-active-desktop-session',
    }));
    assert.equal(result.status, 'staged-waiting-login');
    assert.equal(result.opened, false);
    assert.equal(result.printStarted, false);
    assert.equal(result.reason, 'no-active-desktop-session');
    assert.match(result.importLink, /^bambu-connect:\/\/import-file\?path=/);
    assert.match(result.message, /waiting for an active desktop login/i);
  });
});

describe('F-121-T02: no test opens the real Bambu Connect', () => {
  it('the default launcher refuses under the test runner, so a test must inject a bambuLauncher', () => {
    const dir = makeDir();
    const gcodePath = join(dir, 'bracket.gcode.3mf');
    writeFileSync(gcodePath, 'PK_MOCK_3MF', 'utf8');
    // Should the guard be missing, these fakes (first on PATH) record the call instead of opening an app.
    const bin = makeDir();
    const called = join(dir, 'opener-called');
    for (const name of ['open', 'xdg-open']) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" > '${called}'\n`, { mode: 0o755 });
    }
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ''}`;
    try {
      assert.throws(
        () => handOffToBambuConnect({ gcode3mfPath: gcodePath, profileName: 'PLA-Basic' }),
        /must inject a bambuLauncher/,
      );
    } finally {
      process.env.PATH = path;
    }
    assert.equal(existsSync(called), false, 'no opener ran');
  });
});

describe('F-121-T07: Bambu Studio slices with a process preset and is found without PATH', () => {
  it('an entry without processProfile still loads, and its slice stops naming the missing processProfile', () => {
    const dir = makeDir();
    const old = { name: 'Old TPU', machineProfile: 'C:/m.json', materialProfile: 'C:/tpu.json' };
    writeFileSync(join(dir, 'slicer-profiles.json'), JSON.stringify([old, ALLOWLIST[0]]));
    assert.deepEqual(readSlicerProfiles(dir), [old, ALLOWLIST[0]]);
    let called = false;
    assert.throws(
      () =>
        sliceModelWithProfile(
          { inputPath: join(dir, 'a.stl'), outputPath: join(dir, 'a.gcode.3mf'), profileName: 'Old TPU' },
          [old],
          () => {
            called = true;
            return '';
          },
        ),
      /Slicer profile "Old TPU" has no processProfile .*slicer-profiles\.json/,
    );
    assert.equal(called, false);
  });

  it('processProfile is checked like the other profile paths', () => {
    const dir = makeDir();
    for (const processProfile of ['', '  ', 3, null]) {
      writeFileSync(
        join(dir, 'slicer-profiles.json'),
        JSON.stringify([{ name: 'X', machineProfile: 'm.json', materialProfile: 'f.json', processProfile }]),
      );
      assert.throws(() => readSlicerProfiles(dir), /processProfile/);
    }
  });

  it('B-517: a slicer-profiles.json written with a UTF-8 BOM parses to the same profiles as the BOM-less file', () => {
    const dir = makeDir();
    // A Windows-authored profiles file can start with a UTF-8 BOM; it must load like the BOM-less file.
    writeFileSync(join(dir, 'slicer-profiles.json'), '\uFEFF' + JSON.stringify(ALLOWLIST), 'utf8');
    assert.deepEqual(readSlicerProfiles(dir), ALLOWLIST);
  });

  it('the slicer is prints.slicerBin, else bambu-studio on PATH, else the platform default install', () => {
    const none = () => false;
    assert.equal(resolveSlicerBin('D:/Apps/bambu-studio.exe', 'win32', '', none), 'D:/Apps/bambu-studio.exe');
    assert.equal(
      resolveSlicerBin(undefined, 'win32', 'C:\\Tools', none),
      'C:\\Program Files\\Bambu Studio\\bambu-studio.exe',
    );
    assert.equal(
      resolveSlicerBin(undefined, 'darwin', '/usr/bin', none),
      '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio',
    );
    assert.equal(resolveSlicerBin(undefined, 'linux', '/usr/bin', none), 'bambu-studio');
    const onPath = (file: string) => file === '/opt/bambu/bambu-studio' || file === 'D:\\Bambu\\bambu-studio.exe';
    assert.equal(resolveSlicerBin(undefined, 'darwin', '/usr/bin:/opt/bambu', onPath), 'bambu-studio');
    assert.equal(resolveSlicerBin(undefined, 'linux', '/usr/bin:/opt/bambu', onPath), 'bambu-studio');
    assert.equal(resolveSlicerBin(undefined, 'win32', 'C:\\Windows;D:\\Bambu', onPath), 'bambu-studio');
  });
});

describe('a turned part is printed whole', () => {
  // The owner's TPU case, 2026-12-26: 13.6 mm tall, sliced as 34 layers of 0.2 mm. Bambu Studio turns a part about its
  // centre and leaves it half under the bed; that half, with the rim that joins both ends, was not printed.
  const stl =
    'solid p\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 40 0 0\nvertex 0 20 13.6\nendloop\nendfacet\nendsolid p\n';
  const slice = (rotation: SliceRotation | undefined, printed: string) => {
    const dir = makeDir();
    const inputPath = join(dir, 'case.stl');
    const outputPath = join(dir, 'case.gcode.3mf');
    writeFileSync(inputPath, stl);
    let args: string[] = [];
    const run = () =>
      sliceModelWithProfile(
        { inputPath, outputPath, profileName: 'PLA-Basic', ...(rotation ? { rotation } : {}) },
        ALLOWLIST,
        (_bin, given) => {
          args = given;
          writeFileSync(outputPath, storedZip({ 'Metadata/plate_1.gcode': printed }));
          return '';
        },
      );
    return { run, args: () => args, outputPath };
  };
  const gcode = (z: string) =>
    `; HEADER_BLOCK_START\n; total layer number: 34\n; max_z_height: ${z}\n; HEADER_BLOCK_END\nG28\n`;

  it('the slicer is told to lift it onto the bed', () => {
    const turned = slice({ rotateX: 180 }, gcode('13.60'));
    turned.run();
    const at = turned.args().indexOf('--rotate-x');
    assert.deepEqual(turned.args().slice(at, at + 3), ['--rotate-x', '180', '--ensure-on-bed']);
  });

  it('a slice shorter than the part is refused and its file removed, for every way it lies', () => {
    for (const [rotation, whole, half] of [
      [{ rotateX: 180 }, '13.60', '6.80'],
      [undefined, '13.60', '6.80'],
      [{ rotateX: 90 }, '20.00', '10.00'],
      [{ rotateY: -90 }, '40.00', '20.00'],
    ] as const) {
      slice(rotation, gcode(whole)).run();
      const cut = slice(rotation, gcode(half));
      assert.throws(cut.run, new RegExp(`only ${Number(half)} mm of the part's ${Number(whole)} mm`));
      assert.equal(existsSync(cut.outputPath), false);
    }
  });

  it('the last layer may end a little under the top, and a file without a height is not judged', () => {
    slice({ rotateX: 180 }, gcode('13.40')).run();
    slice({ rotateX: 180 }, 'G28\n').run();
  });
});

describe('F-121-T06 several models on one plate', () => {
  it('loads every copy and lets Bambu Studio orient and arrange them', () => {
    const dir = makeDir();
    const a = join(dir, 'foot-left.stl');
    const b = join(dir, 'foot-right.stl');
    const outputPath = join(dir, 'plate.gcode.3mf');
    let args: string[] = [];
    sliceModelWithProfile(
      { inputPath: a, plate: [a, a, b, b], outputPath, profileName: 'PLA-Basic', slicerBin: 'bambu-studio' },
      ALLOWLIST,
      (_bin, given) => {
        args = given;
        writeFileSync(outputPath, 'PK_MOCK_3MF', 'utf8');
        return '';
      },
    );
    assert.deepEqual(args.slice(args.indexOf('--orient'), args.indexOf('--orient') + 4), [
      '--orient',
      '1',
      '--arrange',
      '1',
    ]);
    assert.deepEqual(args.slice(-4), [a, a, b, b]);
    assert.equal(args.includes('--rotate-x'), false);
  });
});

describe('B-494: the slicer runs in the job folder, never in the service checkout', () => {
  // Bambu Studio's CLI writes result.json into its working directory; run in the service's checkout it left an
  // untracked file there and the next lifecycle update refused ("The source checkout must be clean").
  const fakeSlicer = (dir: string): string => {
    const bin = join(dir, 'fake-slicer.sh');
    writeFileSync(
      bin,
      '#!/bin/sh\necho \'{"return_code":0}\' > result.json\nwhile [ "$1" != "--export-3mf" ]; do shift; done\npwd > "$2"\n',
    );
    chmodSync(bin, 0o755);
    return bin;
  };

  for (const mode of ['sync', 'async'] as const) {
    it(
      `${mode}: result.json lands in a per-job folder that is removed afterwards`,
      { skip: process.platform === 'win32' },
      async () => {
        const dir = makeDir();
        const serviceCwd = makeDir();
        const inputPath = join(dir, 'bracket.stl');
        const outputPath = join(dir, 'bracket.gcode.3mf');
        writeFileSync(inputPath, 'solid bracket\nendsolid bracket\n', 'utf8');
        const request = { inputPath, outputPath, profileName: 'PLA-Basic', slicerBin: fakeSlicer(dir) };
        const before = process.cwd();
        process.chdir(serviceCwd);
        try {
          if (mode === 'sync') sliceModelWithProfile(request, ALLOWLIST);
          else await sliceModelWithProfileAsync(request, ALLOWLIST);
        } finally {
          process.chdir(before);
        }
        assert.equal(existsSync(join(serviceCwd, 'result.json')), false, 'nothing written into the service cwd');
        const jobCwd = readFileSync(outputPath, 'utf8').trim();
        assert.ok(![serviceCwd, realpathSync.native(serviceCwd)].includes(jobCwd), `slicer ran in ${jobCwd}`);
        assert.equal(existsSync(jobCwd), false, 'the job folder and its result.json are removed');
      },
    );
  }

  it(
    "relative model, output and slicer paths still mean the caller's cwd",
    { skip: process.platform === 'win32' },
    () => {
      const dir = makeDir();
      fakeSlicer(dir);
      writeFileSync(join(dir, 'bracket.stl'), 'solid bracket\nendsolid bracket\n', 'utf8');
      const before = process.cwd();
      process.chdir(dir);
      try {
        const result = sliceModelWithProfile(
          {
            inputPath: 'bracket.stl',
            outputPath: 'bracket.gcode.3mf',
            profileName: 'PLA-Basic',
            slicerBin: './fake-slicer.sh',
          },
          ALLOWLIST,
        );
        assert.equal(result.command.at(-1), join(process.cwd(), 'bracket.stl'));
      } finally {
        process.chdir(before);
      }
      assert.equal(existsSync(join(dir, 'bracket.gcode.3mf')), true);
    },
  );
});
