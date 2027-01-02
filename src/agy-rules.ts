import type { KnownCause } from './coding-agent-error.ts';
import { redactOutput } from './coding-job-output.ts';

/** Any text that comes from agy, for a message: no secret, no control or format character, and short. */
export const shown = (text: string, max = 80): string =>
  [...redactOutput(text).replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')].slice(0, max).join('');
export const some = (names: string[]) =>
  `${names
    .slice(0, 3)
    .map((name) => shown(name))
    .join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/** The check could not be done: agy gave no answer NERV can read, or updated itself. Nothing was seen to be wrong. */
export class NoRefusal extends Error {}
/** NERV itself could not write, start or read what the check needs. */
export class NotMade extends NoRefusal {}
/** agy's own answer to `agy usage`: it is signed out. */
export class SignedOut extends Error {}

/**
 * Why a check that failed let no job start. A system's error is NERV's own, and an answer that is not JSON is none.
 */
export const causeOf = (e: unknown): KnownCause =>
  e instanceof SignedOut
    ? 'signed-out'
    : e instanceof NotMade || (e instanceof Error && 'code' in e)
      ? 'check-not-made'
      : e instanceof NoRefusal || e instanceof SyntaxError
        ? 'check-unfinished'
        : 'sandbox-check';

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. A rule list (`listed`, agy's `/permissions`) with anything NERV does not know is refused.
 */
export function refuseSavedRules(listed: unknown, settings: string): void {
  const { permissions } = (listed ?? {}) as { permissions?: Record<string, unknown>[] };
  if (!Array.isArray(permissions)) throw new NoRefusal('NERV could not read the permission rules agy lists');
  const rules = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  try {
    for (const { scope, ...lists } of permissions) {
      if (typeof scope !== 'string') throw new Error('no scope');
      for (const [kind, list] of Object.entries(lists)) {
        const known = rules[kind as keyof typeof rules] as string[] | undefined;
        if (!known || !Array.isArray(list) || !list.every((rule) => typeof rule === 'string')) throw new Error(kind);
        known.push(...list);
      }
    }
  } catch {
    throw new Error('NERV could not read the permission rules agy lists');
  }
  const { deny } = (JSON.parse(settings) as { permissions: { deny: string[] } }).permissions;
  const missing = deny.filter((rule) => !rules.deny.includes(rule));
  if (missing.length) throw new Error(`agy does not list the deny rule ${missing[0]}`);
  if (rules.allow.length)
    throw new Error(
      `agy's saved settings allow ${some(rules.allow)}; an allowed command may leave the sandbox. Remove the saved allow rules in agy (/permissions)`,
    );
}
