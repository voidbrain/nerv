/** Who may propose a queue's approval, and whose yes counts (src/store-sorties.ts). Plain TypeScript. */

/** F-185-T31: the queue change Misato may propose, which waits for the owner's card. */
export const QUEUE_CHANGE = 'queue.change';

/**
 * F-268-T03: the queue's setting is approved only by the owner's own Save (page, phone, or the card he approved there),
 * which `Store.saveQueueSetting` writes; the queue cards from before it approve nothing any more.
 */
const OWNER_SETTING_ONLY = new Set(['queue.set', 'queue.go_on', 'queue.allow', 'queue.allow_night']);

/** Whether `tool` may be proposed; `here`: for this base, by this base. Another base neither asks for a queue nor is asked. */
export const mayAskQueue = (tool: string, here: boolean): boolean =>
  !OWNER_SETTING_ONLY.has(tool) && (tool !== QUEUE_CHANGE || here);

/** Whether an approval from `source` counts for `tool`: 'dashboard' is the signed-in page and the paired phone. */
export const mayApproveQueue = (tool: string, source: string): boolean =>
  tool === QUEUE_CHANGE
    ? source === 'dashboard'
    : !OWNER_SETTING_ONLY.has(tool) || /^owner-setting:(page|phone|card)$/.test(source);
