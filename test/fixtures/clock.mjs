// @ts-check
// B-347: a browser test that plans from today (owner sessions at 19:00, the nights, the current week) reads one fixed
// clock instead of the machine's, so it passes on any day and hour and in any time zone. The clock starts on a Monday
// morning (Monday in Rome, UTC and Los Angeles alike) and keeps ticking from there.
const MONDAY_MORNING = Date.parse('2026-12-07T10:00:00Z');

/** Moves `Date` (new Date() and Date.now()) by `shift` ms; dates built from a value are left alone. */
function shiftClock(/** @type {number} */ shift) {
  const RealDate = Date;
  // @ts-expect-error: Date() called as a function (a string) is left alone
  globalThis.Date = class extends RealDate {
    /** @param {any[]} a */
    constructor(...a) {
      if (a.length === 0) super(RealDate.now() + shift);
      // @ts-ignore: the same arguments Date takes
      else super(...a);
    }
    static now() {
      return RealDate.now() + shift;
    }
  };
}

/**
 * Pins this process's clock (the test's own dates and the server, which runs in it) and returns the same clock as a
 * script for `Page.addScriptToEvaluateOnNewDocument` (or a child process's `--import data:text/javascript,…`): the
 * same shift from the machine's clock, so the page, the server and a child agree on today. Call it once per file.
 * `at` is another moment to start from.
 */
export function pinClock(at = MONDAY_MORNING) {
  const shift = at - Date.now();
  shiftClock(shift);
  return `(${shiftClock.toString()})(${shift});`;
}
