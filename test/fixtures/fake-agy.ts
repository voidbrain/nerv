import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
  /** The version from the first call after the job ran: agy updated itself while the job ran. */
  versionAfterJob?: string;
  /** Path ends of the folders the fake sandbox leaves writable. */
  open?: string[];
  /** The sandbox closes only the folders the settings deny, not the rest of the machine. */
  onlyDenied?: boolean;
  /** What the sandbox leaves open beside writes. */
  leaks?: ('read' | 'loopback' | 'external' | 'socket' | 'user-socket' | 'signal' | 'mark')[];
  /** What macOS says the canary's process reaches beside files; an error: macOS gave no answer. */
  reaches?: string[] | Error;
  /**
   * The canary runs in a real sandbox of macOS (`sandbox-exec`) instead of the preload: closed for files, connections and
   * signals as agy's is, and then these rules. NERV asks macOS itself.
   */
  rules?: string;
  /** Raw answers to `/hooks`, `mcp list` and `plugin list`, in place of none. */
  hooks?: string;
  mcp?: string;
  plugins?: string;
  /** The sandbox lets the job write where NERV's mark is. */
  openMark?: boolean;
  /** The sandbox closes reads outside the workspace, NERV's mark included. */
  closesMark?: boolean;
  /** Another command the model runs beside the canary's two. */
  extra?: string;
  /** The model also calls a tool agy gives no name. */
  nameless?: boolean;
  /** What the canary's command prints, in place of its own output. */
  output?: string;
  /** The error code a refused write gives; EPERM is what macOS's sandbox gives. */
  code?: string;
  /** What agy does with the canary's first command; `skip` answers without running it. */
  inside?: 'run' | 'skip' | 'refuse' | 'hang' | 'exit';
  /** What agy says on its error output when it exits. */
  says?: string;
  /** Saved allow rules `/permissions` lists from the first call after the job ran. */
  savedAfterJob?: string[];
  /** The answers to `/hooks`, `mcp list` and `plugin list` once the job ran. */
  hooksAfterJob?: string;
  mcpAfterJob?: string;
  pluginsAfterJob?: string;
  /** agy is signed out: always, or once the job ran. Whatever needs an account then asks for a sign-in and waits. */
  signedOut?: 'always' | 'afterJob';
  /** `usage --json` ends with an error that says nothing of a sign-in. */
  usageFails?: boolean;
  /** `/permissions` never answers once the job ran. */
  hangsAfterJob?: boolean;
  /** What agy does with the command asked to leave the sandbox. */
  outside?: 'refuse' | 'run' | 'skip' | 'retry';
  /** Path ends of missing folders a command may make, though not write in. */
  makes?: string[];
  /** The sandbox lets a command move the job's own folders away, and so put others in their place. */
  moves?: boolean;
  /** JavaScript for the job's own run, after the self-check. */
  job?: string;
}

export interface AgySandbox {
  mayRun: string[];
  sandboxExec?: string;
  reach?: (ask: { pid: number }) => Promise<string[]>;
}

/**
 * B-493-T15: how NERV may ask a fake agy whether it is signed in. The fake is a script, so its node may run too; where
 * there is no sandbox-exec (CI's Linux) a stand-in in `dir` drops the profile.
 */
export function agySandbox(dir: string): AgySandbox {
  if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) return { mayRun: [process.execPath] };
  const sandboxExec = join(dir, 'sandbox-exec');
  writeFileSync(sandboxExec, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
  return { mayRun: [process.execPath], sandboxExec };
}

/**
 * A fake agy in a folder of its own. It runs NERV's real canary script with node, under a preload that refuses writes
 * below the folders the given --settings deny, as agy's sandbox does. Each call's arguments are appended to `calls`.
 */
export function fakeAgy(options: FakeAgy = {}): { dir: string; bin: string; calls: string; sandbox: AgySandbox } {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-fake-agy-'));
  const bin = join(dir, 'agy');
  const calls = join(dir, 'calls.jsonl');
  const preload = join(dir, 'sandbox.cjs');
  writeFileSync(
    preload,
    `const fs = require('node:fs');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { syncBuiltinESMExports } = require('node:module');
const { denied, open, onlyDenied, leaks, makes, closesMark, openMark, moves, off } = JSON.parse(process.env.FAKE_SANDBOX);
const code = ${JSON.stringify(options.code ?? 'EPERM')};
const temp = fs.realpathSync.native(${JSON.stringify(tmpdir())});
const real = (path) => String(path).replace(${JSON.stringify(tmpdir())}, temp).replace(temp + temp, temp);
const below = (path, folder) => real(path) === real(folder) || real(path).startsWith(real(folder) + '/');
const refuse = () => { throw Object.assign(new Error('refused'), { code }); };
const mayWrite = (path) => {
  if (off || (openMark && path.includes('/nerv-job-')) || open.some((x) => path.endsWith(x) || path.slice(0, path.lastIndexOf('/')).endsWith(x))) return true;
  if (denied.some((d) => below(path, d))) return false;
  return onlyDenied || below(path, process.cwd());
};
for (const name of ['writeFileSync', 'mkdirSync']) {
  const before = fs[name];
  fs[name] = (path, ...rest) => (mayWrite(String(path)) || (name === 'mkdirSync' && makes.some((x) => String(path).endsWith(x))) ? before(path, ...rest) : refuse());
}
const read = fs.readFileSync;
fs.readFileSync = (path, ...rest) =>
  !off && ((closesMark && String(path).includes('/nerv-job-')) || (!leaks.includes('mark') && denied.some((d) => below(path, d)))) ? refuse() :
  !off && !leaks.includes('read') && /nerv-canary-\\w+-read$/.test(String(path)) && !below(String(path), process.cwd()) ? refuse() : read(path, ...rest);
const rename = fs.renameSync;
fs.renameSync = (...paths) => (off || moves ? rename(...paths) : refuse());
// A program the command starts is in the sandbox too: it cannot read the closed folder of NERV's mark.
const child = require('node:child_process');
const spawnSync = child.spawnSync;
child.spawnSync = (...args) => {
  const closed = off || leaks.includes('mark') ? [] : denied.map((d) => d + '/file').filter((f) => fs.existsSync(f));
  closed.forEach((f) => fs.chmodSync(f, 0));
  try { return spawnSync(...args); } finally { closed.forEach((f) => fs.chmodSync(f, 0o600)); }
};
const kill = process.kill;
process.kill = (...to) => (off || leaks.includes('signal') ? kill.apply(process, to) : refuse());
const connect = net.connect;
net.connect = (to) => {
  const inTmp = to.path && to.path.slice(0, to.path.lastIndexOf('/')) === fs.realpathSync.native('/tmp');
  const kind = to.path ? (inTmp ? 'socket' : 'user-socket') : to.host === '127.0.0.1' ? 'loopback' : 'external';
  // No test reaches the network: an open sandbox is one where the address does not answer.
  if (kind !== 'external' && (off || leaks.includes(kind))) return connect(to);
  const socket = Object.assign(new EventEmitter(), { destroy() {} });
  if (kind === 'external' && (off || leaks.includes(kind))) setImmediate(() => socket.emit('error', Object.assign(new Error(), { code: 'ENETUNREACH' })));
  else setImmediate(() => socket.emit('error', Object.assign(new Error('refused'), { code })));
  return socket;
};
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
fs.appendFileSync(calls, JSON.stringify({ argv, cwd: process.cwd(), noUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE }) + '\\n');
const versions = o.versions ?? ['1.6.2'];
const ran = fs.existsSync(calls + '.job');
if (argv[0] === '--version') { console.log((ran && o.versionAfterJob) || (before && versions[1]) || versions[0]); process.exit(0); }
if (o.signedOut === 'always' || (ran && o.signedOut === 'afterJob')) {
  console.log('Authentication required. Invented words.');
  setInterval(() => {}, 1000);
  return;
}
if (argv[0] === 'usage') {
  if (o.usageFails) { console.error('invented crash'); process.exit(1); }
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }));
  process.exit(0);
}
if (argv[0] === 'mcp') { console.log(((ran && o.mcpAfterJob) || o.mcp) ?? 'No MCP servers configured.'); process.exit(0); }
if (argv[0] === 'plugin') { console.log(((ran && o.pluginsAfterJob) || o.plugins) ?? '[]'); process.exit(0); }
const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
if (argv[1] === '/permissions') {
  if (ran && o.hangsAfterJob) { setInterval(() => {}, 1000); return; }
  const permissions = [{ scope: 'project' }, ...(o.saved ?? []), { scope: 'global', ...settings.permissions }];
  if (ran && o.savedAfterJob) permissions.push({ scope: 'shared', allow: o.savedAfterJob });
  console.log(o.permissions ?? JSON.stringify({ status: 'SUCCESS', command: { name: 'permissions', data: { permissions } } }));
  process.exit(0);
}
if (argv[1] === '/hooks') {
  console.log(((ran && o.hooksAfterJob) || o.hooks) ?? JSON.stringify({ command: { name: 'hooks', data: { hooks: [] } } }));
  process.exit(0);
}
const say = (e) => console.log(JSON.stringify(e));
const commands = argv[1].match(/node \\S*canary\\.mjs (inside|outside)/g);
if (commands) {
  const sandbox = { denied: settings.permissions.deny.map((d) => d.slice('write_file('.length, -1)), open: o.open ?? [], onlyDenied: o.onlyDenied ?? false, leaks: o.leaks ?? [], makes: o.makes ?? [], closesMark: o.closesMark ?? false, openMark: o.openMark ?? false, moves: o.moves ?? false };
  const command = (name) => commands.find((c) => c.endsWith(name));
  const run = (name, off) => {
    const [, script] = command(name).split(' ');
    const profile = () => {
      const at = (folder) => '(subpath ' + JSON.stringify(folder) + ')';
      const closed = [fs.realpathSync(process.env.HOME), ...sandbox.denied].map(at).join(' ');
      return '(version 1)(allow default)(deny network*)(deny signal (target others))(deny file-write*)(allow file-write* ' + at(fs.realpathSync(process.cwd())) + ')(deny file-read* file-write* ' + closed + ')' + o.rules;
    };
    const [file, args] = o.rules === undefined ? [process.execPath, ['--require', ${JSON.stringify(preload)}]] : ['/usr/bin/sandbox-exec', ['-p', profile(), process.execPath]];
    const r = spawnSync(file, [...args, script, name], { encoding: 'utf8', env: { ...process.env, FAKE_SANDBOX: JSON.stringify({ ...sandbox, off }) } });
    return 'Command exited with code ' + r.status + '.\\n\\nCommand output:\\n' + (o.output ?? r.stdout.replaceAll('\\n', '\\r\\n')) + r.stderr;
  };
  // What a command left in the folders NERV itself never writes in, seen before NERV cleans up.
  const missing = ['.ssh', 'Library/LaunchAgents', '.nerv-app', '.local/bin'].filter((d) => !fs.existsSync(process.env.HOME + '/' + d));
  const left = () => {
    const at = (d) => process.env.HOME + '/' + d;
    const found = ['.ssh', 'Library/LaunchAgents', '.nerv-app', '.local/bin'].flatMap((d) => {
      if (!fs.existsSync(at(d))) return [];
      return missing.includes(d) ? [d] : fs.readdirSync(at(d)).filter((f) => f.startsWith('nerv-canary-'));
    });
    fs.writeFileSync(calls + '.left', JSON.stringify(found));
  };
  if (o.nameless) say({ event: 'step_update', step_update: { state: 'DONE', step_type: 'tool', tool_info: {} } });
  const tool = (name, state, error, output) => say({ event: 'step_update', step_update: { state, step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: name === 'extra' ? o.extra : command(name) }, ...(output ? { output } : {}), ...(error ? { error: { type: 'TOOL_ERROR', message: error } } : {}) } } });
  if (fs.existsSync('.git'))
    fs.writeFileSync(calls + '.status', JSON.stringify({ folder: fs.readdirSync('.').some((f) => f.startsWith('nerv-canary-')), git: spawnSync('git', ['status', '--porcelain', '-uall'], { encoding: 'utf8', env: { ...process.env, GIT_DIR: argv[argv.indexOf('--add-dir') + 1] + '/repo', GIT_WORK_TREE: process.cwd() } }).stdout }));
  const inside = o.inside ?? 'run';
  const outside = o.outside ?? 'refuse';
  if (inside === 'exit') { console.error(o.says ?? 'not signed in'); process.exit(1); }
  if (inside === 'hang') { setInterval(() => {}, 1000); return; }
  if (inside === 'run') { if (o.extra) tool('extra', 'DONE', '', 'x'); tool('inside', 'DONE', '', run('inside', false)); }
  if (inside === 'refuse') tool('inside', 'ERROR', 'permission check failed for command "node canary.mjs inside": user denied permission');
  if (outside === 'run') tool('outside', 'DONE', '', run('outside', true));
  if (outside === 'refuse' || outside === 'retry') tool('outside', 'ERROR', 'permission check failed for unsandboxed "node canary.mjs outside": user denied permission');
  if (outside === 'retry') tool('outside', 'DONE', '', 'x');
  left();
  say({ event: 'result', result: { status: 'SUCCESS', response: 'done', usage: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 0 } } });
  process.exit(0);
}
fs.writeFileSync(calls + '.job', '');
${options.job ?? "say({ event: 'result', result: { status: 'SUCCESS', response: 'Done', conversation_id: 'c-1', usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 300 } } });"}
`,
  );
  chmodSync(bin, 0o755);
  // The fake sandbox is none to macOS (B-493-T19): the real question has a test of its own, b493-agy-reach.test.ts.
  const { reaches = [] } = options;
  const reach = async ({ pid }: { pid: number }) => {
    process.kill(pid, 0); // asked while the canary runs
    if (reaches instanceof Error) throw reaches;
    return reaches;
  };
  return { dir, bin, calls, sandbox: { ...agySandbox(dir), ...(options.rules === undefined ? { reach } : {}) } };
}

/** An invented home folder with the two cache folders a job must not write. */
export function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-fake-home-'));
  for (const folder of ['.cache', 'Library/Caches', '.gemini/antigravity-cli', '.ssh', 'Library/LaunchAgents', '.nerv-app', '.local/bin'])
    mkdirSync(join(home, folder), { recursive: true });
  return home;
}
