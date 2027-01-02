/**
 * F-256-T45: finds, with no model, the open steps that another step may have overtaken. Three kinds of candidate:
 * `near` (a step closed or added since the last round and an open step the harness's overlap comparison ranks close),
 * `built` (an open step whose named files exist, or whose named pull requests are merged) and `dead-pin` (a pin of the
 * coordinator's positions with nothing open); a fourth, `decision`, pairs a new or changed decision with the open steps
 * nearest to it, and a new step with the decisions nearest to it. A pair already judged is not read again until one of the two changes.
 * Judging the candidates is F-256-T94. Plain TypeScript; the caller reads the steps, files and pins.
 */
import { createHash } from 'node:crypto';
import { neighbours, stepText, type OverlapStep } from '../tools/overlap.mjs';

export interface OvertakenStep extends OverlapStep {
  /** Files the step names it will write or change. */
  resources?: string[];
}

export interface OvertakenInput {
  /** Every step of every project; another project's id carries its prefix ("repo:F-001-T01"). */
  steps: OvertakenStep[];
  /** Ids of the steps closed or added since the last round. */
  changed: string[];
  /** Ids the coordinator's positions pin. */
  pins?: string[];
  /** Paths that exist on main. */
  files?: string[];
  /** Numbers of merged pull requests. */
  mergedPrs?: number[];
  /** Decisions of docs/decisions and the standing decisions: an id and the text. */
  decisions?: { id: string; text: string }[];
  /** Ids of the decisions new or changed since the last round. */
  changedDecisions?: string[];
  /** Pairs already judged: the pair's key, and the fingerprint it had then. */
  judged?: Record<string, string>;
}

export interface OvertakenCandidate {
  kind: 'near' | 'built' | 'dead-pin' | 'decision';
  step: string;
  other?: string;
  score?: number;
  reason: string;
  /** Names the pair (or the step) for the judged record. */
  key: string;
  /** Changes when either step's text changes. */
  fingerprint: string;
}

/** The share of likeness from which a step is read against a newer one. */
const NEAR = 0.3;
/** How many nearest open steps are read for each changed step. */
const NEAREST = 3;
const CLOSED = ['verified', 'closed', 'implemented'];
/** A step that is built still holds its pin: its check is to come. */
const OVER = ['verified', 'closed'];

/** The steps added or closed since `before`, the status each had at the last round. */
export const addedOrClosed = (steps: readonly OvertakenStep[], before: ReadonlyMap<string, string>): string[] =>
  steps
    .filter((s) => {
      const was = before.get(s.id);
      return was === undefined || (CLOSED.includes(s.status ?? '') && !CLOSED.includes(was));
    })
    .map((s) => s.id);

export const pairKey = (a: { id: string }, b: { id: string }): string => [a.id, b.id].sort().join(' and ');
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
export const pairFingerprint = (a: OverlapStep, b: OverlapStep): string =>
  hash([stepText(a), stepText(b)].sort().join('\n'));

export function findOvertaken(input: OvertakenInput): OvertakenCandidate[] {
  const byId = new Map(input.steps.map((s) => [s.id, s]));
  const open = input.steps.filter((s) => !CLOSED.includes(s.status ?? ''));
  const found: OvertakenCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: OvertakenCandidate) => {
    if (seen.has(c.key) || input.judged?.[c.key] === c.fingerprint) return;
    seen.add(c.key);
    found.push(c);
  };

  // New or closed steps against the nearest open ones: the comparison of tools/overlap.mjs, not a second one.
  const subjects = input.changed.flatMap((id) => byId.get(id) ?? []);
  const near = neighbours(input.steps, subjects);
  for (const a of subjects)
    for (const { step: b, score } of (near.get(a.id) ?? []).slice(0, NEAREST)) {
      if (score < NEAR || CLOSED.includes(b.status ?? '')) continue;
      add({
        kind: 'near',
        step: b.id,
        other: a.id,
        score,
        reason: `${a.id} is ${CLOSED.includes(a.status ?? '') ? 'closed' : 'new'} and reads close to ${b.id}`,
        key: pairKey(a, b),
        fingerprint: pairFingerprint(a, b),
      });
    }

  // A decision is read as a step that stays open, in a comparison of its own: in the one above it would take the place
  // of a step, and its words would move the scores.
  const asStep = new Map<string, OverlapStep>(
    (input.decisions ?? []).map((d) => [
      d.id,
      { id: d.id, title: d.id, goal: d.text, acceptance: [], status: 'decided' } as OverlapStep,
    ]),
  );
  const changed = (input.changedDecisions ?? []).flatMap((id) => asStep.get(id) ?? []);
  const asked = asStep.size ? [...subjects.filter((s) => !CLOSED.includes(s.status ?? '')), ...changed] : [];
  const paired = asked.length ? neighbours([...input.steps, ...asStep.values()], asked) : new Map();
  for (const a of asked) {
    const isNew = asStep.has(a.id);
    const others = (paired.get(a.id) ?? []) as { step: OverlapStep; score: number }[];
    for (const { step: b, score } of others.filter((o) => asStep.has(o.step.id) !== isNew).slice(0, NEAREST)) {
      if (score < NEAR || CLOSED.includes(b.status ?? '')) continue;
      const [s, d] = isNew ? [b, a] : [a, b];
      add({
        kind: 'decision',
        step: s.id,
        other: d.id,
        score,
        reason: `${d.id} is ${isNew ? 'new' : 'older'} and ${s.id} may not follow it`,
        key: pairKey(s, d),
        fingerprint: pairFingerprint(s, d),
      });
    }
  }

  // An open step whose files exist or whose pull requests merged may be built already.
  const files = new Set(input.files);
  const merged = new Set(input.mergedPrs);
  for (const s of open) {
    const named = s.resources ?? [];
    const prs = [...stepText(s).matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    const why = named.length && named.every((f) => files.has(f)) ? 'its files exist' : null;
    const done = prs.find((n) => merged.has(n));
    if (!why && done === undefined) continue;
    add({
      kind: 'built',
      step: s.id,
      reason: why ?? `#${done} is merged`,
      key: s.id,
      fingerprint: hash(stepText(s) + (s.resources ?? []).join(',')),
    });
  }

  // A pin whose step is closed or unknown pins nothing.
  for (const id of [...new Set(input.pins)].sort())
    if (!byId.has(id) || OVER.includes(byId.get(id)!.status ?? ''))
      add({
        kind: 'dead-pin',
        step: id,
        reason: byId.has(id) ? `${id} is closed` : `${id} is not in any backlog`,
        key: `pin ${id}`,
        fingerprint: hash(`${id} ${byId.get(id)?.status ?? 'unknown'}`),
      });
  return found;
}
