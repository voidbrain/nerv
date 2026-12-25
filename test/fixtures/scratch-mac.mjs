// @ts-check
// F-174-T72: loaded before src/cli.ts (`node --import`) in a process of a test, so that the real command runs with its
// real wiring for the owner's Mac, on a folder of the test: the account's home is that folder (HOME alone does not move
// it, on purpose), and every launchctl is test/fixtures/launchctl.mjs. NERV has no switch for this. It stops the process
// when one way to start a program could still reach the real launchctl.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const dir = process.env.HOME ?? '';
const standIn = fileURLToPath(new URL('./launchctl.mjs', import.meta.url));
const { userInfo } = os;
if (!dir || dir === userInfo().homedir) throw new Error('scratch-mac.mjs needs a HOME of its own.');
Object.assign(os, { userInfo: () => ({ ...userInfo(), homedir: dir }) });

const modules = /** @type {Record<string, (...args: any[]) => any>} */ (/** @type {unknown} */ (childProcess));
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const real = /** @type {(...args: any[]) => any} */ (modules[name]);
  const ours = (/** @type {string} */ program, /** @type {any[]} */ ...rest) =>
    /(^|\/)launchctl$/.test(program)
      ? real(process.execPath, [standIn, dir, ...(rest[0] ?? [])], ...rest.slice(1))
      : real(program, ...rest);
  for (const key of Object.getOwnPropertySymbols(real)) Object.assign(ours, { [key]: Reflect.get(real, key) });
  modules[name] = ours;
}
for (const name of ['exec', 'execSync']) {
  const real = /** @type {(...args: any[]) => any} */ (modules[name]);
  modules[name] = (/** @type {string} */ line, /** @type {any[]} */ ...rest) => {
    if (line.includes('launchctl')) throw new Error('A shell line with launchctl has no stand-in.');
    return real(line, ...rest);
  };
}
syncBuiltinESMExports();
const { spawnSync } = await import('node:child_process');
if (String(spawnSync('/bin/launchctl', ['stand-in']).stdout).trim() !== 'stand-in')
  throw new Error('The stand-in for launchctl is not in place.');
