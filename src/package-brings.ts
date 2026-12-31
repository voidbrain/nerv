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
  /** The version in use there before; absent for one that is new there. */
  from?: string;
  integrity?: string;
  /** The gate knows it already: in use at this version in another repository, or on the allowlist. */
  known: boolean;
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

/** What comes along with `asked`, or why it may not. `was` and `now` are lockfiles; `known` is the gate's answer. */
export function broughtBy(
  asked: string,
  was: string,
  now: string,
  known: (p: { name: string; version: string; integrity?: string }) => boolean,
): Brought[] | { why: string } {
  const root = `node_modules/${asked}`;
  const packages = (JSON.parse(now) as { packages: Record<string, Raw> }).packages;
  const [old, fresh] = [lockEntries(was), lockEntries(now)];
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
    if (path === root || !changed(path)) continue;
    const entry = fresh.get(path);
    if (!entry || !needed.has(path)) return { why: `the lockfile changed beyond the named package: ${path}` };
    const { name, version, integrity } = entry;
    const from = old.get(path)?.version;
    const p = { name, version, ...(integrity ? { integrity } : {}) };
    brought.push({ path, ...p, ...(from === undefined ? {} : { from }), known: known(p) });
  }
  return brought;
}

/** Whether the lockfile brings exactly what the owner said yes to. */
export const sameBrought = (a: readonly Brought[], b: readonly Brought[]): boolean => {
  const bare = (list: readonly Brought[]) => list.map(({ known: _, ...rest }) => rest);
  return isDeepStrictEqual(bare(a), bare(b));
};

/** As the card names them; what moves a version in use is never among the known. */
export function broughtOnCard(list: readonly Brought[] = []): { brings?: string[]; bringsKnown?: string[] } {
  const say = (b: Brought) =>
    b.from === undefined || b.from === b.version ? `${b.name}@${b.version}` : `${b.name} ${b.from} → ${b.version}`;
  const plain = (b: Brought) => b.known && b.from === undefined;
  const brings = [...new Set(list.filter((b) => !plain(b)).map(say))];
  const bringsKnown = [...new Set(list.filter(plain).map(say))];
  return { ...(brings.length ? { brings } : {}), ...(bringsKnown.length ? { bringsKnown } : {}) };
}

/** The card's sentence about them, in English as the rest of that card. */
export function broughtText(args: Record<string, unknown>): string {
  const list = (key: string) => (Array.isArray(args[key]) ? (args[key] as unknown[]).map(String) : []);
  const moves = list('brings').filter((b) => b.includes(' → '));
  const adds = list('brings').filter((b) => !b.includes(' → '));
  const known = list('bringsKnown');
  return [
    moves.length ? ` It also changes: ${moves.join(', ')}.` : '',
    adds.length ? ` It also brings: ${adds.join(', ')}.` : '',
    known.length ? ` In use in another repository already: ${known.join(', ')}.` : '',
  ].join('');
}
