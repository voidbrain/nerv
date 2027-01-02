// F-173-T39: the mistakes a reader found in finished steps; check:work (work-items.mjs) refuses each on a step the
// branch adds or changes. Also what work:close and check:work ask where a record closes (F-173-T40, F-173-T41).
// Copied from the project harness `core/tools/`.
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
/** Does the step `id` wait on what the line names: its id stands in the line, or its title holds each word of the thing.
 * A step of another repository has no title here, and a thing without a name ("it") fits any: both are taken. */
function waitsOn(id, thing, line, tasks) {
  if (line.includes(id.split(':').at(-1))) return true;
  const title = (tasks ?? []).find((s) => s.id === id)?.title?.toLowerCase();
  const words = thing
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3);
  return !title || words.every((w) => title.includes(w));
}
const QUOTED = /"[^"]*"|“[^”]*”/g;
const TO_OWNER = /\b(?:owner question|question (?:to|for) the owner|ask(?:s|ed|ing)? the owner)\b[^.?!"“]*$/i;
/** Does a line ask the owner something: the sentences with the owner in them that are a question. The owner's own words,
 * in quotation marks, are none; a quotation that a question to the owner opens is one. */
const questions = (line) =>
  line
    .replace(QUOTED, (q, at) => (TO_OWNER.test(line.slice(0, at)) ? q : ' '))
    .split(/(?<=[.?!])\s+/)
    .filter((s) => /\bowner\b/i.test(s) && /\?["”'’)\]]*(?:\s|$)/.test(s));
const DAY = /^\d{4}-\d{2}-\d{2}\b/;
// an answer the owner gave: nothing before the verb denies it or puts it off, and something other than nothing follows
const GAVE =
  /^(.*?\bowner\b.*?)\b(?:answered|said|decided|chose|approved|confirmed)\b(?!\W*(?:nothing|nobody|not yet|no word)\b)/i;
const NOT_GIVEN =
  /n['’]t\b|\b(?:not|never|no|nobody|nothing|none|neither|without|yet|until|unless|once|when|if|whether|before|after|as soon as|will|would|should|must|may|might|can|could|wait(?:s|ing)?|what|which)\b/i;
const NO_MATTER = new Set(
  'about answer answered question owner does should would could want wants wanted need needs have this that these those with from what which when where whether there then than them they will first also only skipped built missing'.split(
    ' ',
  ),
);
// the same of three letters, for a question that has no longer word
const SMALL = new Set(
  'the and for but not are was has had its can did yes who how why all any one two our his her you may see say let get put use now yet too off out via per own day'.split(
    ' ',
  ),
);
/** The words of a sentence that say what it is about, from `n` letters on. */
const matter = (sentence, n = 4) =>
  new Set(
    (sentence.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= n && !NO_MATTER.has(w) && !SMALL.has(w)),
  );
const STILL_OPEN = /\b(?:still|yet) (?:open|undecided|unanswered|unsettled)\b/i;
/** Is a later line the owner's answer to this question: a sentence that says so, and that names the question's day or
 * two of the words it is about (one, when it has no more). A question without a word of four letters or more is named by
 * all its words of three ("the red key", F-174-T24). What the answer means is for the reader. */
const answers = (line, question, asked) =>
  line
    .replace(DAY, '')
    .split(/(?<=[.?!])\s+/)
    .some((s) => {
      const before = GAVE.exec(s)?.[1];
      if (before === undefined || NOT_GIVEN.test(before) || /\?\s*$/.test(s) || STILL_OPEN.test(s)) return false;
      const long = matter(question);
      const about = long.size ? long : matter(question, 3);
      const shared = [...matter(s, 3)].filter((w) => about.has(w)).length;
      return s.includes(asked) || (about.size > 0 && shared >= (long.size ? Math.min(2, about.size) : about.size));
    });
export function finishedStepMistakes(t, ctx = {}) {
  const found = [];
  const lines = (t.acceptance ?? []).filter((a) => /^\d{4}-\d{2}-\d{2}\b/.test(a));
  const newest = lines.length ? lines.reduce((a, b) => (b.slice(0, 10) >= a.slice(0, 10) ? b : a)) : '';
  const settledStep = ['verified', 'closed'].includes(t.status);
  if (ctx.parentArchived && !settledStep)
    found.push(`${t.id}: open, and ${t.parent} is archived: reopen the record or open a new one`);
  // F-173-T84: a question to the owner (open steps too) needs both fields, or a step of its own that asks it.
  const asks = (s) => s.effort?.ownerKind && s.ownerLink;
  const askedElsewhere = (ctx.tasks ?? []).some((s) => s.id !== t.id && s.parent === t.parent && asks(s));
  const settled = (q, i) => lines.slice(i + 1).some((l) => answers(l, q, DAY.exec(lines[i])[0]));
  if (lines.some((l, i) => questions(l).some((q) => !settled(q, i))) && !asks(t) && !askedElsewhere)
    found.push(
      `${t.id}: asks the owner a question in prose: give the step effort.ownerKind and ownerLink, or a step of its own; when it was answered, a later line "the owner answered: …" that names what was asked, or its day`,
    );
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
    const once = /\bonce ([^.,;"]+?) (?:ships|is shipped)\b/i.exec(line)?.[1];
    if (once && !(t.dependsOn ?? []).some((id) => waitsOn(id, once, line, ctx.tasks)))
      found.push(`${t.id}: says it uses something once that ships, and no step waits on it in dependsOn`);
    const picture = PICTURE.exec(targets(line))?.[1];
    if (picture && (/^(?:[a-z]+:|\/|~|\.\.)/i.test(picture) || !(ctx.exists ?? (() => true))(picture)))
      found.push(
        `${t.id}: the approved picture ${picture} is not a file of the repository: commit it and cite its path`,
      );
  }
  return found;
}
/** The default branch on origin: .harness.json names it, else main. */
function mainOf(root) {
  let named;
  try {
    named = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).defaultBranch;
  } catch {
    /* no stamp: main */
  }
  return `origin/${named ?? 'main'}`;
}
// The steps this branch adds or changes, against the merge base: committed, not committed and new. Every step when git
// cannot say. Two questions for all steps together: one for each took 90 seconds in a project with many.
function changedSteps(root, config, tasks) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const base = git('merge-base', 'HEAD', mainOf(root));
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
    finishedStepMistakes(t, { parentArchived: archived(t.parent), exists: (p) => existsSync(join(root, p)), tasks }),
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

// a bot closes a step on its green merge: it knows no hours, and may change nothing but the step
export const byBot = (t) =>
  /derived closing|closed by NERV \(closing sweep\)/i.test(`${t.effort?.basis} ${(t.acceptance ?? []).join(' ')}`);

/** An answer that is put off is no answer. */
export const putOff = (text) => /\b(?:later|todo|tbd|not yet)\b/i.test(text ?? '');
const words = (text, n) => (String(text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;

const heading = /^### (?:<a id="[^"]*"><\/a>)?(?:\[[^\w[]* ?)?([BF]-\d+)(?:\]\(#top\))?\s*$/m;
/** Records an archive holds in `now` and did not in `before`: a bug names its test, a P1 record its review. */
export function closedWithoutProof(before, now, exists = () => true) {
  const blocks = (text) => text.split(/^(?=### )/m).filter((b) => heading.test(b.split('\n')[0]));
  const name = (b) => heading.exec(b.split('\n')[0])[1];
  const old = new Set(blocks(before).map(name)); // one that is mended there was closed before
  const SAYS = String.raw`(?:\*\*)?:(?:\*\*)?\s*\p{L}*[^\s…<]\S*[^\n]*`;
  // F-173-T41: the answer begins its line or sentence, and every such line is read: one of them holds the proof. Only
  // where there is none, the first place in the text that says it counts, such as "independent review: …"; so a title
  // ("Flaky browser test: …") hides no answer, and other prose hides none that is put off.
  // F-174-T31: an answer ends where the next one begins. Where one is put off, only a plain one stands in its place: a
  // sentence that begins like an answer ("Test: a.mjs hangs") may be about something else.
  const NEXT = /([.;(|]\s*\**)(?=(?:No )?(?:Test|Review)(?:\*\*)?:)/giu;
  const PUT_OFF = /^[^:]*:[\s*]*(?:later|todo|tbd|not yet|to do)\b/i;
  const holds = (block, label, fine, plain) => {
    const begins = new RegExp(`(?:^[\\s>*|-]*|[.;(|]\\s*\\**)(?:No )?${label}${SAYS}`, 'gimu');
    const answers = block.replace(NEXT, '$1\n').match(begins);
    const said = answers ?? block.match(new RegExp(`(?:^|[\\s;(*|])(?:No )?${label}${SAYS}`, 'iu'))?.slice(0, 1) ?? [];
    const off = said.some((answer) => PUT_OFF.test(answer));
    const none = (answer) => /^\W*No /i.test(answer) && words(answer, 5) && !putOff(answer);
    return (
      [...said, ...(block.match(begins) ?? [])].some(none) ||
      said.some(
        (answer) => !/^\W*No /i.test(answer) && !PUT_OFF.test(answer) && fine(answer) && (!off || plain(answer)),
      )
    );
  };
  const PATHS = /[\w/.-]+\.\w{2,4}\b/g;
  const paths = (text) => text.match(PATHS) ?? [];
  // its first sentence holds paths and nothing else; a review has its day, and no word that leaves it open
  const plainTest = (text) =>
    !/\p{L}/u.test(
      text
        .replace(/^[^:]*:/, '')
        .split(/[.;]\s/)[0]
        .replace(PATHS, '')
        .replace(/\band\b/gi, ''),
    );
  const plainReview = (text) =>
    /\b20\d\d-\d\d-\d\d\b/.test(text) &&
    !/\b(?:not|never|nobody|maybe|perhaps|probably|if|once|when|until|unless|will|should|planned|pending|asked|asks|changes|rejected|refused)\b|n['’]t\b|\?/i.test(
      text,
    );
  return blocks(now)
    .filter((b) => !old.has(name(b)))
    .flatMap((b) => {
      const id = name(b);
      const p1 = /^\|[^|\n]*\|[^|\n]*P1[^|\n]*\| Closed \|/m.test(b);
      return [
        id.startsWith('B') &&
          !holds(b, 'Test', (text) => paths(text).some(exists), plainTest) &&
          `${id} is closed without its test: "Test: <path>", or "No test: why none can show the bug", in its evidence`,
        p1 &&
          !holds(b, 'Review', (text) => words(text, 3) && !putOff(text), plainReview) &&
          `${id} (P1) is closed without its review: "Review: …", or "No review: why"`,
      ].filter(Boolean);
    });
}
/** F-173-T41: what check:rules asks of the archive later, work:close asks here, once, of the same text (F-174-T31): the
 * record as it will stand there. `exists` may throw on what is no path of the repository: then it is not there. */
export function refuseWithoutProof(archived, exists) {
  const there = (path) => {
    try {
      return exists(path);
    } catch {
      return false; // an address, or a path outside the repository
    }
  };
  const lacking = closedWithoutProof('', archived, there);
  if (lacking.length)
    throw Error(
      `${lacking.join('; ')}: give "Test: <path>" or "No test: why none can show the bug", and for a P1 "Review: …" or "No review: why", in --evidence; an answer in the record that is put off ("later") is mended there`,
    );
}

// F-173-T40: what the branch did to the steps, notes and records of its project since it left main (`git merge-base HEAD
// origin/main`), committed or not; undefined when git cannot say, and the check then asks nothing.
function sinceBase(root, config, tasks, notes) {
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : undefined;
  };
  const base = git('merge-base', 'HEAD', mainOf(root))?.trim();
  if (!base) return undefined;
  const list = (...a) => (git(...a) ?? '').split('\0').filter(Boolean);
  const steps = list('diff', '--name-only', '--no-renames', '--relative', '-z', base, '--', config.tasks);
  const before = new Map();
  for (const path of steps) {
    const id = /([^/]+)\.json$/.exec(path)?.[1];
    if (!id || tasks.some((t) => t.id === id && t.status !== 'closed')) continue; // still open here
    const shown = git('show', `${base}:./${path}`);
    if (shown) before.set(id, { status: JSON.parse(shown).status, path });
  }
  return {
    before: new Map([...before].map(([id, { status }]) => [id, status])),
    // the day the steps of a record were last touched: the newest commit of this branch on them, or today
    closedOn: (id) => {
      const paths = [...before].filter(([step]) => step.startsWith(`${id}-T`)).map(([, { path }]) => path);
      const loose = git('status', '--porcelain', '--', ...paths)?.trim();
      return (!loose && git('log', '-1', '--format=%cs', `${base}..HEAD`, '--', ...paths)?.trim()) || undefined;
    },
    notesBefore: new Set(list('ls-tree', '-r', '--name-only', '-z', base, '--', `${notes}/`)),
    added: (path) =>
      (git('diff', '-U0', base, '--', path) ?? '')
        .split('\n')
        .filter((l) => /^\+(?!\+\+ )/.test(l))
        .map((l) => l.slice(1))
        .join('\n'),
  };
}
const STAYS_OPEN = /\b(?:stays?|remains?|(?:is|be) kept|keeps? (?:it|the record)) open\b/i;
const NOT_SO = /\b(?:no|not|never|nothing|cannot)\b|n['’]t\b/i;
const WHO_DECIDES = /\b(?:owner|device|live (?:check|look|run|test|trial)|decides?)\b/i;
/** Does the text say that the record stays open, and name who decides or what it waits for? Any sentence of a note that
 * main has: those were right when they were written. */
const saidOpen = (text) =>
  WHO_DECIDES.test(text) &&
  text.split(/(?<=[.!?;])\s+|\n/).some((sentence) => {
    const at = STAYS_OPEN.exec(sentence);
    return at && !NOT_SO.test(sentence.slice(0, at.index));
  });
/** F-174-T32: what a branch adds says it in a line of its own, "Stays open: …", which prose does not meet by chance. */
const STAYS = /^[\s>*_-]*(?:\d{4}-\d\d-\d\d[:,]?\s+)?(?:([BF]-\d+)\s+)?stays open:[\s*_]*(.*)$/gim;
// no more than a later time ("a good moment to do it"), or somebody without a name, is nothing to wait for
const SOME_TIME =
  /^(?:later|now|soon|tomorrow|some ?(?:day|time|body|one|thing)|(?:(?:an?|the|some|any|another|other|next|good|better|best|right|quiet|calm|free|suitable)\s+)*(?:moments?|times?|days?|weeks?|months?|years?|while|occasion|chance|opportunity))(?:[\s*_]*$|\s+(?:to|when|for|or|and|if|again)\b)/i;
/** Whether a part of a note names what the record waits for. */
const waits = (part) => {
  const what = /\bwaits? (?:for|on) (\S.*)$/i.exec(part)?.[1];
  return what !== undefined && !SOME_TIME.test(what);
};
const NOBODY = /\b(?:nothing|nobody|no one|none|no)\b/i;
const saysOpen = (id, text) =>
  [...text.matchAll(STAYS)].some(
    ([, of, why]) =>
      (!of || of.toUpperCase() === id) &&
      !/\bwaits? (?:for|on) (?:nothing|nobody|no one|none|no)\b/i.test(why) &&
      why.split(/[.;,]/).some((part) => (WHO_DECIDES.test(part) || waits(part)) && !NOBODY.test(part)),
  );
/** The records whose last open step this branch closed or deleted and which it leaves open without a word: closed with
 * work:close, given a new open step, or a note that says it stays open and whom it waits for. A note counts when this
 * branch adds it, or when it is of the day of the closing (`today`) or later. `before`: the status on main of each step
 * the branch closed or deleted; a record whose steps were all closed there is no news. */
export function lastStepMistakes({ tasks, before, active, notes, today }) {
  if (!before) return [];
  return [...active].sort().flatMap((id) => {
    const closedNow = tasks.every((t) => t.parent !== id || t.status === 'closed');
    const closedHere = [...before].some(([step, status]) => step.startsWith(`${id}-T`) && status !== 'closed');
    const day = typeof today === 'function' ? today(id) : today;
    const said = notes.some(
      (n) =>
        (n.record === undefined || n.record === id) &&
        (n.added ? saysOpen(id, n.text) : n.date >= day && saidOpen(n.text)),
    );
    return closedNow && closedHere && !said
      ? [
          `${id}: this change closes its last open step and leaves the record open: close it (npm run work:close -- ${id} --evidence="…"; with --step <ID> it closes the last step too), or add the step that is left (an owner's look or a live check is one too). Here a line "Stays open: …" in a note of ${id} is enough, with why and who decides or what it waits for (the owner, a device, a live check); check:rules takes no note`,
        ]
      : [];
  });
}
/** F-173-T40: refuses a branch that closes the last open step of a record and leaves the record, JSON or still Markdown,
 * open without a word. One whose own status says Closed waits for nobody. `notes`: their folder; `notesOf(id)`: those
 * of a record. */
export function refuseLastStep(root, config, tasks, notes, notesOf) {
  const since = sinceBase(root, config, tasks, notes);
  const changed = new Set([...(since?.before.keys() ?? [])].map((step) => step.slice(0, 5)));
  const undecided = [...changed].filter((id) => {
    const prose = join(root, config.records, `${id}.md`);
    if (!existsSync(prose) || tasks.some((t) => t.parent === id && t.status !== 'closed')) return false;
    // a bot may change nothing but the step: its record is named as today
    const here = [...since.before.keys()].filter((step) => step.startsWith(`${id}-T`));
    if (here.every((step) => tasks.some((t) => t.id === step && byBot(t)))) return false;
    return !/^\|[^|\n]*\|[^|\n]*P\d[^|\n]*\|\s*Closed\s*\|/m.test(readFileSync(prose, 'utf8'));
  });
  const now = new Date();
  const here = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const unattended = lastStepMistakes({
    tasks,
    before: since?.before,
    active: new Set(undecided),
    notes: undecided.flatMap((id) => [
      { record: id, added: true, text: since.added(`${config.records}/${id}.md`) },
      ...notesOf(id).map((n) => ({ ...n, record: id, added: !since.notesBefore.has(`${notes}/${id}/${n.name}`) })),
    ]),
    today: (id) => since.closedOn(id) ?? here,
  });
  if (unattended.length) throw Error(unattended.join('\n'));
}

const SETTLED = ['implemented', 'verified', 'closed'];
/** F-173-T40: work:close --step closes the last open step with its record: an agent's, ready, with nothing left. */
export function refuseUndone(id, step, steps, allSteps, waitsOn) {
  const task = steps.find((s) => s.id === step);
  if (!task) throw Error(`${step} is not a step of ${id}`);
  const settled = new Set(allSteps.filter((s) => SETTLED.includes(s.status)).map((s) => s.id));
  const waits = waitsOn(task).filter((d) => !settled.has(d));
  const { agentHours = 0, ownerHours = 0, days = 0, ownerKind } = task.effort ?? {};
  const no = [
    task.runner === 'owner' || ownerHours > 0 || (ownerKind && !SETTLED.includes(task.status))
      ? "is the owner's: they close it"
      : '',
    task.status === 'planned' ? 'is planned: its work has not begun' : '',
    waits.length ? `waits on ${waits.join(', ')}` : '',
    agentHours > 0 ? `has ${agentHours} h of work left` : '',
    days > 0 ? `has ${days} day(s) of work left` : '',
  ].filter(Boolean);
  if (no.length) throw Error(`--step closes only what is done; ${step} ${no.join(', and ')}`);
}

/** The records that are open and whose steps are all closed: check:work names them. */
export function openWithAllClosed(root, config, tasks) {
  const allStepsClosed = [];
  const byParent = new Map();
  for (const t of tasks) {
    if (!byParent.has(t.parent)) byParent.set(t.parent, []);
    byParent.get(t.parent).push(t);
  }
  for (const [parent, steps] of byParent) {
    if (!steps.every((t) => t.status === 'closed')) continue;
    // B-214: a JSON record has no status cell; it is active until work:close archives it
    if (existsSync(join(root, config.records, `${parent}.json`))) {
      allStepsClosed.push(parent);
      continue;
    }
    const recFile = join(root, config.records, `${parent}.md`);
    if (!existsSync(recFile)) continue;
    const recLines = readFileSync(recFile, 'utf8').split(/\r?\n/);
    const headerAt = recLines.findIndex((l) => /^\|\s*Signal\s*\|\s*Priority\s*\|\s*Status\s*\|\s*Effort\s*\|/.test(l));
    if (headerAt !== -1 && recLines[headerAt + 2]) {
      const cols = recLines[headerAt + 2]
        .trim()
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cols[2] && cols[2] !== 'Closed') allStepsClosed.push(parent);
    }
  }
  return allStepsClosed;
}
