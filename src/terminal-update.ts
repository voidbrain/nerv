/**
 * F-174-T72: an update whose terminal host speaks another protocol number leaves the terminals of today running, but NERV
 * cannot show them any more. It says so before it stops anything (docs/decisions/terminal-host-job.md, "Protocol").
 */
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { databasePath } from './config.ts';
import { liveDatabase } from './node-lifecycle-execution.ts';
import { AUTH_TIMEOUT_MS, MAX_AUTH_LINE } from './terminal-channel.ts';
import { hostSocketPath, usesHostJob } from './terminal-launchd.ts';
import { listOpenTerminals } from './terminal-layout.ts';
import { agentsAllow, isYes, printable, type TerminalAsk } from './terminal-working.ts';
import type { UpdateGitRunner } from './update-availability.ts';

const WORDS = {
  en: {
    cut: (names: string) =>
      `This update changes the part of NERV that runs the terminals. The open ones go on, but NERV can no longer show them, only close them: ${names}.`,
    ask: 'Update now? [y/N] ',
    later: 'Close them first, or run nerv update in a terminal and answer yes.',
  },
  it: {
    cut: (names: string) =>
      `Questo aggiornamento cambia la parte di NERV che fa girare i terminali. Quelli aperti continuano, ma NERV non può più mostrarli, solo chiuderli: ${names}.`,
    ask: 'Aggiorno adesso? [s/N] ',
    later: 'Prima chiudili, oppure lancia nerv update in un terminale e rispondi sì.',
  },
} as const;

/** The number a running host names in its first line; it needs no proof and disturbs no connection. */
export function runningHostProtocol(socketPath: string): Promise<number | undefined> {
  return new Promise((done) => {
    const socket = createConnection(socketPath);
    let line = '';
    const end = (value?: number) => {
      clearTimeout(timer);
      socket.destroy();
      done(value);
    };
    const timer = setTimeout(end, AUTH_TIMEOUT_MS);
    socket.on('error', () => end());
    socket.on('close', () => end());
    socket.on('data', (chunk) => {
      line += chunk.toString('latin1');
      if (!line.includes('\n') && line.length <= MAX_AUTH_LINE) return;
      const number = /^\{"protocol":(\d{1,9}),/.exec(line)?.[1];
      end(number === undefined ? undefined : Number(number));
    });
  });
}

/**
 * Whether the update may go on; else why not, in the owner's words. An update nobody can answer waits. F-174-T51: where
 * the terminals end with the service it asks about those with a working agent. Asked again with the same `allowed`, it
 * asks only about terminals that are new.
 */
export async function terminalsAllow(
  o: {
    home: string;
    source: string;
    git: UpdateGitRunner;
    language: 'en' | 'it';
    /** Asks the owner in the terminal the update runs in; missing where nobody can answer. */
    ask?: TerminalAsk | undefined;
    userHome?: string;
    platform?: NodeJS.Platform;
    /** The ids of the terminals he said yes to. */
    allowed?: Set<string>;
  },
  revision: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!existsSync(databasePath(o.home))) return [];
  if (!usesHostJob(o.home, o)) return agentsAllow({ ...o, what: 'update' })(signal);
  const running = await runningHostProtocol(hostSocketPath(o.home));
  if (running === undefined) return [];
  const db = liveDatabase(databasePath(o.home));
  let open: ReturnType<typeof listOpenTerminals>;
  try {
    open = listOpenTerminals(db).filter((t) => !t.ended && !o.allowed?.has(t.id));
  } finally {
    db.close();
  }
  if (!open.length) return [];
  const { status, out } = await o.git(['show', `${revision}:src/terminal-channel.ts`], o.source);
  // A version without that file is from before, and cannot join the host at all.
  const next = status === 0 ? /^export const TERMINAL_PROTOCOL = (\d+);$/m.exec(out)?.[1] : undefined;
  if (Number(next) === running) return [];
  const w = WORDS[o.language];
  const cut = w.cut(open.map((t) => printable(t.label)).join(', '));
  const answer = await o.ask?.(`${cut}\n${w.ask}`, signal);
  if (!isYes(answer)) return [cut, w.later];
  for (const { id } of open) o.allowed?.add(id);
  return [];
}
