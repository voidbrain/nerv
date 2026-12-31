/** F-256-T12, F-256-T15: what is wrong with the table of duties and roles (src/keeper-duties.ts, src/keeper-roles.ts). Plain TypeScript. */
import {
  enforcement,
  COSTS,
  DOERS,
  FINDING_KINDS,
  REACHES,
  RHYTHMS,
  type Doer,
  type Duty,
  type ProjectRole,
} from './duty-types.ts';
import { ROLES } from './keeper-roles.ts';
import { HISTORY, TROUBLES, troubleProblems } from './troubles.ts';

const CLOSED = ['implemented', 'verified', 'closed'];

/** What the backlog and the answers of the rules say, to hold the roles against. */
export interface RoleFacts {
  /** The status of each step. */
  steps: ReadonlyMap<string, string>;
  /** Who judges, as docs/rules-enforced.json and tools/rules-enforced.json name them. */
  judges: readonly string[];
}

function roleProblems(roles: readonly ProjectRole[], facts: RoleFacts | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of roles) {
    const say = (what: string) => out.push(`${r.id}: ${what}`);
    if (seen.has(r.id)) say('named twice');
    seen.add(r.id);
    if ([r.name, r.does, r.never, ...(r.seen ? [r.seen.how] : [])].some((w) => !w.en || !w.it))
      say('its words are missing in a language');
    if (!REACHES.includes(r.reach)) say('it does not say how far it reaches');
    if (!r.outside?.en || !r.outside.it) say('it does not say what it does with what belongs to no project');
    if (!RHYTHMS.includes(r.when?.rhythm) || !r.when.say.en || !r.when.say.it) say('it does not say when it acts');
    // Owner, 2026-12-30: "i would always enforce by default".
    if (enforcement(r) === 'no' && !r.step) say('nothing enforces it and no step will');
    if (!r.by?.length && r.held) say('held, and nobody carries it out');
    if (!r.by?.length && !r.step) say('nothing carries it out and no step will');
    if (r.by?.some((b) => !DOERS.includes(b))) say('nobody known carries it out');
    if (r.by?.length && !r.seen) say('nothing sees that it is done');
    if (!r.by?.length && r.seen) say('seen done, and nobody carries it out');
    // Owner, 2026-12-30: "can fake / think has run?" A role that stopped would show as done for ever.
    const limit = !!r.seen?.within && r.seen.within > 0;
    if (r.seen && !limit && !(r.seen.noLimit?.en && r.seen.noLimit.it))
      say('it has no time limit and does not say why');
    if (limit && r.seen?.noLimit) say('it has a time limit and says why it has none');
    const evidence = r.seen?.evidence;
    if (evidence && 'duty' in evidence && !FINDING_KINDS.includes(evidence.duty))
      say(`no duty looks for ${String(evidence.duty)}`);
    const status = r.step && facts ? (facts.steps.get(r.step) ?? null) : undefined;
    if (status === null) say(`its step ${r.step} is not in the backlog`);
    else if (status && CLOSED.includes(status))
      say(`its step ${r.step} is closed: say what carries it out, or name the step that will`);
  }
  for (const who of new Set(facts?.judges))
    if (!roles.some((r) => r.judges?.includes(who))) out.push(`${who}: judges a rule, and no role has that name`);
  return out;
}

/** What is wrong with a table of duties and roles; empty when it holds. */
export function dutyProblems(
  duties: readonly Duty[],
  roles: readonly ProjectRole[] = ROLES,
  facts?: RoleFacts,
): string[] {
  const out = roleProblems(roles, facts);
  // F-256-T58: what goes wrong is held against the real roles only; a table of test roles has none of its names.
  if (roles === ROLES) out.push(...troubleProblems(TROUBLES, roles), ...troubleProblems(HISTORY, roles));
  const seen = new Set<string>();
  for (const d of duties) {
    if (seen.has(d.id)) out.push(`${d.id}: named twice`);
    seen.add(d.id);
    if (!roles.some((r) => r.id === d.role)) out.push(`${d.id}: no role has it`);
    if (!DOERS.includes(d.by)) out.push(`${d.id}: nobody does it`);
    if (!COSTS.includes(d.cost)) out.push(`${d.id}: it does not say what it may cost`);
    if (d.by === 'code' && d.cost !== 'nothing') out.push(`${d.id}: plain code costs nothing`);
    if (d.look && d.by !== 'code') out.push(`${d.id}: only plain code looks`);
    if (d.repair && !DOERS.includes(d.reviewedBy as Doer)) out.push(`${d.id}: nobody reviews the repair`);
    if (d.repair && d.reviewedBy === d.by) out.push(`${d.id}: reviewed by the one who made it`);
  }
  for (const kind of FINDING_KINDS)
    if (!duties.some((d) => d.id === kind && d.look)) out.push(`${kind}: no duty looks for it`);
  return out;
}
