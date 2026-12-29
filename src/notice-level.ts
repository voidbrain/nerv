/**
 * Alone in this file: the dashboard's code reaches the senders' types (src/lander.ts), and src/notice-levels.ts would
 * bring the whole server into its build.
 *
 * F-249 (owner 2026-12-22): how much a notice NERV sends unasked matters (docs/design/telegram-notice-levels.md lists
 * each one). At or above the owner's setting it goes to the phone and Telegram at once, as before; below it, to neither:
 * info waits for the daily digest, debug stays in the inbox. The level is written with the inbox item, so push and
 * Telegram read one decision. `urgent` (F-249-T03, owner 2026-12-23) is important and also comes in quiet hours: a timer
 * the owner set, an attack, a serious alarm, NERV down; everything else waits for the morning. An item with no level (an approval card, a reminder, a sender that names none) is sent at
 * once by day, and waits at night: a missing level never hides a notice and never wakes the owner.
 */
export type NoticeLevel = 'urgent' | 'important' | 'info' | 'debug';

/** What a sender says with its notice: a level, or inbox only. Never neither: its type is the check. */
export type NoticeWay = { level: NoticeLevel; inboxOnly?: boolean } | { inboxOnly: true; level?: NoticeLevel };
