/**
 * Alone in this file: the dashboard's code reaches the senders' types (src/lander.ts), and src/notice-levels.ts would
 * bring the whole server into its build.
 *
 * F-249 (owner 2026-12-22): how much a notice NERV sends unasked matters (docs/design/telegram-notice-levels.md lists
 * each one). At or above the owner's setting it goes to the phone and Telegram at once, as before; below it, to neither:
 * info waits for the daily digest, debug stays in the inbox. The level is written with the inbox item, so push and
 * Telegram read one decision. An item with no level (an approval card, a reminder, a sender that names none) is sent at
 * once: a missing level never hides a notice.
 */
export type NoticeLevel = 'important' | 'info' | 'debug';
