/** F-241-T05: whether an approval still holds for a newer commit of its pull request. Plain TypeScript. */

/**
 * F-241-T05 (owner decision F-241-T04): every commit after `head` merges the base branch into the PR, by its title
 * ("Merge branch 'main' into …", GitHub's Update branch), and the last one is the PR's head. False when `head` is not
 * among them. A title proves nothing, so the change is compared too (`sameChange`). The one place that says so.
 */
export function onlyBaseMerged(
  commits: readonly { oid: string; headline: string }[],
  head: string,
  last: string,
  base: string,
): boolean {
  const at = commits.findIndex((c) => c.oid === head);
  if (at < 0 || at === commits.length - 1 || commits.at(-1)?.oid !== last) return false;
  const titles = [`branch '${base}'`, `branch 'origin/${base}'`, `remote-tracking branch 'origin/${base}'`];
  return commits.slice(at + 1).every((c) => titles.some((t) => c.headline.startsWith(`Merge ${t}`)));
}

/**
 * Whether a PR changes the same at two of its commits, from GitHub's diff of each against the base: every file and every
 * line, added, removed or beside them. A line ends at a line feed alone, as for Git: `^` and `$` stop at other characters
 * too, and what stands after one would not be compared. Where a line stands may differ; of a file with no text, its content may not.
 */
export function sameChange(a: string, b: string): boolean {
  const own = (diff: string) =>
    diff
      .split(/(?<=^|\n)(?=diff --git )/)
      .map((f) => (/(?:^|\n)(?:Binary files |GIT binary patch)/.test(f) ? f : f.replace(/(?<=^|\n)index [^\n]*/, '')))
      .join('')
      .replace(/(?<=^|\n)@@ [^\n]*/g, '@@');
  return a !== '' && own(a) === own(b);
}
