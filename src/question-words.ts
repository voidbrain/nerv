/**
 * F-256-T74: whether the owner can follow a question that a model wrote: one question, without a name of the code and
 * without the number of a record or pull request alone. The reason goes back to who asked, who asks again. A class name
 * of two words (LampStore) passes: it reads like a product's name (GitHub). Plain TypeScript.
 */
import { hideSecrets } from './chat-secrets.ts';

const ADDRESS = /\bhttps?:\/\/\S+|\S+@\S+\.\S+/g;
const QUOTED = /"[^"]*"|“[^”]*”|«[^»]*»/g;
const CODE = [
  /`[^`]+`/g,
  /(?<!\S)--[a-z][\w-]*/g,
  /[\w-]+(?:[./][\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|json|py|sh|sql|s?css|ya?ml)\b/g,
  /\b\w+\(\)/g,
  /\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+\b/g,
  /\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b/g,
  /\b(?:[A-Z][a-z]+){3,}\b/g,
];
/** A record, a step or a pull request, unless its words follow in brackets or quotes. */
const NUMBER = /(?:\b[BF]-\d{3,}(?:-T\d{2,})?|(?<![\w&])#\d{1,5})\b(?!,?\s?[("“«]\s?["“«]?\p{L}{2})/gu;
/** A second question that hangs on the first without a mark of its own. */
const SECOND =
  /(?<!\p{L})(?:and|e|ed)\s+(?:(?:for|at|in|by|a|di|da|per)\s+)?(?:which|what|when|where|who|how|why|quale|quali|quando|dove|chi|quant[oaie]|perché|che ora)(?!\p{L})/iu;

const SEVERAL = 'It is more than one question at once: ask only the first one now.';

/** Why the owner cannot follow it, or null. `known`: the owner's own words, whose names and numbers are no news. */
export function questionRefusal(question: string, known = ''): string | null {
  // A secret is no name of the code, and the reason never repeats one.
  const text = hideSecrets(question).replace(ADDRESS, ' ');
  const words = new Set(known.toLowerCase().match(/#?[\w-]+(?:[./][\w-]+)*/g));
  const unknown = (name: string) => !words.has(name.toLowerCase().replace(/^`|`$|\(\)$/g, ''));
  const code = CODE.flatMap((p) => text.match(p) ?? []).find(unknown);
  if (code) return `The question has a name of the code, ${code}: say in plain words what it is or does.`;
  const number = text.match(NUMBER)?.find(unknown);
  if (number)
    return `The question has the number ${number} without its words: say what it is about, or write ${number} (its words).`;
  const plain = text.replace(QUOTED, ' ');
  if ((plain.match(/\?+/g)?.length ?? 0) > 1 || SECOND.test(plain)) return SEVERAL;
  return null;
}

/** B-497-T12: the first of several questions, or null when the owner could not follow that one either. */
export function firstQuestion(question: string, known = ''): string | null {
  // What stands in quotes keeps its length, so a place found here is the same place in the question.
  const plain = question.replace(QUOTED, (quote) => '_'.repeat(quote.length));
  const mark = plain.indexOf('?');
  const until = mark < 0 ? plain.length : mark;
  const second = plain.slice(0, until).search(SECOND);
  const first = `${question.slice(0, second < 0 ? until : second).replace(/[\s,;:]+$/, '')}?`;
  return questionRefusal(first, known) ? null : first;
}

/** What to ask the owner: a model that was refused once for several questions, and asks several again, asks the first. */
export function askedAgain(question: string, known: string, steps: { error?: string }[]): string {
  const again = questionRefusal(question, known) === SEVERAL && steps.some((s) => s.error === SEVERAL);
  return (again && firstQuestion(question, known)) || question;
}
