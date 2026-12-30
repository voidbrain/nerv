/**
 * F-192-T04: what a change of an npm lockfile does, in lines a reader can judge: each package that comes, goes or changes
 * its version, its address, its checksum or whether it runs a script at its installation. Plain TypeScript.
 */
const REGISTRY = 'https://registry.npmjs.org/';

export const isLockfile = (path: string): boolean => /(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(path);

type Entry = Record<string, unknown>;
const FIELDS = [
  ['version', 'version'],
  ['resolved', 'address'],
  ['integrity', 'checksum'],
  ['hasInstallScript', 'install script'],
  ['link', 'link'],
] as const;

/** Every package of a lockfile by its path; null when it cannot be read as one. */
function packages(text: string | null): Map<string, Entry> | null {
  if (text === null) return new Map();
  try {
    const found = (JSON.parse(text) as { packages?: unknown }).packages;
    if (!found || typeof found !== 'object' || Array.isArray(found)) return null;
    return new Map(Object.entries(found as Record<string, Entry>));
  } catch {
    return null;
  }
}

const said = (v: unknown) => (v === undefined ? 'none' : JSON.stringify(v));

/** The lines about one lockfile; `before` or `after` null: it was not there. */
export function lockfileChanges(path: string, before: string | null, after: string | null): string[] {
  const name = JSON.stringify(path);
  const [then, now] = [packages(before), packages(after)];
  if (!then || !now) return [`${name}: it cannot be read as a lockfile, so its packages are not known`];
  const lines: string[] = [];
  const count = { added: 0, removed: 0, changed: 0 };
  for (const key of [...new Set([...then.keys(), ...now.keys()])].sort()) {
    const [a, b] = [then.get(key), now.get(key)];
    const what = !a ? 'added' : !b ? 'removed' : 'changed';
    const parts = FIELDS.flatMap(([field, word]) => {
      const [x, y] = [said(a?.[field]), said(b?.[field])];
      return x === y ? [] : [what === 'changed' ? `${word} ${x} -> ${y}` : `${word} ${b ? y : x}`];
    });
    if (what === 'changed' && !parts.length) continue;
    count[what]++;
    const from = b?.resolved;
    const elsewhere = typeof from === 'string' && !from.startsWith(REGISTRY) ? '; NOT FROM THE NPM REGISTRY' : '';
    const bare = b && from !== undefined && b.integrity === undefined ? '; NO CHECKSUM' : '';
    lines.push(
      `  ${what} ${JSON.stringify(key || '(the project itself)')}: ${parts.join('; ') || 'no field known here'}${elsewhere}${bare}`,
    );
  }
  const { added, removed, changed } = count;
  return [`${name}: ${added} added, ${removed} removed, ${changed} changed`, ...lines];
}
