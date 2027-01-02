// What a merge train writes into the steps that name its members (F-155-T03, F-155-T08). merge-when-green.mjs uses it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** F-155-T08: a member named by more steps than this (a closing sweep) is logged once, not written into each step. */
const WIDE_SWEEP = 5;

/**
 * The step files under `dir` that name one of the members in their prs, each with the members it names (F-155-T03).
 * A member that more than WIDE_SWEEP steps name is left out: writing into each would collide with every open PR that
 * changes one of them, and push the train's file list past what GitHub gives for a PR (F-155-T08).
 * None in a project on a Harness before 14.13.0: its check refuses a step with a history, and this lander may be newer
 * than the project it lands in (review of #699).
 */
export const memberSteps = (dir, members) => {
  let settings;
  try {
    settings = JSON.parse(readFileSync(join(dir, '.harness.json'), 'utf8'));
  } catch {
    return []; // no settings: no Harness that is known to accept a history
  }
  const [major, minor] = String(settings.version ?? '')
    .split('.')
    .map(Number);
  if (!(major > 14 || (major === 14 && minor >= 13))) return [];
  const tasks = settings.workItems?.tasks ?? 'docs/work/tasks';
  if (!existsSync(join(dir, tasks))) return [];
  const named = readdirSync(join(dir, tasks))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => {
      try {
        const step = JSON.parse(readFileSync(join(dir, tasks, f), 'utf8'));
        const landed = members.filter((m) => Array.isArray(step.prs) && step.prs.some((p) => p?.pr === Number(m.n)));
        return landed.length ? [{ path: `${tasks}/${f}`, step, landed }] : [];
      } catch {
        return []; // check:work reports a step file that is not JSON
      }
    });
  const wide = members.filter((m) => named.filter((s) => s.landed.includes(m)).length > WIDE_SWEEP);
  return named.map((s) => ({ ...s, landed: s.landed.filter((m) => !wide.includes(m)) })).filter((s) => s.landed.length);
};

/**
 * The step with its history: in its place when it has one, else just before `validation`, lines a PR hardly ever
 * changes; as the last field it collided with every open PR that adds a last field (review of #699).
 */
export const withHistory = (step, history) => {
  if (step.history || !('validation' in step)) return { ...step, history };
  return Object.fromEntries(
    Object.entries(step).flatMap((e) => (e[0] === 'validation' ? [['history', history], e] : [e])),
  );
};
