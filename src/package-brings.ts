import { isDeepStrictEqual } from 'node:util';
import { lockEntries } from './package-request.ts';

/**
 * B-651-T06: what a new lockfile changes beside the package a job asked for. Only what that package itself needs may come
 * along or move, and the owner's card names each of them; any other change is refused.
 */
export interface Brought {
  /** Its place in the lockfile. */
  path: string;
  name: string;
  version: string;
  /** What was in use there before (`name@version`), as the job started; absent for one that is new there. */
  from?: string;
  integrity?: string;
  /** The gate knows it already: in use at this version in another repository, or on the allowlist. */
  known: boolean;
  /** B-651-T13: it goes away with the new version, or stays for the tests only. */
  goes?: 'away' | 'tests';
}

type Raw = Record<string, unknown>;

/** Where a package at `from` finds `name`, as Node looks: beside it, then in each folder above. */
function placeOf(packages: Raw, from: string, name: string): string | undefined {
  for (let at = from; ;) {
    const place = `${at ? `${at}/` : ''}node_modules/${name}`;
    if (Object.hasOwn(packages, place)) return place;
    if (!at) return undefined;
    const up = at.lastIndexOf('node_modules/');
    at = up > 0 ? at.slice(0, up - 1) : '';
  }
}

const names = (entry: Raw, key: string): string[] => {
  const list = entry[key];
  return list && typeof list === 'object' ? Object.keys(list) : [];
};

/** The lockfiles compared: at the job's start, on its branch, and as npm makes it now. */
export interface Locks {
  start: string;
  branch: string;
  now: string;
}

/** What comes along with `asked`, or why it may not. `known` is the gate's answer. */
export function broughtBy(
  asked: string,
  locks: Locks,
  known: (p: { name: string; version: string; integrity?: string }) => boolean,
): Brought[] | { why: string } {
  const root = `node_modules/${asked}`;
  const packages = (JSON.parse(locks.now) as { packages: Record<string, Raw> }).packages;
  // No lockfile where the job started: nothing was in use.
  const start = lockEntries(locks.start || '{"lockfileVersion":3,"packages":{}}');
  const [old, fresh] = [lockEntries(locks.branch), lockEntries(locks.now)];
  const changed = (path: string) => !isDeepStrictEqual(old.get(path)?.raw, fresh.get(path)?.raw);
  // The asked package and all it needs, each at the place where it is found.
  const needed = new Set([root]);
  for (const path of needed) {
    const entry = packages[path] ?? {};
    for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies'])
      for (const name of names(entry, key)) {
        const place = placeOf(packages, path, name);
        if (place) needed.add(place);
        // npm ci would stop at it after the owner's yes. A peer may be left out.
        else if (key !== 'peerDependencies' && changed(path))
          return { why: `the new lockfile leaves out ${name}, which ${fresh.get(path)?.name ?? path} names` };
      }
  }
  const brought: Brought[] = [];
  for (const path of [...new Set([...old.keys(), ...fresh.keys()])].sort()) {
    if (path === root) continue;
    const entry = fresh.get(path);
    const gone = old.get(path);
    if (changed(path) && gone && (!entry || !needed.has(path))) {
      // B-651-T13: a package the new version no longer needs goes away, or stays for the tests only: the card says so.
      const dev = entry && !gone.raw.dev && entry.raw.dev === true;
      const { dev: _, ...rest } = entry?.raw ?? {};
      const { dev: __, ...was } = gone.raw;
      if (!entry || (dev && isDeepStrictEqual(rest, was))) {
        brought.push({ path, name: gone.name, version: gone.version, known: true, goes: entry ? 'tests' : 'away' });
        continue;
      }
    }
    if (changed(path) && (!entry || !needed.has(path)))
      return { why: `the lockfile changed beyond the named package: ${path}` };
    // In use since the job's start: what the job itself took out or changed on its branch is a move too.
    const was = start.get(path) ?? old.get(path);
    if (!entry || (!changed(path) && (!start.has(path) || isDeepStrictEqual(was?.raw, entry.raw)))) continue;
    const { name, version, integrity } = entry;
    const id = `${name}@${version}`;
    if (was?.name === name && was.version === version) {
      if (was.integrity !== integrity)
        return { why: `${id} (${path}) would have another checksum than the one in use` };
      // The same package, for one more use.
      continue;
    }
    const p = { name, version, ...(integrity ? { integrity } : {}) };
    brought.push({ path, ...p, ...(was ? { from: `${was.name}@${was.version}` } : {}), known: known(p) });
  }
  return brought;
}

/** Whether the lockfile brings exactly what the owner said yes to. */
export const sameBrought = (a: readonly Brought[], b: readonly Brought[]): boolean => {
  const bare = (list: readonly Brought[]) => list.map(({ known: _, ...rest }) => rest);
  return isDeepStrictEqual(bare(a), bare(b));
};

/** As the card names them; what moves a version in use is never among the known. */
export function broughtOnCard(list: readonly Brought[] = []): {
  brings?: string[];
  bringsKnown?: string[];
  goesAway?: string[];
} {
  const goesAway = list
    .filter((b) => b.goes)
    .map((b) => `${b.name}@${b.version}${b.goes === 'tests' ? ' (then only for the tests)' : ''}`);
  list = list.filter((b) => !b.goes);
  const say = (b: Brought) => {
    const under = b.path.slice(b.path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const as = under === b.name ? '' : ` (as ${under})`;
    if (b.from === undefined) return `${b.name}@${b.version}${as}`;
    return b.from.startsWith(`${b.name}@`)
      ? `${b.from.replace(/@(?=[^@]+$)/, ' ')} → ${b.version}${as}`
      : `${b.from} → ${b.name}@${b.version}${as}`;
  };
  const plain = (b: Brought) => b.known && b.from === undefined;
  const brings = [...new Set(list.filter((b) => !plain(b)).map(say))];
  const bringsKnown = [...new Set(list.filter(plain).map(say))];
  return {
    ...(brings.length ? { brings } : {}),
    ...(bringsKnown.length ? { bringsKnown } : {}),
    ...(goesAway.length ? { goesAway: [...new Set(goesAway)] } : {}),
  };
}

/** The card's sentence about them, in English as the rest of that card. */
export function broughtText(args: Record<string, unknown>): string {
  const list = (key: string) => (Array.isArray(args[key]) ? (args[key] as unknown[]).map(String) : []);
  const moves = list('brings').filter((b) => b.includes(' → '));
  const adds = list('brings').filter((b) => !b.includes(' → '));
  const known = list('bringsKnown');
  return [
    list('goesAway').length ? ` What goes away: ${list('goesAway').join(', ')}.` : '',
    moves.length ? ` It also changes: ${moves.join(', ')}.` : '',
    adds.length ? ` It also brings: ${adds.join(', ')}.` : '',
    known.length ? ` Known already: ${known.join(', ')}.` : '',
  ].join('');
}
