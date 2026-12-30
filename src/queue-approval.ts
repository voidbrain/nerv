/** Who may propose a queue's approval, or the Sync Ratio threshold's, and whose yes counts (src/store-sorties.ts). Plain TypeScript. */

/** F-185-T31: the queue change Misato may propose, which waits for the owner's card. */
export const QUEUE_CHANGE = 'queue.change';

/**
 * F-268-T03: the queue's setting is approved only by the owner's own Save (page, phone, or the card he approved there),
 * which `Store.saveQueueSetting` writes; the queue cards from before it approve nothing any more.
 */
const OWNER_SETTING_ONLY = new Set(['queue.set', 'queue.go_on', 'queue.allow', 'queue.allow_night']);

/** F-110-T08: only `Store.changeSyncThreshold` makes its card, which the owner answers on the page or the phone. */
export const LOWER_SYNC = 'policy.lower_sync';

/** Whether `tool` may be proposed; `here`: for this base, by this base. Another base neither asks for a queue nor is asked. */
export const mayAskQueue = (tool: string, here: boolean): boolean =>
  !OWNER_SETTING_ONLY.has(tool) && tool !== LOWER_SYNC && (tool !== QUEUE_CHANGE || here);

/** Why `tool` may not be proposed. */
export const askRefusal = (tool: string): string =>
  tool === LOWER_SYNC
    ? 'Only the owner lowers the Sync Ratio threshold, with its setting.'
    : 'Only the owner sets a queue, on the page or the phone.';

/** Why an approval of `tool` does not count here, in English and Italian. */
export const approveRefusal = (tool: string): [en: string, it: string] =>
  tool === LOWER_SYNC
    ? [
        'The Sync Ratio threshold is lowered only on the page or the phone; here it can only be rejected.',
        'La soglia del Sync Ratio si abbassa solo sulla pagina o sul telefono; qui si può solo rifiutare.',
      ]
    : [
        'A queue is approved only on the page or the phone; here it can only be rejected.',
        'Una coda si approva solo sulla pagina o sul telefono; qui si può solo rifiutare.',
      ];

/** Whether an approval from `source` counts for `tool`: 'dashboard' is the signed-in page and the paired phone. */
export const mayApproveQueue = (tool: string, source: string): boolean =>
  tool === QUEUE_CHANGE || tool === LOWER_SYNC
    ? source === 'dashboard'
    : !OWNER_SETTING_ONLY.has(tool) || /^owner-setting:(page|phone|card)$/.test(source);
