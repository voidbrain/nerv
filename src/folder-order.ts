import type { SavedWindow } from './terminal-view.ts';

/**
 * F-174-T92: where a new window of the Coding page starts, and in which order its folder lists stand. A place is one of
 * the Files window's (src/files.ts): `project:relay/fix` is the terminals' folder `relay/fix`.
 */
export interface Place {
  place: string;
  path: string;
}

/** What a window without a folder has in its place, and NERV's own data in the Database window. */
const NONE = new Set(['files', 'database', 'git', 'nerv']);
/** The folders of the home folder that the Files window has places for. */
const HOME_FOLDERS = ['Desktop', 'Downloads', 'Documents'];
const MAX_USED = 10;
/** A folder of another computer (src/remote-files.ts): only the owner's own click asks something there. */
const isRemote = (place: string): boolean => place.startsWith('ssh:');

/** The terminals' and the Git window's name of a place; empty when it is no project's. */
export const projectOf = (place: string): string => (place.startsWith('project:') ? place.slice(8) : '');

/** Where a window works, for the next one to start there; null when it has no folder that another kind could show. */
export function placeOfWindow(w: SavedWindow): Place | null {
  if (w.host) return null;
  if (w.show === 'files' || w.show === 'file' || w.show === 'database') {
    if (NONE.has(w.folder) || isRemote(w.folder)) return null;
    const path = w.path ?? '';
    if (w.show === 'files') return { place: w.folder, path };
    return { place: w.folder, path: w.show === 'file' ? path.slice(0, Math.max(0, path.lastIndexOf('/'))) : '' };
  }
  if (w.folder.startsWith('install/') || (w.show === 'git' && NONE.has(w.folder))) return null;
  const path = w.within ?? '';
  if (w.folder !== 'home') return { place: `project:${w.folder}`, path };
  const [first, ...rest] = path.split('/');
  return HOME_FOLDERS.includes(first!)
    ? { place: first!.toLowerCase(), path: rest.join('/') }
    : { place: 'home', path };
}

/** `last` is where the owner was last; `there` says whether a project's folder still is. */
export function startPlace(
  last: Place | null,
  recent: readonly string[],
  there: (project: string) => boolean,
  projectsOnly = false,
): Place | null {
  const fits = ({ place }: Place) => (projectOf(place) ? there(projectOf(place)) : !projectsOnly && !isRemote(place));
  return [...(last ? [last] : []), ...recent.map((place) => ({ place, path: '' }))].find(fits) ?? null;
}

/** The last places used on this device with one more, the newest first. */
export const used = (recent: readonly string[], place: string): string[] =>
  [place, ...recent.filter((x) => x !== place)].slice(0, MAX_USED);

/** Folders by their terminals' name; `open` has one for each window. */
export interface FolderUse {
  open: readonly string[];
  working: readonly string[];
  recent: readonly string[];
  done: readonly string[];
}
export type FolderGroup = keyof FolderUse | 'rest';

/** `own` is the folder of the window that asks, which counts as open only when another window has it too. */
export function foldersInOrder<T extends { id: string }>(
  folders: readonly T[],
  use: FolderUse,
  own = '',
): { folder: T; group: FolderGroup }[] {
  const mine = use.open.indexOf(own);
  const open = use.open.filter((_, i) => i !== mine);
  const left = new Map(folders.map((f) => [projectOf(f.id) || f.id, f]));
  const take = (group: FolderGroup, ids: readonly string[]) =>
    ids.flatMap((id) => {
      const folder = left.get(id);
      left.delete(id);
      return folder ? [{ folder, group }] : [];
    });
  const first = [...take('open', open), ...take('working', use.working), ...take('recent', use.recent)];
  const done = new Set(use.done);
  const last = take(
    'done',
    [...left.keys()].filter((id) => done.has(id)),
  );
  return [...first, ...take('rest', [...left.keys()]), ...last];
}
