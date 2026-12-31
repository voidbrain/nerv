/**
 * F-256-T87: the names an agent may not sign with, and the conversation its messages have. Nobody writes in the owner's
 * name, nor in the name of one of NERV's own. Plain TypeScript.
 */
import { createHash } from 'node:crypto';
import { ROLES } from './keeper-roles.ts';

/** NERV's own voices that are no role of the table (src/keeper-roles.ts). */
const VOICES = 'nerv magi misato gendo casper balthasar melchior kaji maya hyuga aoba ritsuko naoko fuyutsuki marduk';
const OWNER = ['owner', 'proprietario', 'padrone'];
/** What else is read as a letter: "MlSATO", "rnisato" and "m1s4t0" are all "misato" to the eye. */
const LOOKS: Record<string, string> = {
  a: '[a4]',
  b: '[b68]',
  d: '(?:d|cl|c1|ci)',
  e: '[e3]',
  g: '[g69]',
  i: '[il1]',
  l: '[il1]',
  m: '(?:m|rn)',
  o: '[o0]',
  s: '[s5]',
  t: '[t7]',
  w: '(?:w|vv)',
  z: '[z2]',
};
/** Digits and marks between two letters change nothing: "ow1ner" and "o.w.n.e.r" are "owner". */
const BETWEEN = String.raw`[\d._-]*`;
const wordsOf = (name: string): string[] =>
  name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
const looksLike = (word: string): string => [...word].map((c) => LOOKS[c] ?? c).join(BETWEEN);
const holds = (name: string, word: string): boolean => RegExp(looksLike(word), 'i').test(name);
const holdsAsWord = (name: string, word: string): boolean =>
  RegExp(`(?<![a-z])${looksLike(word)}(?![a-z])`, 'i').test(name);
const isWhole = (name: string, words: string[]): boolean =>
  words.length > 0 && RegExp(`^${BETWEEN}${looksLike(words.join(''))}${BETWEEN}$`, 'i').test(name);

/** Whether an agent may sign with this name. `owners`: how this computer knows its owner. */
export function maySign(name: string, owners: readonly string[] = []): boolean {
  if (!/^[\w.-]{1,40}$/.test(name) || !/[a-z]/i.test(name)) return false;
  if ([...OWNER, ...VOICES.split(' ')].some((n) => holds(name, n))) return false;
  if (ROLES.some((r) => [r.id, r.name.en, r.name.it].some((n) => isWhole(name, wordsOf(n))))) return false;
  return owners.map(wordsOf).every(
    (own) =>
      !isWhole(name, own) &&
      // A word of three letters is in many names ("doe" in "doer"): only as a word of its own.
      !own.some((w) => (w.length > 3 ? holds(name, w) : w.length === 3 && holdsAsWord(name, w))),
  );
}

/** An agent's messages have a conversation of their own, which no page and no terminal can name. */
const AGENT = 'agent:';
/** A name that does not fit as it is gets a mark made from the whole of it, so that no two agents share one. */
export function agentConversation(name: string): string {
  const plain = name.toLowerCase().replace(/[_.]/g, '-');
  if (plain === name && name.length <= 30) return AGENT + name;
  return `${AGENT}${plain.slice(0, 19)}-${createHash('sha256').update(name).digest('hex').slice(0, 10)}`;
}
/** The agent whose conversation this is, or undefined for any other. */
export const agentOf = (conversation: string | undefined): string | undefined =>
  conversation?.startsWith(AGENT) ? conversation.slice(AGENT.length) : undefined;

/** An agent's words as they are kept and shown. */
export const signedText = (name: string, text: string): string =>
  text.startsWith(`[${name}] `) ? text : `[${name}] ${text}`;
