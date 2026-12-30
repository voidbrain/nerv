/**
 * F-185-T53: a step that waits for "a look" does not wait for a person when NERV's own data already answers it. The look
 * names a role of the table (src/keeper-roles.ts); NERV reads what that role last left (src/role-times.ts) and says what
 * it saw and when. What the data do not answer stays open, with what to look at. Plain TypeScript.
 */
import { ROLES } from './keeper-duties.ts';
import { roleState, type RoleTimes } from './role-times.ts';

export type OwnLook =
  /** `saw`: what NERV saw and when, to write on the step. */
  | { answered: true; saw: string }
  /** `lookAt`: what a person has to look at, with why NERV could not. */
  | { answered: false; lookAt: string };

export function ownLook(look: { role: string }, times: RoleTimes, now = new Date()): OwnLook {
  const role = ROLES.find((r) => r.id === look.role);
  if (!role) return { answered: false, lookAt: `${look.role}: no such role in the table of roles` };
  const last = times.roles[role.id];
  const state = roleState(role, last, now);
  if (state === 'filled' && last?.at)
    return { answered: true, saw: `${role.id}: ${last.result} at ${last.at}, seen by NERV at ${now.toISOString()}` };
  return { answered: false, lookAt: `${role.id}: ${role.seen?.how.en ?? role.does.en} (now: ${state})` };
}
