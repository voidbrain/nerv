/**
 * B-516-T14: which `gh` NERV starts, and whether a newer one is in another known tool folder. NERV never switches by
 * itself: which program holds the GitHub sign-in stays the owner's choice.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gitCommandEnv } from './tool-path.ts';

interface GhInstall {
  version: string;
  folder: string;
}

export interface GhVersionReport {
  /** The first gh on the PATH of NERV's commands; null when there is none or it does not answer. */
  used: GhInstall | null;
  /** The newest gh in another folder, when it is newer than `used`. */
  newer: GhInstall | null;
}

/** Runs a gh and returns what it prints. */
export type GhVersionRunner = (binary: string, args: string[], options: { timeout: number }) => Promise<string>;

const runGh: GhVersionRunner = async (binary, args, { timeout }) =>
  (await promisify(execFile)(binary, args, { encoding: 'utf8', timeout, windowsHide: true })).stdout;

/** Reads every gh on the PATH of NERV's commands, which ends with the known tool folders. Never throws. */
export async function readGhVersion(
  env: NodeJS.ProcessEnv = gitCommandEnv(),
  run: GhVersionRunner = runGh,
): Promise<GhVersionReport> {
  const name = process.platform === 'win32' ? 'gh.exe' : 'gh';
  // By its real file: Homebrew's folder and a link to it are one gh.
  const found = new Map<string, string>();
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const file = join(dir, name);
    try {
      await access(file, constants.X_OK);
      const real = await realpath(file);
      if (!found.has(real)) found.set(real, file);
    } catch {
      // No gh in this folder.
    }
  }
  const installs = await Promise.all(
    [...found.values()].map(async (file) => {
      const said = await run(file, ['--version'], { timeout: 5_000 }).catch(() => '');
      return { version: /gh version (\d+\.\d+\.\d+)/.exec(said)?.[1] ?? '', folder: dirname(file) };
    }),
  );
  const used = installs[0];
  if (!used?.version) return { used: null, newer: null };
  const newest = installs.reduce((a, b) => (b.version.localeCompare(a.version, 'en', { numeric: true }) > 0 ? b : a));
  return { used, newer: newest === used ? null : newest };
}
