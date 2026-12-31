import type { Language } from './language.ts';

type Words = ReturnType<Language['t']>;

/** Files and folders looked for in one drop. */
const MAX_DROPPED = 20;
/** As many names as the base takes (`readDropped`). */
const MAX_CHILDREN = 30;
/** A folder on a dead disk may never tell what is in it. */
const READ_MS = 2000;

export interface DropAsk {
  name: string;
  /** What to send to the base. */
  ask: string;
  /** Only its name tells it: the owner is asked even about a single match. */
  unsure?: boolean;
}

/** Names in a folder: enough to tell it from another with the same name. Nothing in it is opened. */
async function namesIn(folder: FileSystemDirectoryEntry): Promise<{ children: string[]; whole: boolean }> {
  const reader = folder.createReader();
  const children: string[] = [];
  const late = new Promise<never>((_, fail) => setTimeout(fail, READ_MS));
  try {
    while (children.length <= MAX_CHILDREN) {
      const next = new Promise<FileSystemEntry[]>((done, fail) => reader.readEntries(done, fail));
      const some = await Promise.race([next, late]);
      if (!some.length) return { children, whole: true };
      children.push(...some.map((e) => e.name).filter((name) => !name.startsWith('.')));
    }
  } catch {
    // What is known so far has to do.
  }
  return { children: children.slice(0, MAX_CHILDREN), whole: false };
}

/** F-174-T04, B-654: what to ask the base about each file and folder of a drop, in their order, and what is said. */
export function droppedItems(all: DataTransferItem[], t: Pick<Words, 'tmDropMany'>) {
  // Read now: they are gone once the drop's event is over.
  const items = all.slice(0, MAX_DROPPED).map((i) => ({ entry: i.webkitGetAsEntry(), file: i.getAsFile() }));
  const said = new Set<string>();
  if (items.length < all.length) said.add(t.tmDropMany.replace('{n}', String(MAX_DROPPED)));
  const asks = items.map(async ({ entry, file }): Promise<DropAsk[]> => {
    if (entry?.isDirectory) {
      const { name } = entry;
      const inside = await namesIn(entry as FileSystemDirectoryEntry);
      return [{ name, ask: JSON.stringify({ name, ...inside }), unsure: !inside.children.length }];
    }
    if (!file) return [];
    const { name, size, lastModified } = file;
    return [{ name, ask: JSON.stringify({ name, size, modified: lastModified }) }];
  });
  return { asks: Promise.all(asks).then((each) => each.flat()), said };
}
