/**
 * F-174-T51: before an update or a stop of NERV ends the terminals, the owner hears in which an agent still works, and it
 * goes on only after his yes. A terminal has no time limit, so nothing waits for one. Asked by the command, outside the
 * service (docs/decisions/web-terminals.md, "Before a working agent ends").
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { databasePath, readConfig, readToken } from './config.ts';
import { liveDatabase } from './node-lifecycle-execution.ts';
import { TERMINAL_AGENTS } from './terminal-agents.ts';
import { hostSocketPath, usesHostJob } from './terminal-launchd.ts';
import { listOpenTerminals } from './terminal-layout.ts';
import { runningHostProtocol } from './terminal-update.ts';

type Lang = 'en' | 'it';
type Ask = (question: string) => Promise<string>;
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

export const isYes = (answer: string | undefined): boolean => /^\s*(y|yes|s|si|sì)\s*$/i.test(answer ?? '');

/** The question in the terminal the command runs in, or none where nobody can answer. */
export const terminalAsk = (): Ask | undefined =>
  process.stdin.isTTY && process.stdout.isTTY
    ? async (question) => {
        const lines = createInterface({ input: process.stdin, output: process.stdout });
        try {
          return await lines.question(question);
        } finally {
          lines.close();
        }
      }
    : undefined;

/** The terminals the database has as open, by name; one from before they were kept has none. */
function openTerminals(home: string): string[] {
  const path = databasePath(home);
  if (!existsSync(path)) return [];
  const db = liveDatabase(path);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'terminal_open'").get()) return [];
    return listOpenTerminals(db).flatMap((x) => (x.ended ? [] : [x.label]));
  } finally {
    db.close();
  }
}

/**
 * The terminals whose agent works or may work, by name. The running service knows; when it does not answer, every
 * agent's terminal the database has as open counts, if anything can still hold it.
 */
export async function workingAgents(
  home: string,
  language: Lang,
  options: { platform?: NodeJS.Platform; userHome?: string } = {},
): Promise<string[]> {
  const open = openTerminals(home);
  if (!open.length) return [];
  let refused = false;
  try {
    const r = await fetch(`http://127.0.0.1:${readConfig(home).port}/api/terminals/working`, {
      headers: { authorization: `Bearer ${readToken(home)}` },
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (r.ok) {
      const { working } = (await r.json()) as { working: string[] };
      return working.map((name) => name || WORDS[language].unknown);
    }
  } catch (e) {
    refused = (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED';
  }
  // With no service there is no terminal, unless a host of its own still runs.
  if (refused && !(usesHostJob(home, options) && (await runningHostProtocol(hostSocketPath(home))) !== undefined))
    return [];
  return open.filter((label) => TERMINAL_AGENTS.some((a) => label.startsWith(`${a.name} · `)));
}

/**
 * Why the command may not go on, or nothing. Asked again later, before the stop itself, it asks only about agents that
 * began meanwhile.
 */
export function agentsAllow(o: {
  home: string;
  language: Lang;
  what?: 'stop' | 'update';
  ask?: Ask | undefined;
  working?: () => Promise<string[]>;
  /** The names he said yes to. */
  allowed?: Set<string>;
}): () => Promise<string[]> {
  const { allowed = new Set<string>(), what = 'stop' } = o;
  const w = WORDS[o.language];
  return async () => {
    const names = (await (o.working ?? (() => workingAgents(o.home, o.language)))()).filter((x) => !allowed.has(x));
    if (!names.length) return [];
    const why = w[what](names.join(', '));
    if (!isYes(await o.ask?.(`${why}\n${what === 'stop' ? w.askStop : w.askUpdate}`)))
      return [why, what === 'stop' ? w.laterStop : w.laterUpdate];
    for (const name of names) allowed.add(name);
    return [];
  };
}

/** The same for a command that stops NERV: in the owner's language, asked in this terminal. */
export function stopAllowed(home: string): () => Promise<string[]> {
  let language: Lang = 'en';
  try {
    if (readConfig(home).language === 'it') language = 'it';
  } catch {
    // A config that cannot be read does not keep NERV from being stopped.
  }
  return agentsAllow({ home, language, ask: terminalAsk() });
}
