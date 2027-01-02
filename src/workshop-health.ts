// F-166-T02: the Workshop's Summary tab: each repository's harness version, last audit and periodic reviews (audit,
// maintenance, token, architecture, skills) against their interval, from the coordinator's `project_health`
// (coordinator:F-033-T09). Plain TypeScript, no framework.

import { isOwnersStep } from './live-index.ts';
import type { RepoRunway } from './workshop-runway.ts';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RESULT = /^docs\/[A-Za-z0-9._/-]{1,200}$/;

export interface Review {
  kind: string;
  last: string | null;
  days: number | null;
  due: string | null;
  overdue: boolean;
  /** F-166-T06: the review's result document in its repository, when the index names one. */
  result?: string;
  /** F-166-T12: each run, oldest first, when the index sends them (coordinator:F-033-T32). */
  runs?: ReviewRun[];
  /** F-166-T32: the review's guide in its repository (under docs/) and its first sentence (coordinator:F-033-T36). */
  guide?: string;
  guideSentence?: string | null;
}

/** One run of a review: its day, result, the skills it recorded and the records still naming it; null when unknown. */
export interface ReviewRun {
  date: string;
  result: string | null;
  skills: string[] | null;
  openFindings: number | null;
  /** F-166-T18: the run's findings as items (coordinator:F-033-T33); null when it names none, absent when not served. */
  findings?: Finding[] | null;
}

/**
 * F-166-T18: one finding of a review run (🦺 Harness F-134-T01: a stable id, its text, its evidence a repository path, a
 * URL or null). NERV's server adds its key and the owner's decision (src/finding-decisions.ts).
 */
export interface Finding {
  id: string;
  text: string;
  evidence: string | null;
  key?: string;
  decision?: 'accepted' | 'declined';
  reason?: string;
  pr?: string;
}

const readFindings = (v: unknown): Finding[] | null => {
  if (v === null) return null;
  const bad = () => new Error('the index sent a malformed finding');
  if (!Array.isArray(v)) throw bad();
  const list = v.map((f: unknown): Finding => {
    const x = f as Record<string, unknown> | null;
    if (!x || typeof x.id !== 'string' || !x.id || x.id.length > 80) throw bad();
    if (typeof x.text !== 'string' || !x.text.trim() || x.text.length > 2000) throw bad();
    if (x.evidence !== null && (typeof x.evidence !== 'string' || x.evidence.length > 300)) throw bad();
    return { id: x.id, text: x.text, evidence: x.evidence };
  });
  if (new Set(list.map((f) => f.id)).size !== list.length) throw bad();
  return list;
};

/** F-166-T18: the findings of a review's latest run, when the index lists them. */
export const latestFindings = (review: Review): Finding[] | null => review.runs?.at(-1)?.findings ?? null;

const readRun = (v: unknown): ReviewRun => {
  const x = v as Record<string, unknown> | null;
  const bad = () => new Error('the index sent a malformed run');
  if (!x || typeof x.date !== 'string' || !DAY.test(x.date)) throw bad();
  const result = x.result ?? null;
  if (result !== null && (typeof result !== 'string' || !RESULT.test(result) || result.split('/').includes('..')))
    throw bad();
  const skills = x.skills ?? null;
  if (skills !== null && (!Array.isArray(skills) || skills.some((k) => typeof k !== 'string' || !REPO.test(k))))
    throw bad();
  const open = x.openFindings ?? null;
  if (open !== null && (typeof open !== 'number' || !Number.isSafeInteger(open) || open < 0)) throw bad();
  return {
    date: x.date,
    result,
    skills: skills === null ? null : [...skills],
    openFindings: open,
    ...('findings' in x ? { findings: readFindings(x.findings) } : {}),
  };
};

const STATES = ['fine', 'due', 'overdue', 'never run', 'unknown'] as const;
export type ActivityState = (typeof STATES)[number];

/** F-166-T07: a periodic activity beyond the reviews (coordinator:F-033-T20 to T25), per project or solution-wide. */
export interface Activity {
  kind: string;
  last: string | null;
  next: string | null;
  state: ActivityState;
  /** A repository path or URL of its evidence, when the index names one. */
  evidence: string | null;
  /** The gap review's count of proposals. */
  gaps?: number;
  /** B-649: the workflows whose newest run on main failed (ci). */
  failing?: string[];
  /** B-648: how many finished steps wait to be closed (backlog-freshness). */
  steps?: number;
  /** B-648: the day the oldest of what waits began to wait. */
  since?: string;
  /** B-648: the closing pull request that waits to be merged. */
  number?: number;
  /** B-648: the scheduled runs that failed or are late, each with its last day and the jobs that failed. */
  runs?: {
    file: string;
    days: number;
    last: string | null;
    failed: boolean;
    jobs: { name: string; cancelled: boolean; step: string | null }[];
  }[];
}

export interface ProjectHealth {
  repo: string;
  harnessVersion: string | null;
  lastAudit: string | null;
  reviews: Review[];
  /** F-256-T12: when the index last read the project (null: it does not say); absent from an index that sends none. */
  readAt?: string | null;
  /** F-166-T07: absent from a cache built before the index served them. */
  activities?: Activity[];
  /** F-166-T11: the `@voidbrain/bricks` version the project depends on (null: no Bricks), and the newest release. */
  bricksVersion?: string | null;
  latestBricks?: string | null;
  /** F-166-T25: the newest release of the harness template the project follows (absent when the index does not say). */
  latestHarness?: string | null;
  /** F-166-T38: each harness opt-in (coordinator:F-033-T35); null for a cache from before it, absent when not served. */
  harnessOptIns?: Record<OptIn, OptInState> | null;
  /** F-245-T09: why the index's last read of this project failed (`updated[].error`, at most 200 characters). */
  readError?: string;
}

/** F-245-T09: each project whose last index read failed (`updated[].error`, capped at 200 characters). */
export function readUpdatedErrors(updated: unknown): Map<string, string> {
  const errors = new Map<string, string>();
  if (!Array.isArray(updated)) return errors;
  for (const raw of updated) {
    const u = raw as Record<string, unknown> | null;
    if (!u || typeof u !== 'object') continue;
    if (typeof u.repo !== 'string' || !REPO.test(u.repo)) continue;
    if (typeof u.error === 'string' && u.error.trim()) errors.set(u.repo, u.error.trim().slice(0, 200));
  }
  return errors;
}

/** F-166-T38: the harness opt-ins project_health names, in its order. */
export const optInColumns = [
  'builtViews',
  'jsonRecords',
  'axePerRoute',
  'entities',
  'auditEnforced',
  'coverageEnforced',
  'pinnedCiActions',
  'workOrder',
  'estimates',
] as const;
export type OptIn = (typeof optInColumns)[number];
export type OptInState = 'on' | 'off' | 'absent';

/**
 * F-166-T38: the opt-ins NERV knows; one the index does not name, or names with a state NERV does not know, reads absent
 * (an optional column never takes the Summary down); anything but an object is refused.
 */
const readOptIns = (v: unknown): Record<OptIn, OptInState> | null => {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('the index sent malformed opt-ins');
  const o = v as Record<string, unknown>;
  return Object.fromEntries(optInColumns.map((k) => [k, o[k] === 'on' || o[k] === 'off' ? o[k] : 'absent'])) as Record<
    OptIn,
    OptInState
  >;
};

/** A version string the index may send, or null; refuses anything else. */
const versionOrNull = (v: unknown): string | null => {
  if (v === null) return null;
  if (typeof v !== 'string') throw new Error('the index sent a malformed version');
  return v.slice(0, 40);
};

/** F-166-T11: true when a project's Bricks version (a range like ^0.9.2 reads as 0.9.2) is older than the newest. */
export function bricksBehind(version: string | null | undefined, latest: string | null | undefined): boolean {
  const parts = (v: string) =>
    v
      .replace(/^[^\d]*/, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  if (!version || !latest) return false;
  const [a, b] = [parts(version), parts(latest)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/**
 * F-166-T25: a version against the newest release: latest, behind, unused (the project does not use it), or unknown
 * when the index does not say the version or the newest release.
 */
export type VersionMark = 'latest' | 'behind' | 'unused' | 'unknown';
export function versionMark(version: string | null | undefined, latest: string | null | undefined): VersionMark {
  if (version === null) return 'unused';
  if (version === undefined || !latest) return 'unknown';
  return bricksBehind(version, latest) ? 'behind' : 'latest';
}

export type LiveIndexHealthView =
  | { state: 'ready'; projects: ProjectHealth[]; solution?: Activity[]; solutionRepo?: string }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const dayOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !DAY.test(v)) throw new Error('the index sent a malformed date');
  return v;
};

/** B-648: what an overdue activity says of itself; a part NERV cannot read is left out, and the line says less. */
const readWaiting = (y: Record<string, unknown>): Partial<Activity> => {
  const object = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const words = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '');
  const items = (v: unknown) => (Array.isArray(v) ? v.map(object) : []);
  const behind = object(y.behind);
  const steps = Array.isArray(behind.steps) ? behind.steps.length : 0;
  const since = [behind.since, y.since].find((d): d is string => typeof d === 'string' && DAY.test(d));
  const failing = Array.isArray(y.failing) ? y.failing.filter((n): n is string => typeof n === 'string' && !!n) : [];
  const runs = items(y.workflows)
    .filter((w) => w.state === 'overdue' && words(w.path))
    .map((w) => ({
      file: words(w.path).split('/').at(-1)!,
      days: Number(w.days) || 1,
      last: typeof w.last === 'string' && DAY.test(w.last) ? w.last : null,
      failed: typeof w.conclusion === 'string' && w.conclusion !== 'success',
      jobs: items(object(w.failed).jobs)
        .filter((j) => words(j.name))
        .slice(0, 3)
        .map((j) => ({ name: words(j.name), cancelled: j.conclusion === 'cancelled', step: words(j.step) || null })),
    }));
  return {
    ...(failing.length ? { failing: failing.map(words) } : {}),
    ...(steps ? { steps } : {}),
    ...(since ? { since } : {}),
    ...(Number.isInteger(y.number) ? { number: y.number as number } : {}),
    ...(runs.length ? { runs } : {}),
  };
};

const readActivity = (v: unknown): Activity => {
  const y = v as Record<string, unknown> | null;
  if (!y || typeof y.kind !== 'string' || !REPO.test(y.kind)) throw new Error('the index sent a malformed activity');
  const evidence = y.evidence ?? null;
  if (evidence !== null && typeof evidence !== 'string') throw new Error('the index sent a malformed evidence');
  const state = STATES.find((s) => s === y.state) ?? 'unknown';
  return {
    kind: y.kind,
    last: dayOrNull(y.last),
    next: dayOrNull(y.next),
    state,
    evidence: evidence === null ? null : evidence.slice(0, 300),
    ...(Number.isInteger(y.gaps) && (y.gaps as number) >= 0 ? { gaps: y.gaps as number } : {}),
    ...(state === 'overdue' ? readWaiting(y) : {}),
  };
};

/** Parses a `project_health` structured answer; refuses anything outside the contract shape. */
export function readHealthAnswer(value: unknown): {
  projects: ProjectHealth[];
  solution?: Activity[];
  solutionRepo?: string;
} {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number' || !Array.isArray(a.projects))
    throw new Error('not a project_health answer');
  // F-166-T25: the newest Bricks release comes once beside the projects (coordinator:F-033-T31); each project gets it.
  const latestBricks = 'latestBricks' in a ? { latestBricks: versionOrNull(a.latestBricks) } : {};
  const updated = Array.isArray(a.updated) ? (a.updated as ({ repo?: unknown; at?: unknown } | null)[]) : null;
  const errors = readUpdatedErrors(a.updated);
  const projects = a.projects.map((p: unknown): ProjectHealth => {
    const x = p as Record<string, unknown> | null;
    if (!x || typeof x.repo !== 'string' || !REPO.test(x.repo) || !Array.isArray(x.reviews))
      throw new Error('the index sent a malformed project');
    if (x.harnessVersion !== null && typeof x.harnessVersion !== 'string')
      throw new Error('the index sent a malformed harness version');
    const read = updated?.find((u) => u?.repo === x.repo);
    const readAt = read?.at ?? null;
    if (readAt !== null && (typeof readAt !== 'string' || Number.isNaN(Date.parse(readAt))))
      throw new Error('the index sent a malformed time');
    const readError = errors.get(x.repo);
    return {
      ...(Array.isArray(x.activities) ? { activities: x.activities.map(readActivity) } : {}),
      ...('bricksVersion' in x ? { bricksVersion: versionOrNull(x.bricksVersion) } : {}),
      ...latestBricks,
      ...('latestBricks' in x ? { latestBricks: versionOrNull(x.latestBricks) } : {}),
      ...('latestRelease' in x ? { latestHarness: versionOrNull(x.latestRelease) } : {}),
      ...('harnessOptIns' in x ? { harnessOptIns: readOptIns(x.harnessOptIns) } : {}),
      ...(read ? { readAt } : {}),
      ...(readError ? { readError } : {}),
      repo: x.repo,
      harnessVersion: x.harnessVersion === null ? null : String(x.harnessVersion).slice(0, 40),
      lastAudit: dayOrNull(x.lastAudit),
      reviews: x.reviews.map((r: unknown): Review => {
        const y = r as Record<string, unknown> | null;
        if (!y || typeof y.kind !== 'string' || !REPO.test(y.kind))
          throw new Error('the index sent a malformed review');
        const result = y.result ?? null;
        // F-166-T32: a guide is linked only as a Markdown file under docs/ (what the page can read); a sentence that is
        // not text is left out. Neither takes the Summary down.
        const sentence = typeof y.guideSentence === 'string' ? y.guideSentence : null;
        const guide =
          typeof y.guide === 'string' &&
          RESULT.test(y.guide) &&
          y.guide.endsWith('.md') &&
          !y.guide.split('/').includes('..')
            ? y.guide
            : null;
        if (result !== null && (typeof result !== 'string' || !RESULT.test(result) || result.split('/').includes('..')))
          throw new Error('the index sent a malformed result path');
        return {
          ...(result ? { result } : {}),
          ...(guide ? { guide } : {}),
          ...('guideSentence' in y ? { guideSentence: sentence === null ? null : sentence.slice(0, 300) } : {}),
          ...(Array.isArray(y.runs) ? { runs: y.runs.map(readRun) } : {}),
          kind: y.kind,
          last: dayOrNull(y.last),
          days: typeof y.days === 'number' && Number.isFinite(y.days) ? y.days : null,
          due: dayOrNull(y.due),
          overdue: y.overdue === true,
        };
      }),
    };
  });
  for (const [repo, readError] of errors) {
    if (!projects.some((p) => p.repo === repo))
      projects.push({ repo, harnessVersion: null, lastAudit: null, reviews: [], readError });
  }
  const row = a.solution as Record<string, unknown> | null | undefined;
  const solution = row?.activities;
  return {
    projects,
    ...(Array.isArray(solution) ? { solution: solution.map(readActivity) } : {}),
    // F-166-T32: the repository the solution checks come from, whose reviews name their guides.
    ...(typeof row?.repo === 'string' && REPO.test(row.repo) ? { solutionRepo: row.repo } : {}),
  };
}

/** F-166-T32: the solution check `cross-project-audit` is the coordinator's `cross-project` review. */
const SOLUTION_REVIEW: Record<string, string> = { 'cross-project-audit': 'cross-project' };

/** F-166-T32: a solution-wide check's guide and first sentence, from the solution repository's review of that kind. */
export function solutionGuide(
  projects: readonly ProjectHealth[],
  solutionRepo: string | undefined,
  kind: string,
): { repo: string; guide: string; sentence: string | null } | null {
  const want = Object.hasOwn(SOLUTION_REVIEW, kind) ? SOLUTION_REVIEW[kind] : kind;
  const review = projects.find((p) => p.repo === solutionRepo)?.reviews.find((r) => r.kind === want);
  return solutionRepo && review?.guide
    ? { repo: solutionRepo, guide: review.guide, sentence: review.guideSentence ?? null }
    : null;
}

/** F-166-T07: one procedure column of the project table: a review or activity kind, shared when every project runs it. */
export interface ProcedureColumn {
  kind: string;
  shared: boolean;
}

const runs = (p: ProjectHealth, kind: string): boolean =>
  p.reviews.some((r) => r.kind === kind) || (p.activities ?? []).some((a) => a.kind === kind);

/** F-166-T07: the procedure columns: those every project runs first, then those only some run, each in first-seen order. */
export function procedureColumns(projects: readonly ProjectHealth[]): ProcedureColumn[] {
  const kinds = new Set(projects.flatMap((p) => [...p.reviews, ...(p.activities ?? [])].map((r) => r.kind)));
  const columns = [...kinds].map((kind) => ({ kind, shared: projects.every((p) => runs(p, kind)) }));
  return [...columns.filter((c) => c.shared), ...columns.filter((c) => !c.shared)];
}

/** F-166-T07: a project's state for one procedure and its last run; null when the project does not run it. */
export function procedureCell(p: ProjectHealth, kind: string): { state: ActivityState; last: string | null } | null {
  const r = p.reviews.find((x) => x.kind === kind);
  if (r) return { state: r.overdue ? 'overdue' : r.last ? 'fine' : 'never run', last: r.last };
  const a = (p.activities ?? []).find((x) => x.kind === kind);
  return a ? { state: a.state, last: a.last } : null;
}

/** F-166-T24: one procedure of a project's panel: its state, last run and next one (a review's due day). */
export interface ProjectProcedure {
  kind: string;
  state: ActivityState;
  last: string | null;
  next: string | null;
}

/** F-166-T24: every procedure a project runs, in the Projects table's column order. */
export function projectProcedures(p: ProjectHealth, columns: readonly ProcedureColumn[]): ProjectProcedure[] {
  return columns.flatMap(({ kind }) => {
    const cell = procedureCell(p, kind);
    if (!cell) return [];
    const next =
      p.reviews.find((r) => r.kind === kind)?.due ?? (p.activities ?? []).find((a) => a.kind === kind)?.next ?? null;
    return [{ kind, ...cell, next }];
  });
}

/** One Summary row: a project's health with its open work from the graph and its agent runway. */
export interface SummaryRow extends ProjectHealth {
  label: string;
  emoji: string | null;
  /** Null when the project's last read failed and the index holds no rows for it (never 0). */
  openSteps: number | null;
  ownerSteps: number | null;
  /** Agent hours before work reaches a block; 0 when the runway does not name the project, null before it is read or when unreadable with no rows. */
  agentHours: number | null;
  atLeast: boolean;
  /** Reviews past their due date. */
  overdue: number;
}

/** Each project of `project_health` with its label (or its id capitalised), open and owner steps, and runway. */
export function summaryRows(
  projects: readonly ProjectHealth[],
  runway: readonly RepoRunway[] | null,
  nodes: readonly {
    repo: string;
    state: string;
    ownerKind?: string | null;
    category?: string | null;
    lane?: string | null;
    agentHours?: number | null;
    ownerHours?: number | null;
  }[],
  repos: readonly { id: string; emoji: string | null; label: string }[],
): SummaryRow[] {
  return projects.map((p) => {
    const name = repos.find((r) => r.id === p.repo);
    const mine = nodes.filter((n) => n.repo === p.repo);
    const open = mine.filter((n) => n.state !== 'done');
    const run = runway?.find((r) => r.repo === p.repo);
    const noRows = Boolean(p.readError) && mine.length === 0 && !run;
    return {
      ...p,
      label: name?.label ?? p.repo.charAt(0).toUpperCase() + p.repo.slice(1),
      emoji: name?.emoji ?? null,
      openSteps: noRows ? null : open.length,
      ownerSteps: noRows ? null : open.filter((n) => isOwnersStep(n)).length,
      // F-166-T25: a read runway that does not name the project leaves it no agent work before a block: 0 h.
      // F-245-T09: never 0 when the project could not be read and has no rows.
      agentHours: noRows ? null : run ? run.agentHours : runway ? 0 : null,
      atLeast: noRows ? false : (run?.atLeast ?? false),
      overdue: p.reviews.filter((r) => r.overdue).length,
    };
  });
}

export type UnreadCell =
  string | { kind: 'text'; label: string; hint?: string; marks?: { glyph: string; name: string }[] };

export type SummaryCell =
  | UnreadCell
  | { kind: 'icon'; icon: string; name: string }
  | { kind: 'mark'; state: 'fine' | 'due' | 'overdue' | 'unknown'; label: string; hint?: string };

export interface ProjectTableWords {
  wgAtLeast: string;
  smNever: string;
  smNotServed: string;
  smLatest: string;
  smBehind: string;
  smOptInOn: string;
  smOptInOff: string;
  smOptInAbsent: string;
  smCannotRead: string;
}

/**
 * F-245-T09: a numeric cell of the Summary when its project's last read failed: keeps an old value with the existing
 * unknown (?) mark and the reason, or says "cannot be read" without rows — never 0.
 */
export function unreadCountCell(value: string | null, readError: string | undefined, cannotRead: string): UnreadCell {
  if (!readError) return value ?? '–';
  if (value === null) return { kind: 'text', label: cannotRead, hint: readError };
  return { kind: 'text', label: value, marks: [{ glyph: '?', name: `${cannotRead}: ${readError}` }] };
}

/**
 * F-245-T09: the cells of one Projects table row. When the project's last read failed: keeps old numbers with the
 * unknown (?) mark and the reason; with no rows, says "cannot be read" (never 0) and marks unknown health fields `?`.
 */
export function projectTableCells(
  r: SummaryRow,
  procedures: readonly ProcedureColumn[],
  t: ProjectTableWords,
  fmt: { day: (iso: string) => string; stateText: (state: ActivityState, last: string | null) => string },
): Record<string, SummaryCell> {
  const noHealth =
    Boolean(r.readError) &&
    r.harnessVersion === null &&
    r.lastAudit === null &&
    r.reviews.length === 0 &&
    !(r.activities?.length ?? 0);
  const unk: SummaryCell = {
    kind: 'mark',
    state: 'unknown',
    label: `${t.smCannotRead}: ${r.readError}`,
    hint: `${t.smCannotRead}: ${r.readError}`,
  };
  const version = (v: string | null | undefined, latest: string | null | undefined): SummaryCell => {
    if (noHealth) return unk;
    const mark = versionMark(v, latest);
    if (mark === 'unused') return '–';
    if (mark === 'unknown')
      return { kind: 'mark', state: 'unknown', label: v ?? t.smNotServed, hint: v ?? t.smNotServed };
    const label = mark === 'latest' ? `${v} · ${t.smLatest}` : `${v} · ${t.smBehind} ${latest}`;
    return { kind: 'mark', state: mark === 'latest' ? 'fine' : 'overdue', label, hint: label };
  };
  const hours = r.agentHours === null ? null : `${r.atLeast ? t.wgAtLeast + ' ' : ''}${r.agentHours} h`;
  const cells: Record<string, SummaryCell> = {
    project: { kind: 'icon', icon: r.emoji ?? r.label.charAt(0), name: r.label },
    open: unreadCountCell(r.openSteps === null ? null : String(r.openSteps), r.readError, t.smCannotRead),
    yours: unreadCountCell(r.ownerSteps === null ? null : String(r.ownerSteps), r.readError, t.smCannotRead),
    runway: r.openSteps !== null && hours === null ? '–' : unreadCountCell(hours, r.readError, t.smCannotRead),
    harness: version(r.harnessVersion, r.latestHarness),
    bricks: version(r.bricksVersion, r.latestBricks),
    audit: noHealth ? unk : r.lastAudit ? fmt.day(r.lastAudit) : t.smNever,
  };
  const missingProc = noHealth ? unk : '–';
  for (const c of procedures) {
    const cell = procedureCell(r, c.kind);
    cells[`p:${c.kind}`] = cell
      ? {
          kind: 'mark',
          state: cell.state === 'never run' ? 'due' : cell.state,
          label: fmt.stateText(cell.state, cell.last),
        }
      : missingProc;
  }
  const missingOpt = noHealth ? unk : { kind: 'mark' as const, state: 'unknown' as const, label: t.smNotServed };
  for (const k of optInColumns) {
    const state = r.harnessOptIns?.[k];
    cells[`o:${k}`] = !state
      ? missingOpt
      : state === 'on'
        ? { kind: 'mark', state: 'fine', label: t.smOptInOn }
        : { kind: 'mark', state: 'due', label: state === 'off' ? t.smOptInOff : t.smOptInAbsent };
  }
  return cells;
}

/** F-166-T03: each periodic review's procedure, as the harness names it. */
const PROCEDURES: Record<string, string> = {
  audit: 'docs/agents/audit.md',
  maintenance: 'docs/agents/maintenance.md',
  token: 'docs/agents/rule-review.md',
  architecture: 'docs/agents/architecture-review.md',
  skills: 'docs/agents/skills.md',
};

/**
 * F-166-T03: Launch on the Summary tab: a `coding.start_job` proposal that runs a review's procedure in its repository,
 * behind the approval card; the agent commits on the job's branch and stops. Null for an unknown kind or repository.
 */
export function reviewJob(
  repo: string,
  kind: string,
): { request: string; tool: 'coding.start_job'; args: { repoId: string; agent: 'claude'; prompt: string } } | null {
  const procedure = Object.hasOwn(PROCEDURES, kind) ? PROCEDURES[kind] : undefined;
  if (!procedure || !REPO.test(repo)) return null;
  return {
    request: `Run the ${kind} review in ${repo}`,
    tool: 'coding.start_job',
    args: {
      repoId: repo,
      agent: 'claude',
      prompt:
        `Run this repository's periodic ${kind} review: follow ${procedure} and AGENTS.md, write its dated result ` +
        'document, commit on this branch and stop; do not push or open a pull request.',
    },
  };
}
