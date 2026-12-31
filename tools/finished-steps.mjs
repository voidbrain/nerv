// F-173-T39: the mistakes a reader found in finished steps; check:work (work-items.mjs) refuses each on a step the
// branch adds or changes. Copied from the project harness `core/tools/`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

// The newest dated acceptance line is the step's evidence.
// ctx.exists(path): is it a file of the repository; ctx.parentArchived: the record is closed into docs/archive.
// No work: nothing, none, the CI and the merge.
const CI_MERGE = String.raw`(?:the )?(?:green )?CI(?: and (?:the )?merge)?|(?:the )?merge(?: on (?:green )?CI)?`;
const LEFT_WORK = new RegExp(
  String.raw`(?<!\bthe )\b(?:[Ll]eft|Open): *(?!(?:${CI_MERGE}|[Nn]othing|[Nn]one)\.?(?:$|\s*\d{4}-))(\S.*)`,
);
// F-173-T96: what to do about hours and work that do not fit "implemented".
const DO =
  'when only somebody else\'s check is left: "Left: CI" or nothing, and agentHours to 0; when a builder has work: the status "planned", with what it takes';
// The path of a picture after "approved" or "mock", without the backticks, brackets or quotes round it.
const PICTURE = /\b(?:approved|mock)\b[^\n]*?([^\s`'"‘’“”()[\]<>]+\.(?:png|jpe?g|webp|gif|svg))\b/i;
/** A line where each Markdown link is its target: its text may be the file name alone. */
const targets = (line) => line.replace(/\[[^\]]*\]\(\s*<?([^\s)>]+)[^)]*\)/g, ' $1 ');
export function finishedStepMistakes(t, ctx = {}) {
  const found = [];
  const lines = (t.acceptance ?? []).filter((a) => /^\d{4}-\d{2}-\d{2}\b/.test(a));
  const newest = lines.length ? lines.reduce((a, b) => (b.slice(0, 10) >= a.slice(0, 10) ? b : a)) : '';
  const settledStep = ['verified', 'closed'].includes(t.status);
  if (ctx.parentArchived && !settledStep)
    found.push(`${t.id}: open, and ${t.parent} is archived: reopen the record or open a new one`);
  if (t.status !== 'implemented' && !settledStep) return found;
  const left = LEFT_WORK.test(newest);
  if (t.status === 'implemented' && newest) {
    if (left)
      found.push(
        `${t.id}: implemented, and its newest dated line still says "Left:" or "Open:" with work after it: ${DO}`,
      );
    const hours = t.effort?.agentHours ?? 0;
    if (hours > 0 && !left) found.push(`${t.id}: implemented with ${hours} agent hours and nothing left: ${DO}`);
    if (hours === 0 && left && !(t.effort?.ownerHours > 0))
      found.push(`${t.id}: implemented with 0 agent hours and work left: ${DO}`);
  }
  for (const line of lines) {
    if (!t.effort?.ownerKind && !t.ownerLink && /\bowner\b/i.test(line) && /\?/.test(line))
      found.push(
        `${t.id}: asks the owner a question in prose: give the step effort.ownerKind and ownerLink, or a step of its own`,
      );
    if (/\bonce [^.;"]+? (?:ships|is shipped)\b/i.test(line) && !(t.dependsOn ?? []).length)
      found.push(`${t.id}: says it uses something once that ships, and no step waits on it in dependsOn`);
    const picture = PICTURE.exec(targets(line))?.[1];
    if (picture && (/^(?:[a-z]+:|\/|~|\.\.)/i.test(picture) || !(ctx.exists ?? (() => true))(picture)))
      found.push(
        `${t.id}: the approved picture ${picture} is not a file of the repository: commit it and cite its path`,
      );
  }
  return found;
}
// The steps this branch adds or changes, against the merge base: committed, not committed and new. Every step when git
// cannot say. Two questions for all steps together: one for each took 90 seconds in a project with many.
function changedSteps(root, config, tasks) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const base = git('merge-base', 'HEAD', 'origin/main');
  if (base.status !== 0 || !base.stdout.trim()) return tasks;
  const lists = [
    git('diff', '--name-only', '--no-renames', '--relative', '-z', base.stdout.trim(), '--', config.tasks),
    git('ls-files', '--others', '-z', '--', config.tasks),
  ];
  if (lists.some((l) => l.status !== 0)) return tasks;
  const changed = new Set(lists.flatMap((l) => l.stdout.split('\0')));
  return tasks.filter((t) => changed.has(posix.join(config.tasks, `${t.id}.json`)));
}
function finishedStepErrors(root, config, tasks) {
  const archiveDir = join(root, 'docs/archive');
  const archives = (existsSync(archiveDir) ? readdirSync(archiveDir) : [])
    .filter((f) => /^backlog-\d{4}\.md$/.test(f))
    .map((f) => readFileSync(join(archiveDir, f), 'utf8'));
  const archived = (id) =>
    !existsSync(join(root, config.records, `${id}.json`)) &&
    !existsSync(join(root, config.records, `${id}.md`)) &&
    archives.some((text) => new RegExp(`^#{2,4} .*\\b${id}(?![\\w-])`, 'm').test(text));
  return changedSteps(root, config, tasks).flatMap((t) =>
    finishedStepMistakes(t, { parentArchived: archived(t.parent), exists: (p) => existsSync(join(root, p)) }),
  );
}
/** Refuses a finished step that still has hours, and the mistakes of the steps this branch adds or changes. */
export function refuseMistakes(root, config, tasks) {
  // B-043: a verified or closed step has no remaining work; hours left on it keep counting in the totals.
  const doneWithHours = tasks
    .filter(
      (t) =>
        ['verified', 'closed'].includes(t.status) &&
        ((t.effort?.agentHours ?? 0) > 0 || (t.effort?.ownerHours ?? 0) > 0 || (t.effort?.days ?? 0) > 0),
    )
    .map((t) => t.id);
  if (doneWithHours.length)
    throw Error(
      `${doneWithHours.join(', ')}: verified or closed with remaining effort; set agentHours, ownerHours and days to 0 and record the actual (BACKLOG-RULES, estimates)`,
    );
  const finished = finishedStepErrors(root, config, tasks);
  if (finished.length) throw Error(finished.join('\n'));
}
