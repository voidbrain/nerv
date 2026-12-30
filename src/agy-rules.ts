import { homedir } from 'node:os';
import { join } from 'node:path';

/** What moves the rules agy shares with the Antigravity app into agy's own settings, which a job replaces. */
const MOVE_RULES = join(import.meta.dirname, '..', 'tools', 'agy-shared-rules.mjs');

export const some = (names: string[]) =>
  `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/** What agy's `/permissions` lists, by kind, and the allow rules it shares with the app; throws on anything not known. */
function readRules(listed: unknown) {
  const rules = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  const shared: string[] = [];
  const { permissions } = listed as { permissions: Record<string, unknown>[] };
  for (const { scope, ...lists } of permissions) {
    if (typeof scope !== 'string') throw new Error('no scope');
    for (const [kind, list] of Object.entries(lists)) {
      const known = rules[kind as keyof typeof rules] as string[] | undefined;
      if (!known || !Array.isArray(list) || !list.every((rule) => typeof rule === 'string')) throw new Error(kind);
      known.push(...list);
      if (kind === 'allow' && scope === 'shared') shared.push(...list);
    }
  }
  return { rules, shared };
}

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. A rule list with anything NERV does not know is refused.
 */
export function refuseSavedRules(listed: unknown, settings: string): void {
  let read: ReturnType<typeof readRules>;
  try {
    read = readRules(listed);
  } catch {
    throw new Error('NERV could not read the permission rules agy lists');
  }
  const { rules, shared } = read;
  const { deny } = (JSON.parse(settings) as { permissions: { deny: string[] } }).permissions;
  const missing = deny.filter((rule) => !rules.deny.includes(rule));
  if (missing.length) throw new Error(`agy does not list the deny rule ${missing[0]}`);
  if (shared.length)
    throw new Error(
      `agy has saved rules that also apply to a job: ${some(shared)}. Move them with: node ${MOVE_RULES.replace(homedir(), '~')}`,
    );
  if (rules.allow.length)
    throw new Error(
      `agy's saved settings allow ${some(rules.allow)}; an allowed command may leave the sandbox. Remove the saved allow rules in agy (/permissions)`,
    );
}
