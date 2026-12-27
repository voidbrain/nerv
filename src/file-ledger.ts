/** F-174-T15: the ledger's side of a save on the Coding page: which file, how long and from where. Never its text. */
import type { FileSave } from './files-view.ts';
import type { Ledger } from './ledger.ts';
import { OWNER_SOURCE } from './store.ts';

/** Writes one save down and answers its sortie. */
export function recordFileSave(ledger: Ledger, { sortieId, ...save }: FileSave): string {
  const id = sortieId ?? ledger.openSortie(OWNER_SOURCE, `Files: ${save.label}`.slice(0, 200), 'trusted');
  ledger.note(id, 'file.save', save);
  if (!sortieId) ledger.close(id, 'done');
  return id;
}
