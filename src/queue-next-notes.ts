/**
 * B-445-T05, B-445-T07: what a freeze says of the reads it could not finish: a PR that changes more files than GitHub
 * lists, a repository whose merged work was not read, and one whose open PR list was cut or not read.
 */
export function unreadNotes(
  cutFiles: readonly { ref: string; repo: string }[],
  unread: readonly { repo: string; why: string }[],
  openUnread: readonly { repo: string; why?: string; cut?: number }[],
): string[] {
  return [
    ...cutFiles.map(
      (pr) => ` ${pr.ref} of ${pr.repo} changes more files than GitHub lists: some steps were not checked against it.`,
    ),
    ...unread.map((u) => ` The merged work of ${u.repo} could not be read (${u.why}): its steps go in as normal jobs.`),
    ...openUnread.map((u) =>
      u.cut
        ? ` The open PR list of ${u.repo} was cut at ${u.cut}: its steps were not checked against the PRs after them.`
        : ` The open PRs of ${u.repo} could not be read (${u.why}): its steps were not checked against them.`,
    ),
  ];
}
