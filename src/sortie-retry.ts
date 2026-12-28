const OWN_WORK = 'Only your own requests can be sent again; NERV tries its own work again by itself.';

/** F-257-T01: throws why a request cannot be sent again, by what the ledger has of the request itself. */
export function checkSendAgain(
  sortie: { source: string; title: string; status: string },
  ownSources: readonly string[],
): void {
  if (!ownSources.includes(sortie.source)) throw new Error(OWN_WORK);
  if (sortie.status !== 'failed') throw new Error('Only a failed sortie can be sent again.');
  // F-137-T03: only the prune leaves a request without its title, and then its values are gone too.
  if (!sortie.title) throw new Error('What this request said is no longer kept: ask for it again.');
}

/**
 * Throws why the failed action itself cannot be sent again. A queue's action carries the owner's source, and only its
 * approval says that the queue's grant decided it. A queue's setting never goes through a card.
 */
export function checkActionAgain(approvedBy: string | null, ownerSetting: boolean): void {
  if (approvedBy?.startsWith('grant:')) throw new Error(OWN_WORK);
  if (ownerSetting) throw new Error('Only the owner sets a queue, on the page or the phone.');
}

/** F-257-T02: `again` for the sortie's story when `failedAction` finds what to send; it throws why not. */
export function sendableAgain(failedAction: () => object | null): { again?: true } {
  try {
    return failedAction() ? { again: true } : {};
  } catch {
    return {};
  }
}
