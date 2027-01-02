/** F-174-T13: what the base tells the Coding page about folders and files (src/files.ts). */
import type { CodingJobSummary } from './coding-job-output.ts';

export interface FilePlace {
  id: string;
  label: string;
  /** Repositories and worktrees stand together under one heading, and so do the saved SSH hosts (F-174-T26). */
  group?: 'projects' | 'hosts';
  /** F-174-T67: primary checkouts take no uploads. */
  readOnly?: true;
}
/** F-174-T67: largest file uploaded into a folder from the Files window (5 MiB). */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** F-174-T67: what an upload answers once the file is in place. */
export interface FileUploaded {
  name: string;
  path: string;
  size: number;
  version: string;
  /** Tools run what is in it by themselves, as `FileRead` says of a file that is edited. */
  tools?: true;
}
/** F-174-T67: what the page says of a file before an upload takes its place. */
export interface FileInPlace {
  /** It can be run, and so can the one that replaces it. */
  runs?: true;
  tools?: true;
}
/** B-655: what the base adds to a path it does not show, when Finder on this Mac can. */
export interface FinderOffer {
  finder?: true;
}
export interface FileListing {
  /** On another computer also a file's size, the day of the last change (2026-12-27), and links, which do not open. */
  entries: { name: string; kind: 'file' | 'folder' | 'link'; size?: number; day?: string }[];
  /** There are more than are listed. */
  more: boolean;
  /** The folder's whole path on another computer. */
  at?: string;
}
/** F-174-T15: why a file of a project is shown and not edited. */
export type FileLocked = 'read-only' | 'packages' | 'protected' | 'line-ends';
export interface FileShown {
  text: string;
  hidden: boolean;
  /** F-174-T15: names the bytes that were read, for the save. Only a file that can be edited here has it. */
  version?: string;
  locked?: FileLocked;
  /** Tools on this Mac or on GitHub run by themselves what stands in it. */
  tools?: true;
}
export type FileRead = { name: string } & (FileShown | { missing: 'binary' | 'large' | 'database'; size?: number });

/** B-647-T06: one way to read a path that a program printed in a terminal, and where the first that is there stands. */
export interface LinkTarget {
  target: string;
  line?: number;
}
export type FileLinked = { place: string; path: string } & ({ kind: 'folder' } | { kind: 'file'; line?: number });
/** B-647-T06: a picture's type and its bytes in base64, or why there is none. */
export type FilePicture = { name: string } & (
  { type: string; data: string } | { missing: 'binary' | 'large'; size?: number }
);
/** B-647-T06: a name or an address to show: a character that turns the direction of the text is written out. */
export const shownName = (name: string): string =>
  name.replace(
    /\p{Bidi_Control}/gu,
    (c) => `\u2039U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}\u203A`,
  );
/** B-647-T06: files that are shown as a page; by name, since the text of any file could be one. */
export const isMarkdown = (path: string): boolean => /\.(?:md|markdown)$/i.test(path);
export const isHtml = (path: string): boolean => /\.html?$/i.test(path);
export const isPicture = (path: string): boolean => /\.(?:png|jpe?g|gif|webp)$/i.test(path);

/** F-174-T15: what the ledger keeps of a save: the project, the path in it and the new length in bytes; never the text. */
export interface FileSaved {
  label: string;
  path: string;
  size: number;
  device: string;
  ok: boolean;
}
export interface FileSave extends FileSaved {
  /** The sortie of an earlier save in the same project, which this one joins. */
  sortieId?: string;
}

/** F-174-T15: whether a coding job runs in this place's folder now (`<repo>.worktrees/job-<job>`). */
export const jobWorksIn = (
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'worktreeJob' | 'state'>[],
  place: string,
): boolean => jobs.some((j) => j.state === 'running' && place === `project:${j.repoId}/job-${j.worktreeJob}`);

/** The places of the Files window that are folders of the home folder; their names are the Mac's own. */
export const HOME_PLACES: Record<string, string> = {
  desktop: 'Desktop',
  downloads: 'Downloads',
  documents: 'Documents',
};

/**
 * The folder a terminal opens in for one of the Files window; null for a place no terminal opens in, such as NERV's
 * installed folder (F-174-T83) or another computer's.
 */
export function terminalFolder({
  place,
  path,
}: {
  place: string;
  path: string;
}): { folder: string; within: string } | null {
  if (place.startsWith('project:')) return { folder: place.slice('project:'.length), within: path };
  if (place !== 'home' && !Object.hasOwn(HOME_PLACES, place)) return null;
  return { folder: 'home', within: [HOME_PLACES[place], path].filter(Boolean).join('/') };
}
