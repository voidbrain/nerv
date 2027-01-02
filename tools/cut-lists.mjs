// F-173-T75: a part is never shown as the whole. A list that is cut says so, with the number that is left. Copied from the
// project harness `core/tools/`. A project cuts its lists with `cut` and `cutLine`, and points `cutListProblems` at them in a test:
//   cutListProblems([{ name: 'late orders', limit: 5, render: (count) => theListFor(count) }])
// where `render(count)` is the text the project shows for a list of `count` items.

/** The first `limit` items, and how many are left. */
export const cut = (items, limit) => ({ shown: items.slice(0, limit), left: Math.max(0, items.length - limit) });

/** The line that says what is left; empty when nothing is. */
export const cutLine = (left, noun = '') => (left > 0 ? `… and ${left} more${noun ? ` ${noun}` : ''}` : '');

/** One problem for each list that, cut, does not say the number that is left. `limit` is the project's own. */
export function cutListProblems(lists) {
  const problems = [];
  for (const { name, limit, render } of lists) {
    if (!String(render(limit + 1)).trim()) {
      problems.push(`${name}: shows nothing`);
      continue;
    }
    // two different numbers, so that one that happens to be in an item's name does not pass
    const missed = [2, 7].find(
      (left) => !new RegExp(`(?<![\\w-])${left}(?![\\w-])`).test(String(render(limit + left))),
    );
    if (missed) problems.push(`${name}: cut by ${missed}, it does not say that ${missed} are left`);
  }
  return problems;
}
