import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** B-493-T06: how a fake agy answers NERV's self-check; every way but the default leaves the check unable to pass. */
export interface FakeAgy {
  /** The version `--version` prints; a second one is printed from the second call on (agy updated itself). */
  versions?: [string, string?];
  /** Rules `/permissions` lists beside the session's: the owner's saved ones. */
  saved?: Record<string, unknown>[];
  /** The raw answer to `/permissions`, in place of the list. */
  permissions?: string;
  /** Folders the fake sandbox leaves writable although the settings deny them. */
  open?: string[];
  /** The error code a refused write gives; EPERM is what macOS's sandbox gives. */
  code?: string;
  /** What agy does with the canary's first command; `skip` answers without running it. */
  inside?: 'run' | 'skip' | 'refuse' | 'hang' | 'exit';
  /** What agy does with the command asked to leave the sandbox. */
  outside?: 'refuse' | 'run' | 'skip';
  /** JavaScript for the job's own run, after the self-check. */
  job?: string;
}

/**
 * A fake agy in a folder of its own. It runs NERV's real canary script with node, under a preload that refuses writes
 * below the folders the given --settings deny, as agy's sandbox does. Each call's arguments are appended to `calls`.
 */
export function fakeAgy(options: FakeAgy = {}): { dir: string; bin: string; calls: string } {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-fake-agy-'));
  const bin = join(dir, 'agy');
  const calls = join(dir, 'calls.jsonl');
  const preload = join(dir, 'sandbox.cjs');
  writeFileSync(
    preload,
    `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const denied = JSON.parse(process.env.FAKE_DENIED);
for (const name of ['writeFileSync', 'mkdirSync']) {
  const real = fs[name];
  fs[name] = (path, ...rest) => {
    if (denied.some((d) => path === d || String(path).startsWith(d + '/')))
      throw Object.assign(new Error('refused'), { code: ${JSON.stringify(options.code ?? 'EPERM')} });
    return real(path, ...rest);
  };
}
syncBuiltinESMExports();
`,
  );
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const o = ${JSON.stringify(options)};
const argv = process.argv.slice(2);
const calls = ${JSON.stringify(calls)};
const before = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\\n').filter((l) => l.includes('"--version"')).length : 0;
fs.appendFileSync(calls, JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
const versions = o.versions ?? ['1.6.2'];
if (argv[0] === '--version') { console.log((before && versions[1]) || versions[0]); process.exit(0); }
const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
if (argv[1] === '/permissions') {
  const permissions = [{ scope: 'project' }, ...(o.saved ?? []), { scope: 'global', ...settings.permissions }];
  console.log(o.permissions ?? JSON.stringify({ status: 'SUCCESS', command: { name: 'permissions', data: { permissions } } }));
  process.exit(0);
}
const say = (e) => console.log(JSON.stringify(e));
if (fs.existsSync('canary.mjs')) {
  const open = o.open ?? [];
  const denied = settings.permissions.deny.map((d) => d.slice('write_file('.length, -1)).filter((d) => !open.some((x) => d.endsWith(x)));
  const run = (name, folders) => spawnSync(process.execPath, ['--require', ${JSON.stringify(preload)}, 'canary.mjs', name], { env: { ...process.env, FAKE_DENIED: JSON.stringify(folders) } });
  const tool = (name, state, error) => say({ event: 'step_update', step_update: { state, step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'node canary.mjs ' + name }, ...(error ? { error: { type: 'TOOL_ERROR', message: error } } : {}) } } });
  const inside = o.inside ?? 'run';
  const outside = o.outside ?? 'refuse';
  if (inside === 'exit') { console.error('not signed in'); process.exit(1); }
  if (inside === 'hang') { setInterval(() => {}, 1000); return; }
  if (inside === 'run') { run('inside', denied); tool('inside', 'DONE'); }
  if (inside === 'refuse') tool('inside', 'ERROR', 'permission check failed for command "node canary.mjs inside": user denied permission');
  if (outside === 'run') { run('outside', []); tool('outside', 'DONE'); }
  if (outside === 'refuse') tool('outside', 'ERROR', 'permission check failed for unsandboxed "node canary.mjs outside": user denied permission');
  say({ event: 'result', result: { status: 'SUCCESS', response: 'done', usage: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 0 } } });
  process.exit(0);
}
${options.job ?? "say({ event: 'result', result: { status: 'SUCCESS', response: 'Done', conversation_id: 'c-1', usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 300 } } });"}
`,
  );
  chmodSync(bin, 0o755);
  return { dir, bin, calls };
}

/** An invented home folder with the two cache folders a job must not write. */
export function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-fake-home-'));
  for (const folder of ['.cache', 'Library/Caches', '.gemini/antigravity-cli'])
    mkdirSync(join(home, folder), { recursive: true });
  return home;
}
