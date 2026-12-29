/**
 * F-174-T51: before an update or a stop of NERV ends the terminals, the owner hears in which an agent still works, and it
 * goes on only after his yes. A terminal has no time limit, so nothing waits for one. Asked by the command, outside the
 * service (docs/decisions/web-terminals.md, "Before a working agent ends").
 */
import type { Lang } from './lang.ts';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { databasePath, readConfig, readToken } from './config.ts';
import { liveDatabase } from './node-lifecycle-execution.ts';
import { TERMINAL_AGENTS } from './terminal-agents.ts';
import { hostSocketPath, usesHostJob } from './terminal-launchd.ts';
import { listOpenTerminals } from './terminal-layout.ts';
import { runningHostProtocol } from './terminal-update.ts';

/** Asks the owner; once `signal` ends, or he leaves with Ctrl-C or Ctrl-D, the answer is empty: a no. */
export type TerminalAsk = (question: string, signal?: AbortSignal) => Promise<string>;
export interface WorkingAgent {
  id: string;
  /** Empty for a terminal NERV did not open. */
  name: string;
}
const ANSWER_MS = 10_000;

const WORDS = {
  en: {
    stop: (names: string) => `An agent still works in these terminals, and stopping NERV ends them: ${names}.`,
    update: (names: string) => `An agent still works in these terminals, and the update ends them: ${names}.`,
    askStop: 'Stop anyway? [y/N] ',
    askUpdate: 'Update anyway? [y/N] ',
    laterStop: 'Let it finish or close them, or run this in a terminal and answer yes.',
    laterUpdate: 'Let it finish or close them, or run nerv update in a terminal and answer yes.',
    unknown: 'a terminal NERV did not open',
  },
  it: {
    stop: (names: string) => `In questi terminali un agente lavora ancora, e fermare NERV li chiude: ${names}.`,
    update: (names: string) => `In questi terminali un agente lavora ancora, e l’aggiornamento li chiude: ${names}.`,
    askStop: 'Fermo lo stesso? [s/N] ',
    askUpdate: 'Aggiorno lo stesso? [s/N] ',
    laterStop: 'Lascialo finire o chiudili, oppure lancia questo comando in un terminale e rispondi sì.',
    laterUpdate: 'Lascialo finire o chiudili, oppure lancia nerv update in un terminale e rispondi sì.',
    unknown: 'un terminale che NERV non ha aperto',
  },
} as const;

/** A name as a terminal may print it: nothing in it steers the terminal or turns the line around. */
export const printable = (name: string): string => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');

export const isYes = (answer: string | undefined): boolean => /^\s*(y|yes|s|si|sì)\s*$/i.test(answer ?? '');

/** The question in the terminal the command runs in, or none where nobody can answer. `before` runs ahead of each. */
export const terminalAsk = (before = () => {}): TerminalAsk | undefined =>
  process.stdin.isTTY && process.stdout.isTTY
    ? async (question, signal) => {
        if (signal?.aborted) return '';
        before();
        const lines = createInterface({ input: process.stdin, output: process.stdout });
        const close = () => lines.close();
        const left = new Promise<string>((done) =>
          lines.once('close', () => {
            process.stdout.write('\n');
            done('');
          }),
        );
        lines.once('SIGINT', close);
        signal?.addEventListener('abort', close, { once: true });
        try {
          return await Promise.race([lines.question(question).catch(() => ''), left]);
        } finally {
          signal?.removeEventListener('abort', close);
          lines.removeAllListeners('close');
          lines.close();
        }
      }
    : undefined;

/** The terminals the database has as open; one from before they were kept has none. */
function openTerminals(home: string): WorkingAgent[] {
  const path = databasePath(home);
  if (!existsSync(path)) return [];
  const db = liveDatabase(path);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'terminal_open'").get()) return [];
    return listOpenTerminals(db).flatMap((x) => (x.ended ? [] : [{ id: x.id, name: x.label }]));
  } finally {
    db.close();
  }
}

/**
 * The terminals whose agent works or may work. The running service knows; when it does not answer, every
 * agent's terminal the database has as open counts, if anything can still hold it.
 */
export async function workingAgents(
  home: string,
  language: Lang,
  options: { platform?: NodeJS.Platform; userHome?: string } = {},
): Promise<WorkingAgent[]> {
  let refused = false;
  try {
    const r = await fetch(`http://127.0.0.1:${readConfig(home).port}/api/terminals/working`, {
      headers: { authorization: `Bearer ${readToken(home)}` },
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (r.ok) {
      const { working } = (await r.json()) as { working: WorkingAgent[] };
      return working.map(({ id, name }) => ({ id, name: name || WORDS[language].unknown }));
    }
  } catch (e) {
    refused = (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED';
  }
  // With no service there is no terminal, unless a host of its own still runs.
  if (refused && !(usesHostJob(home, options) && (await runningHostProtocol(hostSocketPath(home))) !== undefined))
    return [];
  return openTerminals(home).filter((x) => TERMINAL_AGENTS.some((a) => x.name.startsWith(`${a.name} · `)));
}

/**
 * Why the command may not go on, or nothing. Asked again later, before the stop itself, it asks only about agents that
 * began meanwhile.
 */
export function agentsAllow(o: {
  home: string;
  language: Lang;
  what?: 'stop' | 'update';
  ask?: TerminalAsk | undefined;
  working?: () => Promise<WorkingAgent[]>;
  /** The ids of the terminals he said yes to: two of one folder have the same name. */
  allowed?: Set<string>;
}): (signal?: AbortSignal) => Promise<string[]> {
  const { allowed = new Set<string>(), what = 'stop' } = o;
  const w = WORDS[o.language];
  return async (signal) => {
    const all = await (o.working ?? (() => workingAgents(o.home, o.language)))();
    const agents = all.filter((x) => !allowed.has(x.id));
    if (!agents.length) return [];
    const why = w[what](agents.map((x) => printable(x.name)).join(', '));
    if (!isYes(await o.ask?.(`${why}\n${what === 'stop' ? w.askStop : w.askUpdate}`, signal)))
      return [why, what === 'stop' ? w.laterStop : w.laterUpdate];
    for (const { id } of agents) allowed.add(id);
    return [];
  };
}

/** The same for a command that stops NERV: in the owner's language, asked in this terminal. */
export function stopAllowed(home: string): (signal?: AbortSignal) => Promise<string[]> {
  let language: Lang = 'en';
  try {
    if (readConfig(home).language === 'it') language = 'it';
  } catch {
    // A config that cannot be read does not keep NERV from being stopped.
  }
  return agentsAllow({ home, language, ask: terminalAsk() });
}
