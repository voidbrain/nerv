/**
 * B-651-T03: which version of a package a repair asks for, and which packages Dependabot has an open pull request for.
 * What npm and GitHub say is data from outside: only names, versions and numbers are taken from it. Plain TypeScript.
 */
import { PUBLIC_REGISTRY } from './package-install.ts';
import type { GhRun } from './released-prerequisites.ts';

/** A version is taken a week after its release (owner 2026-12-29, .github/dependabot.yml). */
const WAIT_MS = 7 * 24 * 3_600_000;

export interface Published {
  version: string;
  at: string;
  deprecated: boolean;
}
export type NpmVersions = (name: string) => Promise<Published[]>;

export const npmVersions: NpmVersions = async (name) => {
  const r = await fetch(`${PUBLIC_REGISTRY}/${name.replace('/', '%2F')}`, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`npm answered ${r.status}`);
  const { time, versions } = (await r.json()) as {
    time: Record<string, string>;
    versions: Record<string, { deprecated?: unknown }>;
  };
  return Object.entries(versions).map(([version, v]) => ({
    version,
    at: time[version] ?? '',
    deprecated: !!v.deprecated,
  }));
};

export const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** Versions that promise to fit each other: the same major one, below 1.0.0 the same minor one. */
const line = (version: string) => /^(?:0\.\d+|\d+)/.exec(version)?.[0];

/** The newest version that repairs it and is a week old; with none, the first that repairs it: a repair does not wait. */
export function versionToAsk(fixed: string, published: readonly Published[], now: Date): string {
  return published
    .filter((p) => /^\d+\.\d+\.\d+$/.test(p.version) && !p.deprecated && line(p.version) === line(fixed))
    .filter((p) => now.getTime() - Date.parse(p.at) >= WAIT_MS)
    .reduce((best, p) => (newer(p.version, best) ? p.version : best), fixed);
}

export interface PackagePr {
  number: number;
  name: string;
  to: string;
}
/** Dependabot's own sentences: the title of one update, and a line for each package in the text. */
const UPDATES = [
  /\bbump (\S+) from \S+ to (\d[\w.+-]*)/gi,
  /^Bumps \[([^\]]+)\]\([^)]*\) from \S+ to (\d[\w.+-]*)/gm,
  /^Updates `([^`]+)` from \S+ to (\d[\w.+-]*)/gm,
];

/** What the open pull requests of Dependabot bring, by package. */
export async function dependabotPrs(gh: GhRun, repo: string): Promise<PackagePr[]> {
  const ask = ['--state', 'open', '--author', 'app/dependabot', '--limit', '100', '--json', 'number,title,body'];
  const list = JSON.parse(await gh(['pr', 'list', '--repo', repo, ...ask])) as {
    number: number;
    title?: string;
    body?: string;
  }[];
  return list.flatMap(({ number, title = '', body = '' }) =>
    [title, body].flatMap((text, i) =>
      UPDATES.slice(i, i ? undefined : 1).flatMap((said) =>
        [...text.matchAll(said)].map((m) => ({ number, name: m[1]!, to: m[2]!.replace(/\.$/, '') })),
      ),
    ),
  );
}
