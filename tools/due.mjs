// F-173-T26: the findings of check:freshness that somebody must act on now (docs/agents/session-start.md). Copied from
// the project harness `core/tools/`. They fail the check at the start of a session. On GitHub they stay a warning, for a
// pull request did not leave the branch or miss the release; `always` marks what only a change to the files can cause.
// `left` is what turned true without a change here, by what others left or merged or by the clock: it fails only in the
// primary checkout on the default branch, where a session starts and somebody can put it right. An agent in a worktree of
// its own did not cause it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** `says`: words of the finding, as check-freshness.mjs writes it. */
export const DUE = [
  { says: 'commit(s) behind', left: true },
  { says: 'The backlog is behind', left: true },
  { says: 'names open step', left: true },
  { says: 'is named by no step or record', left: true },
  { says: 'failed CI: read it', left: true },
  { says: 'commit(s) with no PR found', left: true },
  { says: 'Merged branches are still on the remote', left: true },
  { says: 'Worktrees of merged or deleted branches', left: true },
  { says: 'README.md names version' },
  { says: 'README.md names project-harness' },
  { says: 'README.md links to files that' },
  { says: 'README.md is unchanged for', left: true },
  { says: 'No open record or step names', left: true },
  { says: 'has come (notBefore', left: true },
  { says: 'names a run interval but', always: true },
  { says: 'The verification planner is', always: true },
];
/** Which of these findings fail here. `linked`: a linked worktree, or a branch of somebody's work. */
export const due = (notes, env = process.env, { linked = false } = {}) =>
  notes.filter((n) =>
    DUE.some(({ says, always, left }) => n.includes(says) && (always || (!env.GITHUB_ACTIONS && !(left && linked)))),
  );

const NAMES = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const DAYS = 'sun mon tue wed thu fri sat'.split(' ');
/** The numbers that a field of a cron line means, or null when it is none. */
function field(text, low, high, names = []) {
  const all = new Set();
  const number = (s) =>
    names.includes(s.toLowerCase()) ? names.indexOf(s.toLowerCase()) + low : /^\d+$/.test(s) ? +s : NaN;
  for (const part of text.split(',')) {
    const [range, step = '1'] = part.split('/');
    const [a, b = part.includes('/') ? String(high) : a] =
      range === '*' ? [String(low), String(high)] : range.split('-');
    const [from, to, by] = [number(a), number(b), number(step)];
    if (!(from >= low && to <= high && from <= to && by > 0)) return null;
    for (let n = from; n <= to; n += by) all.add(n);
  }
  return all;
}
const LATE = 12; // hours: GitHub started the daily runs of our projects 7 to 8 hours late (measured 2026-12-31)
/** The last time (UTC) that a schedule of this workflow asked for a run that must be there by now, or null: a weekly run
 *  is late after its own rhythm, not after a day. */
export function lastAsked(workflow, now) {
  if (/^\s+push:/m.test(workflow)) return null; // every push starts it too: it keeps its day
  const limit = now.getTime() - LATE * 3_600_000;
  const times = [...workflow.matchAll(/^\s*-\s*cron:\s*(['"]?)([^'"#\n]+)\1/gm)].flatMap(([, , line]) => {
    const [minute, hour, date, month, day, ...more] = line.trim().split(/\s+/);
    if (!day || more.length) return [];
    const [minutes, hours, dates, months, days] = [
      field(minute, 0, 59),
      field(hour, 0, 23),
      field(date, 1, 31),
      field(month, 1, 12, NAMES),
      field(day, 0, 7, DAYS),
    ];
    if (![minutes, hours, dates, months, days].every(Boolean)) return [];
    if (days.has(7)) days.add(0);
    // both a day of the month and one of the week: either will do
    const either = !date.startsWith('*') && !day.startsWith('*');
    for (let back = 0; back < 1500; back++) {
      const at = new Date(limit - back * 86_400_000);
      const [inMonth, inWeek] = [dates.has(at.getUTCDate()), days.has(at.getUTCDay())];
      if (!months.has(at.getUTCMonth() + 1) || !(either ? inMonth || inWeek : inMonth && inWeek)) continue;
      const found = [...hours]
        .flatMap((h) => [...minutes].map((m) => at.setUTCHours(h, m, 0, 0)))
        .filter((time) => time <= limit);
      if (found.length) return [Math.max(...found)];
    }
    return [];
  });
  return times.length ? new Date(Math.max(...times)) : null;
}

/** Since when a workflow's run on main is missed, in words, or '' when its last one is recent enough: since its schedule
 *  asked for one, or in the last day for one without a schedule. */
export function noRunSince(file, last, now = new Date(process.env.FRESHNESS_TODAY ?? Date.now())) {
  const asked = existsSync(file) ? lastAsked(readFileSync(file, 'utf8'), now) : null;
  if (last && new Date(last) >= (asked ?? now - 86_400_000)) return '';
  return asked ? `since ${asked.toISOString().slice(0, 16)}Z` : 'in the last day';
}

/** Whether GitHub runs this for a pull request or a push. The clock alone turns none of them red: what is overdue fails
 * where a session starts and in the daily run. */
export const byChange = (env = process.env) => /^(?:pull_request|push|merge_group)/.test(env.GITHUB_EVENT_NAME ?? '');

/** Whether this is no primary checkout on the default branch: a linked worktree, or somebody's work in progress. */
export const elsewhere = (git, branch) =>
  git('rev-parse', '--path-format=absolute', '--git-dir') !==
    git('rev-parse', '--path-format=absolute', '--git-common-dir') || git('branch', '--show-current') !== branch;

/** The open steps a merged pull request names, without those whose history says why; a landing (train) says nothing. */
export const unsettled = (steps, pr) =>
  steps
    .filter((t) => ['planned', 'ready'].includes(t.status))
    .filter((t) => !(Array.isArray(t.history) ? t.history : []).some((e) => String(e?.pr) === pr && !e.train))
    .map((t) => t.id);

/** The pending cases of an evaluation that no open record or step names. */
export function unnamed(root, cases) {
  const files = ['records', 'tasks', 'notes'].flatMap((kind) => {
    const dir = join(root, 'docs/work', kind);
    return existsSync(dir)
      ? readdirSync(dir, { recursive: true })
          .filter((f) => /\.(?:md|json)$/.test(f))
          .map((f) => readFileSync(join(dir, f), 'utf8'))
          .filter((text) => !/"status": *"(?:closed|verified)"/i.test(text))
      : [];
  });
  const said = new Set(files.flatMap((text) => text.split(/[^\w./:@#-]+/)).map((w) => w.replace(/[.:]+$/, '')));
  return cases.filter((c) => !said.has(c) && (!/\s/.test(c) || !files.some((text) => text.includes(c))));
}
