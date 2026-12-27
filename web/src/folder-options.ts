import type { ComboboxOption } from '@voidbrain/bricks/components';
import { foldersInOrder, projectOf, type FolderGroup } from '../../src/folder-order.ts';
import type { Language } from './language.ts';
import type { TerminalOpener } from './terminal-opener.ts';

/**
 * F-174-T92: the folders of a picker, those in use first, for Bricks' combobox. A main checkout says that it is one;
 * `own` is the place of the window that asks, `more` what else its label says.
 */
export function folderOptions(
  places: readonly { id: string; label: string }[],
  opener: TerminalOpener,
  t: ReturnType<Language['t']>,
  own = '',
  more: (id: string) => string = () => '',
): ComboboxOption[] {
  const groups: Record<FolderGroup, string> = {
    open: t.foOpen,
    working: t.foWorking,
    recent: t.foRecent,
    rest: t.foRest,
    done: t.foDone,
  };
  const mains = opener.mains();
  return foldersInOrder(places, opener.use(), projectOf(own) || own).map(({ folder: { id, label }, group }) => ({
    value: id,
    label: [label, mains.has(projectOf(id) || id) && t.gitPrimary, more(id)].filter(Boolean).join(' · '),
    group: groups[group],
  }));
}
