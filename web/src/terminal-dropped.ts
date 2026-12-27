import type { Language } from './language.ts';

type Words = ReturnType<Language['t']>;

/** Files looked for in one drop. */
const MAX_DROPPED = 20;

/** F-174-T04: what to ask the base about each file of a drop, and what is said of those left out. */
export function droppedFiles(all: DataTransferItem[], t: Pick<Words, 'tmDropFolder' | 'tmDropMany'>) {
  const items = all.slice(0, MAX_DROPPED);
  // Read now: they are gone once the drop's event is over.
  const files = items.flatMap((i) => (i.webkitGetAsEntry()?.isDirectory ? [] : (i.getAsFile() ?? [])));
  const said = new Set<string>();
  if (files.length < items.length) said.add(t.tmDropFolder);
  if (items.length < all.length) said.add(t.tmDropMany.replace('{n}', String(MAX_DROPPED)));
  const asks = files.map(({ name, size, lastModified }) => ({
    name,
    ask: JSON.stringify({ name, size, modified: lastModified }),
  }));
  return { asks, said };
}
