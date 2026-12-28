/** F-257-T01: throws why a request cannot be sent again, by what the ledger has of the request itself. */
export function checkSendAgain(
  sortie: { source: string; title: string; status: string },
  ownSources: readonly string[],
): void {
  if (!ownSources.includes(sortie.source))
    throw new Error('Only your own requests can be sent again; NERV tries its own work again by itself.');
  if (sortie.status !== 'failed') throw new Error('Only a failed sortie can be sent again.');
  // F-137-T03: only the prune leaves a request without its title, and then its values are gone too.
  if (!sortie.title) throw new Error('What this request said is no longer kept: ask for it again.');
}

/** F-257-T02: `again` for the sortie's story when `failedAction` finds what to send; it throws why not. */
export function sendableAgain(failedAction: () => object | null): { again?: true } {
  try {
    return failedAction() ? { again: true } : {};
  } catch {
    return {};
  }
}
