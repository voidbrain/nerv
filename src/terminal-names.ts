/**
 * F-174-T64: after an agent's update, looks in its program for the names the guard closes (KNOWN_NAMES in
 * src/terminal-guard.ts). It only reads the file; nothing is started.
 */
import { closeSync, createReadStream, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findProgram, TERMINAL_AGENTS, type TerminalAgent } from './terminal-agents.ts';
import { continues } from './terminal-conversation.ts';
import { KNOWN_NAMES } from './terminal-guard.ts';
import type { TerminalList } from './terminal-view.ts';

const CHUNK = 64 * 1024;

/** The names that the file at `path` does not hold anywhere. An unreadable file says none are gone. */
export async function goneNames(path: string, names: readonly string[]): Promise<string[]> {
  const left = new Set(names);
  const longest = Math.max(0, ...names.map((n) => n.length));
  let tail = Buffer.alloc(0);
  try {
    for await (const read of createReadStream(path, { highWaterMark: CHUNK })) {
      const text = Buffer.concat([tail, read as Buffer]);
      for (const name of left) if (text.includes(name)) left.delete(name);
      if (!left.size) break;
      tail = text.subarray(Math.max(0, text.length - longest + 1));
    }
  } catch {
    return [];
  }
  return [...left];
}

/**
 * The file that holds the program: a start script (the Codex of the ChatGPT app has one) is followed to what its `exec`
 * line names beside it. Undefined when a script does not say, so that nothing is said of a program not looked at.
 */
function programFile(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    const head = Buffer.alloc(4096);
    const fd = openSync(real, 'r');
    const text = head.toString('latin1', 0, readSync(fd, head));
    closeSync(fd);
    if (!text.startsWith('#!')) return real;
    const beside = /^exec "\$\w+\/([^"$]+)"/m.exec(text)?.[1];
    return beside && realpathSync(join(dirname(real), beside));
  } catch {
    return undefined;
  }
}

/** The known names that this agent's installed program lacks; none for a program that is not found. */
export function goneOf(agent: TerminalAgent, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const names = KNOWN_NAMES[agent.id];
  const found = names && findProgram(agent.program, env);
  const path = found && programFile(found);
  return path && names ? goneNamesOnce(path, names) : Promise.resolve([]);
}

/** The agents of the Coding page's list (F-174-T12, F-174-T51), each with the names it lost (F-174-T64). */
export async function agentList(
  has: (agent: TerminalAgent) => boolean,
  gone: (agent: TerminalAgent) => Promise<string[]>,
): Promise<TerminalList['agents']> {
  return Promise.all(
    TERMINAL_AGENTS.map(async (a) => {
      const lost = has(a) ? await gone(a) : [];
      return {
        id: a.id,
        name: a.name,
        install: has(a) ? null : a.install,
        ...(a.id === 'codex' && { worktreeOnly: true as const }),
        ...(continues(a.id) && { continues: continues(a.id)! }),
        ...(lost.length && { gone: lost }),
      };
    }),
  );
}

const seen = new Map<string, string[]>();

/** As `goneNames`, once for each version of the file (its size and time of change). */
export async function goneNamesOnce(path: string, names: readonly string[]): Promise<string[]> {
  let key: string;
  try {
    const { size, mtimeMs } = statSync(path);
    key = `${path}\0${size}\0${mtimeMs}\0${names.join()}`;
  } catch {
    return [];
  }
  const known = seen.get(key);
  if (known) return known;
  const gone = await goneNames(path, names);
  seen.set(key, gone);
  return gone;
}
