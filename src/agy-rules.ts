/** A name agy lists, for a message: short, and with no control or format character. */
const shown = (name: string) => name.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, 80);
export const some = (names: string[]) =>
  `${names.slice(0, 3).map(shown).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. A rule list (`listed`, agy's `/permissions`) with anything NERV does not know is refused.
 */
export function refuseSavedRules(listed: unknown, settings: string): void {
  const rules = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  try {
    const { permissions } = listed as { permissions: Record<string, unknown>[] };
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
