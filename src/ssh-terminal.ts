/**
 * F-174-T25 (docs/decisions/coding-remote-hosts.md, section 3): the command line of a terminal over SSH to a saved host.
 * `ssh` alone authenticates and judges the host key: nothing here sets StrictHostKeyChecking, and the agent is not
 * forwarded. Plain TypeScript, no framework.
 */
import { spawn } from 'node:child_process';

/** `ssh -tt` to the saved host's `Host` name of `~/.ssh/config`; it never waits on a prompt NERV cannot show. */
export function sshCommand(alias: string): string[] {
  return [
    'ssh',
    '-tt',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ForwardAgent=no',
    alias,
  ];
}

/**
 * A look at the key a host shows, after `ssh` refused it as unknown: under BatchMode `ssh` stops without a word of the
 * fingerprint, which only `-v` says. The owner's config judges the key as before; no way to sign in is tried, nothing is
 * run or forwarded there, and no open connection is shared.
 */
export function hostKeyCommand(alias: string): string[] {
  return [
    'ssh',
    '-v',
    '-N',
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'PreferredAuthentications=none',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    alias,
  ];
}

const REFUSED = /^Host key verification failed\.\r?$/m;
/** Why `ssh` refused the host's key, by what it wrote before the other side answered; undefined when it did not. */
export function hostKeyTrouble(text: string): 'unknown' | 'changed' | undefined {
  if (!REFUSED.test(text)) return undefined;
  return /HOST IDENTIFICATION HAS CHANGED|REVOKED HOST KEY/.test(text) ? 'changed' : 'unknown';
}

export interface HostKey {
  type: string;
  fingerprint: string;
}
/**
 * The unknown key in what `hostKeyCommand` wrote: the last one shown, as a jump host's comes first. When the jump host's
 * own key was refused, `ssh` lost its way to the host and says so: then there is none to show.
 */
export function readHostKey(text: string): HostKey | undefined {
  if (
    hostKeyTrouble(text) !== 'unknown' ||
    /Connection closed by UNKNOWN|kex_exchange_identification|banner exchange/.test(text)
  )
    return undefined;
  const last = [...text.matchAll(/^debug1: Server host key: ([\w@.-]+) (SHA256:[A-Za-z0-9+/]{43})\r?$/gm)].at(-1);
  if (!last) return undefined;
  const type = /ed25519|ecdsa|rsa/i.exec(last[1]!)?.[0] ?? last[1]!;
  return { type: type.toUpperCase(), fingerprint: last[2]! };
}

/** More than this is never read of what `ssh` says while it connects. */
const MAX_TEXT = 64 * 1024;
const LOOK_MS = 15_000;
/** Takes the look; its words are read here and kept nowhere. It has no terminal, so nothing it starts can ask in one. */
export function lookAtHostKey(
  command: string[],
  options: { cwd: string; env: Record<string, string>; signal: AbortSignal },
): Promise<HostKey | undefined> {
  return new Promise((done) => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd: options.cwd,
      env: { ...options.env, SSH_ASKPASS_REQUIRE: 'never' },
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let text = '';
    // The whole group: a jump host's ssh is a program of its own.
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone already */
      }
    };
    const timer = setTimeout(stop, LOOK_MS);
    options.signal.addEventListener('abort', stop, { once: true });
    const end = (key?: HostKey) => {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', stop);
      done(key);
    };
    child.stderr.on('data', (data: Buffer) => {
      if (text.length < MAX_TEXT) text += String(data);
    });
    child.once('error', () => end());
    child.once('close', () => end(readHostKey(text)));
  });
}

/** `ssh` says these itself while it connects; what else comes first is the other side, or why it failed. */
const OWN_WORDS = /^(?:\*\* .*|Warning: .*|\s*)$/;
/** What `ssh` said until the other side answered. */
export class SshStart {
  private said = '';
  get text(): string {
    return this.said;
  }
  /** Whether something came that is not a warning of `ssh` itself. */
  see(data: Buffer): boolean {
    if (this.said.length < MAX_TEXT) this.said += String(data);
    return this.said.split(/\r?\n/).some((line) => !OWN_WORDS.test(line));
  }
}
