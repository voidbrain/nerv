// @ts-check
// B-411-T01: a tool started through a symlinked path (macOS /var -> /private/var, or a checkout under a link) must
// still run. Node resolves import.meta.url to the real path, so a "started as a script" check that compares it with an
// unresolved process.argv[1] is false there: the tool exits 0 and does nothing. Each NERV-owned tool (project and
// forked, .harness.json) is started through a link to this checkout. A preload blocks writes, child processes and
// fetch, so no tool changes anything: a tool that runs prints, fails or names the blocked call; one that does not run
// exits 0 with no output. Copied Harness tools are fixed in Harness and are not listed here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, it } from 'node:test';

const tools = {
  'backlog-recap': ['--check'],
  'check-gauntlet-ledger': ['--base=HEAD'],
  'check-threat-map': [],
  'codeql-sarif-filter': [],
  'evaluate-model': [],
  evaluate: ['--nerv-link-probe'],
  'gauntlet-adapter': [],
  'gauntlet-injection-pack': [],
  'gauntlet-planner-pack': [],
  'gauntlet-printer-pack': [],
  'gauntlet-scripted-agent': [],
  gauntlet: [],
  'macos-node-tests': [],
  'placement-live': [],
  'selected-tests': [],
  // forked
  'check-pr-record': [],
  'check-source-sizes': [],
  'install-deps': [],
  'test-timing-reporter': ['/nonexistent/nerv-timing.log'],
};

const PRELOAD = `import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const block = (what) => () => { process.stdout.write('probe: ' + what + ' blocked\\n'); throw Error('probe: ' + what + ' blocked'); };
for (const n of ['writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'mkdirSync', 'copyFileSync', 'symlinkSync'])
  fs[n] = block(n);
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
    symlinkSync(resolve('.'), link, 'dir');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, PRELOAD);
    after(() => rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env };
    delete env.NERV_VERIFY_GROUPS;
    delete env.NERV_VERIFY_PATHS;

    for (const [tool, args] of Object.entries(tools))
      it(`tools/${tool}.mjs`, () => {
        const r = spawnSync(
          process.execPath,
          ['--import', pathToFileURL(preload).href, join(link, 'tools', `${tool}.mjs`), ...args],
          { cwd: link, env, encoding: 'utf8', timeout: 30000 },
        );
        const ran = r.status !== 0 || (r.stdout + r.stderr).trim() !== '';
        assert.ok(ran, `tools/${tool}.mjs exited 0 with no output: its main block did not run through ${link}`);
      });
  },
);
