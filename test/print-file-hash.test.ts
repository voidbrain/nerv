import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute } from '../src/executors.ts';
import type { PrintPartReply } from '../src/print-job.ts';
import { Store } from '../src/store.ts';
import { cubeStl } from './fixtures/print-meshes.ts';

// B-497-T04: a plate this base slices itself names the hash of its file too, not only one another base sliced.
test('B-497-T04: a plate sliced on this base carries the SHA-256 of the sliced file in lanPrint', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-print-hash-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  store.slicerExec = (_bin, args) => {
    writeFileSync(args[args.indexOf('--export-3mf') + 1]!, 'PK-sliced');
    return 'estimated printing time: 42m\ntotal filament used [g] = 7.5\n';
  };
  try {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        base: { id: 'NERV-02', name: 'Printer' },
        prints: { printer: { host: '192.168.1.50', serial: 'TESTSERIAL0001', ca: '/invented/printer.cer' } },
      }),
    );
    writeFileSync(
      join(home, 'slicer-profiles.json'),
      JSON.stringify([
        {
          name: 'Test TPU 0.4',
          machineProfile: 'm.json',
          materialProfile: 'tpu.json',
          processProfile: 'p.json',
          plateType: 'Textured PEI Plate',
        },
      ]),
    );
    mkdirSync(join(home, 'prints', 'misc'), { recursive: true });
    writeFileSync(join(home, 'prints', 'misc', 'clip.stl'), cubeStl('clip'));
    const reply = execute(store, 'fleet.print', { phrase: 'print clip from misc' }) as PrintPartReply;
    assert.ok(reply.lanPrint, reply.reply);
    assert.equal(
      (reply.lanPrint as { fileSha256?: string }).fileSha256,
      createHash('sha256').update('PK-sliced').digest('hex'),
    );
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
