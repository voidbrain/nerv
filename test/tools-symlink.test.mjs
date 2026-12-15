// @ts-check
// B-411-T01: a tool started through a symlinked path (macOS /var -> /private/var, or a checkout under a link) must
// still run. Node resolves import.meta.url to the real path, so a "started as a script" check that compares it with an
// unresolved process.argv[1] is false there: the tool exits 0 and does nothing. Every NERV-owned script with a
// main-module guard (tools/*.mjs and evals/*.mjs, less the tools .harness.json lists as copied, which Harness tests) is
// found by rule, so a new one is covered. A preload blocks writes, child processes and fetch, so no tool changes
// anything: a tool that runs prints, fails or names the blocked call; one that does not run exits 0 with no output.
// Review of #1751: the guard is the template's form (realpath on both sides in a try, false on error), so importing a
// tool while argv[1] names a path that does not resolve neither throws nor runs it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, it } from 'node:test';

const root = resolve('.');
const copied = new Set(Object.keys(JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).copied ?? {}));
const guarded = (dir) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith('.mjs') && !copied.has(`${dir}/${f}`))
    .filter((f) =>
      readFileSync(join(root, dir, f), 'utf8')
        .split('\n')
        .some((l) => l.includes('process.argv[1]') && l.includes('import.meta.url')),
    )
    .map((f) => `${dir}/${f}`);
const tools = [...guarded('tools'), ...guarded('evals')];

const PRELOAD = `import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const block = (what) => () => { process.stdout.write('probe: ' + what + ' blocked\\n'); throw Error('probe: ' + what + ' blocked'); };
const writes = ['writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'mkdirSync', 'copyFileSync', 'symlinkSync'];
for (const n of writes) fs[n] = block(n);
for (const n of ['writeFile', 'appendFile', 'rename', 'rm', 'unlink', 'mkdir', 'copyFile']) fs.promises[n] = block(n);
for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) cp[n] = block(n);
globalThis.fetch = block('fetch');
syncBuiltinESMExports();
`;

describe(
  'B-411: NERV-owned tools run when started through a symlinked path',
  { skip: process.platform === 'win32' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b411-'));
    const link = join(dir, 'checkout');
    symlinkSync(root, link, 'dir');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, PRELOAD);
    after(() => rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env };
    delete env.NERV_VERIFY_GROUPS;
    delete env.NERV_VERIFY_PATHS;
    const node = (args) =>
      spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, ...args], {
        cwd: link,
        env,
        encoding: 'utf8',
        input: '',
        timeout: 30000,
      });

    it('the guarded tools are found by rule', () => {
      for (const t of ['tools/install-deps.mjs', 'tools/gauntlet-adapter.mjs', 'evals/speed-benchmark.mjs'])
        assert.ok(tools.includes(t), `${t} is found`);
      assert.ok(!tools.includes('tools/work-items.mjs'), 'copied tools are left to Harness');
    });

    for (const tool of tools) {
      it(`${tool} runs through the link`, () => {
        const r = node([join(link, tool), '--help']);
        const ran = r.status !== 0 || (r.stdout + r.stderr).trim() !== '';
        assert.ok(ran, `${tool} exited 0 with no output: its main block did not run through ${link}`);
      });

      it(`${tool} imported while argv[1] does not resolve: no error, nothing runs`, () => {
        const url = pathToFileURL(join(root, tool)).href;
        const r = node(['--input-type=module', '-e', `await import(${JSON.stringify(url)})`, join(dir, 'missing.mjs')]);
        assert.equal(r.status, 0, r.stderr);
        assert.equal((r.stdout + r.stderr).trim(), '', `${tool} ran or printed when only imported`);
      });
    }
  },
);
