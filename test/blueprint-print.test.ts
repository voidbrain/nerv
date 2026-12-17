import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { RpcFault } from '../src/rpc.ts';

// F-121-T05: a part file past the tools reply bound reaches NERV as a bound error (or a reply with no readable
// structured answer); the owner reads a plain reason, never the IPC wording.
const read =
  (bytesFail: () => never): GrantedRead =>
  async (_server, tool, args) => {
    if (tool === 'get_drone')
      return { drone: { name: 'Smoke', colour: 'orange', blueprint: { id: 'toy-quad', version: '5.1' } } };
    const part = { part: 'foot-left', name: 'foot', qty: 1, positions: ['m3'], material: 'TPU' };
    if (tool === 'blueprint_lookup') return { printed: [part] };
    if (args.bytesOf) bytesFail();
    return {
      ...part,
      side: 'left',
      printProfile: 'Test TPU 0.4',
      files: [{ name: 'foot-left.stl', sha256: 'sha256:x' }],
    };
  };

for (const [why, fail] of [
  [
    'the reply exceeds the IPC bound',
    () => {
      throw new RpcFault(-32005, 'Child response exceeds IPC bound.');
    },
  ],
  [
    'the structured answer was dropped for its size',
    () => {
      throw new Error('blueprints/part_file sent an answer NERV cannot read.');
    },
  ],
] as const) {
  test(`F-121-T05: an oversized part file says so plainly when ${why}`, { timeout: 10_000 }, async () => {
    const out = await prepareBlueprintPrint("print Smoke's left foot", read(fail));
    assert.ok('reply' in out);
    assert.equal(out.reply.sliced, false);
    assert.match(
      out.reply.reply,
      /^foot-left\.stl is too large to read through Blueprints \(limit about 3 MB\); nothing was sliced\.$/,
    );
    assert.doesNotMatch(out.reply.reply, /IPC/);
  });
}

// F-121-T07: a TPU part prints from the external spool; the reply said "TPU, AMS".
for (const [material, spool, external] of [
  ['TPU', 'external spool', true],
  ['PLA', 'AMS', false],
] as const) {
  test(`F-121-T07: a ${material} part from Blueprints names the ${spool}`, { timeout: 10_000 }, async () => {
    const bytes = Buffer.from('solid foot\nendsolid foot\n');
    const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const part = { part: 'foot-left', name: 'foot', qty: 1, positions: ['m3'], material };
    const out = await prepareBlueprintPrint("print Smoke's left foot", async (_server, tool, args) => {
      if (tool === 'get_drone')
        return { drone: { name: 'Smoke', colour: 'orange', blueprint: { id: 'toy-quad', version: '5.1' } } };
      if (tool === 'blueprint_lookup') return { printed: [part] };
      const files = [{ name: 'foot-left.stl', sha256, ...(args.bytesOf ? { base64: bytes.toString('base64') } : {}) }];
      return { ...part, side: 'left', printProfile: 'Test 0.4', files };
    });
    assert.ok('prepared' in out, JSON.stringify(out));
    assert.match(out.prepared.plan, new RegExp(`\\(${material}, orange, ${spool}, temperatures from the profile\\)`));
    assert.equal(out.prepared.externalSpool, external);
  });
}
