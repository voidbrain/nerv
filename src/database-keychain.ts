/**
 * F-174-T79: the passwords of the saved database connections, in the macOS Keychain (service `nerv-db`, account the
 * connection's label) through macOS's own `security`. A password given as an argument shows in the list of processes, so
 * the program gets its command as a line on its input (`security -i`). Tried 2026-12-27, macOS 27.2:
 * - it takes `add-generic-password … -w "…"` from there, and its arguments are only `-i`;
 * - it cuts a line at 4 KB and repeats the rest in its error: hence MAX_BYTES, and its own words go nowhere;
 * - its end code is the error's last byte, so a failure can look like a success: what was saved is read back.
 * The password is kept as Base64: it has no sign the line would read as its own, and `-w` prints any other text that is
 * not plain ASCII as hexadecimal digits, without saying so.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const SERVICE = 'nerv-db';
/** `errSecItemNotFound`. */
const NOT_FOUND = 44;
/** The Keychain may ask the owner to unlock it. */
const WAIT_MS = 60_000;
export const PASSWORD_MAX_BYTES = 1024;

export interface Keychain {
  /** Whether this base has one. */
  here(): boolean;
  /** Each throws, without a word of the program, when the Keychain did not do it. */
  save(label: string, password: string): Promise<void>;
  /** For the moment a connection opens; whoever asks holds it in memory only. Undefined when there is none. */
  read(label: string): Promise<string | undefined>;
  remove(label: string): Promise<void>;
}

export function keychainOf(program = '/usr/bin/security'): Keychain {
  const run = (args: string[], line = '') =>
    new Promise<{ code: number | null; out: string }>((done, fail) => {
      const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: WAIT_MS });
      const out: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.once('error', () => fail(new Error('The security program did not start.')));
      child.once('close', (code) => done({ code, out: Buffer.concat(out).toString('utf8') }));
      // It may end before it has read everything; its end code tells.
      child.stdin.on('error', () => {});
      child.stdin.end(line);
    });
  const item = (label: string) => ['-a', label, '-s', SERVICE];
  const failed = () => new Error('The Keychain refused.');
  const keychain: Keychain = {
    here: () => existsSync(program),
    async save(label, password) {
      const kept = Buffer.from(password).toString('base64');
      await run(['-i'], `add-generic-password -U -a "${label}" -s ${SERVICE} -w "${kept}"\n`);
      if ((await keychain.read(label)) !== password) throw failed();
    },
    async read(label) {
      const { code, out } = await run(['find-generic-password', ...item(label), '-w']);
      if (code === NOT_FOUND) return undefined;
      if (code !== 0) throw failed();
      return Buffer.from(out.trim(), 'base64').toString('utf8');
    },
    async remove(label) {
      const { code } = await run(['delete-generic-password', ...item(label)]);
      if (code !== 0 && code !== NOT_FOUND) throw failed();
    },
  };
  return keychain;
}
