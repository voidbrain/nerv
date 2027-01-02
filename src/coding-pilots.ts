/**
 * F-193-T15: the coding pilots, `codingPilots` in config.json: who builds a step, with which program, model, effort and
 * rights (docs/design/F-193-coding-pilots.md). Six to start with; the settings change one by its id or add another. A
 * queue that names no pilot keeps its own program and model. The rights are enforced from F-193-T19. Plain TypeScript.
 */
import { claudeRefusal, effortRefusal, type ListedEffort } from './runner-models.ts';
import { RUNNERS, runnerModels, type Runner } from './queue-runs.ts';
import { testsOnlyRefusal } from './pilot-tests.ts';
import { QUEUE_MCP } from './queue-mcp-name.ts';
import {
  insideWorktree,
  jobCommandVerdict,
  jobHelperHookOutput,
  jobReadVerdict,
  splitSimpleCommand,
  type JobCommandVerdict,
} from './job-commands.ts';

/** What a pilot may do in its job: `helper` is the search helper, `commands` the project's own commands. */
const RIGHTS = ['read', 'search', 'web', 'change', 'commands', 'tests', 'helper'] as const;
/** The kinds of step a pilot takes. */
const KINDS = ['explain', 'repair', 'ordinary', 'interface', 'architecture', 'review'] as const;
const EFFORTS: readonly ListedEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface CodingPilot {
  id: string;
  name: string;
  runner: Runner;
  model: string;
  /** Absent: the model's own. */
  effort?: ListedEffort;
  rights: (typeof RIGHTS)[number][];
  takes: (typeof KINDS)[number][];
}

/** The pilots on offer, and the entries of the settings that are not, each with its reason. */
export interface CodingPilotList {
  pilots: CodingPilot[];
  refused: { id: string; reason: string }[];
}

const BUILDS: CodingPilot['rights'] = ['read', 'search', 'change', 'commands', 'tests'];

/** Scout starts on Haiku and Fixer on Codex: a local model takes a kind of step only once it passed it (F-126-T13). */
const STARTING: readonly CodingPilot[] = [
  {
    id: 'scout',
    name: 'Scout',
    runner: 'claude',
    model: 'claude-haiku-5-5',
    rights: ['read', 'search', 'web'],
    takes: ['explain'],
  },
  { id: 'fixer', name: 'Fixer', runner: 'codex', model: 'default', rights: BUILDS, takes: ['repair'] },
  {
    id: 'builder',
    name: 'Builder',
    runner: 'claude',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    rights: BUILDS,
    takes: ['ordinary'],
  },
  {
    id: 'interface',
    name: 'Interface',
    runner: 'claude',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    rights: BUILDS,
    takes: ['interface'],
  },
  {
    id: 'architect',
    name: 'Architect',
    runner: 'claude',
    model: 'claude-opus-5-6',
    effort: 'high',
    rights: [...BUILDS, 'helper', 'web'],
    takes: ['architecture'],
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    runner: 'claude',
    model: 'claude-opus-5-5',
    effort: 'medium',
    rights: ['read', 'search', 'tests'],
    takes: ['review'],
  },
];

const KEYS = ['name', 'runner', 'model', 'effort', 'rights', 'takes'];

function someOf<T extends string>(what: string, value: unknown, of: readonly T[]): T[] {
  const list = Array.isArray(value) ? (value as T[]) : [];
  if (!list.length || new Set(list).size !== list.length || list.some((v) => !of.includes(v)))
    throw new Error(`${what} lists one or more of ${of.join(', ')}, each once.`);
  return [...list];
}

/** One entry of the settings over the pilot it changes, if any; throws the reason it is refused. */
function checked(id: string, value: unknown, base: CodingPilot | undefined): CodingPilot {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw new Error('the id is lowercase letters, digits and dashes, up to 40.');
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`a pilot is an object with ${KEYS.join(', ')}.`);
  const own = value as Record<string, unknown>;
  const unknown = Object.keys(own).filter((k) => !KEYS.includes(k));
  if (unknown.length) throw new Error(`${unknown.join(', ')}: a pilot takes only ${KEYS.join(', ')}.`);

  const { name = base?.name, runner: program = base?.runner, rights = base?.rights, takes = base?.takes } = own;
  if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\u0000-\u001f<>]/.test(name))
    throw new Error('name is 1 to 40 characters.');
  if (!RUNNERS.includes(program as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
  const runner = program as Runner;
  // Another program does not have the old one's models, nor another model its effort.
  const model = own.model ?? (runner === base?.runner ? base.model : 'default');
  if (typeof model !== 'string' || !runnerModels(runner).includes(model))
    throw new Error(
      (runner === 'claude' && typeof model === 'string' && claudeRefusal(model)) ||
        `${runner} offers: ${runnerModels(runner).join(', ')}.`,
    );
  const effort = own.effort ?? (runner === base?.runner && model === base.model ? base.effort : undefined);
  if (effort !== undefined) {
    if (!EFFORTS.includes(effort as ListedEffort)) throw new Error(`effort is one of ${EFFORTS.join(', ')}.`);
    if (runner !== 'claude' && runner !== 'claude-sdk') throw new Error(`${runner} takes no effort setting.`);
    const refusal = effortRefusal(model, effort as ListedEffort);
    if (refusal) throw new Error(refusal);
  }
  return {
    id,
    name: name.trim(),
    runner,
    model,
    ...(effort !== undefined ? { effort: effort as ListedEffort } : {}),
    rights: someOf('rights', rights, RIGHTS),
    takes: someOf('takes', takes, KINDS),
  };
}

/** config.json `codingPilots`: only its shape stops a read; `codingPilots()` refuses a bad entry alone. */
export function validateCodingPilots(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid codingPilots: {"<pilot id>": {"runner": "codex", "model": "default"}}.');
  return value as Record<string, unknown>;
}

/** The one list of coding pilots: the six, changed and followed by the owner's own (`codingPilots` in config.json). */
export function codingPilots(own: Readonly<Record<string, unknown>> = {}): CodingPilotList {
  const list: CodingPilotList = { pilots: [], refused: [] };
  const added = Object.keys(own).filter((id) => !STARTING.some((p) => p.id === id));
  for (const id of [...STARTING.map((p) => p.id), ...added]) {
    const base = STARTING.find((p) => p.id === id);
    try {
      list.pilots.push(checked(id, Object.hasOwn(own, id) ? own[id] : {}, base));
    } catch (e) {
      list.refused.push({ id, reason: (e as Error).message });
    }
  }
  return list;
}

/** What the check before a call needs of a pilot. */
export type PilotRights = { name: string; rights: readonly string[] };

/** Whether the list holds rights, one or more, each as it is written here. */
const areRights = (rights: unknown): rights is CodingPilot['rights'] =>
  Array.isArray(rights) && rights.length > 0 && rights.every((r) => (RIGHTS as readonly unknown[]).includes(r));

/**
 * Whether NERV can hold the program to these rights: the `claude` program to any, by its tool list and the check before
 * each call. Every other program gives each job the same tools, so it keeps only the plain rights of a job that builds.
 */
export function runnerKeepsRights(program: string, rights: readonly string[]): boolean {
  if (!areRights(rights)) return false;
  return program === 'claude' || (rights.length === BUILDS.length && BUILDS.every((r) => rights.includes(r)));
}

/** The list without the pilots whose program cannot keep their rights: those are refused, with the reason. */
export function offeredPilots({ pilots, refused }: CodingPilotList): CodingPilotList {
  const keeps = (p: CodingPilot) => runnerKeepsRights(p.runner, p.rights);
  const reason = (p: CodingPilot) => `${p.runner} cannot be held to these rights, only to ${BUILDS.join(', ')}.`;
  return {
    pilots: pilots.filter(keeps),
    refused: [...refused, ...pilots.filter((p) => !keeps(p)).map((p) => ({ id: p.id, reason: reason(p) }))],
  };
}

const has = (pilot: PilotRights, right: CodingPilot['rights'][number]): boolean =>
  areRights(pilot.rights) && pilot.rights.includes(right);

/** F-258-T06: whether the pilot has the right to the web. No job has a web tool yet, so the right gives none. */
export const pilotMayUseWeb = (pilot: PilotRights): boolean => has(pilot, 'web');

/** The rights that give a tool of a job, one of them is enough; a tool that is not here is refused. */
const TOOL_RIGHTS = new Map<string, readonly CodingPilot['rights'][number][]>([
  ['Read', ['read']],
  ['Glob', ['search']],
  ['Grep', ['search']],
  ['Edit', ['change']],
  ['Write', ['change']],
  ['Bash', ['commands', 'tests']],
  ['Agent', ['helper']],
]);
const mayUse = (pilot: PilotRights, tool: string): boolean =>
  TOOL_RIGHTS.get(tool)?.some((right) => has(pilot, right)) ?? false;

/** A job's tools narrowed to the pilot's rights: never one that the job does not have. */
export const pilotTools = (pilot: PilotRights, jobs: readonly string[]): string[] =>
  jobs.filter((tool) => mayUse(pilot, tool));

/** What git changes, and what it prints of a file: it needs the right itself, beside the one to run commands. */
const GIT_NEEDS = new Map<string, 'change' | 'read'>([
  ...['add', 'commit', 'restore', 'rm', 'mv'].map((sub) => [sub, 'change'] as const),
  ...['show', 'diff', 'log'].map((sub) => [sub, 'read'] as const),
]);

/** Why the pilot may not run this command; undefined when its rights allow it. */
function commandRefusal(pilot: PilotRights, command: string, worktree: string): string | undefined {
  const [program, sub = ''] = splitSimpleCommand(command) ?? [];
  // A pilot that writes but does not read runs no code of its own: it could print what the pilot may not read.
  const blind = has(pilot, 'change') && !has(pilot, 'read') && program !== 'git';
  const why = !has(pilot, 'commands') || blind ? testsOnlyRefusal(command, worktree) : undefined;
  if (why) return `${pilot.name} ${why}.`;
  const needs = program === 'git' ? GIT_NEEDS.get(sub) : undefined;
  return needs && !has(pilot, needs) ? `${pilot.name} has no right to ${needs}, so not to git ${sub}.` : undefined;
}

/**
 * F-193-T19: the check before each call. A right is needed first; then the job's own check holds, so a pilot never does
 * more than a job may, whatever its settings ask for. Null: nothing against it, and the program's own rules decide as in
 * any job (what a change may touch, the queue's own tools).
 */
export function pilotCallVerdict(
  pilot: PilotRights,
  tool: string,
  input: Record<string, unknown>,
  worktree: string,
): JobCommandVerdict | null {
  const no = (why: string) => ({ ok: false as const, why });
  if (tool.startsWith(`mcp__${QUEUE_MCP}__`)) return null;
  if (tool === 'WebSearch' || tool === 'WebFetch')
    return no(pilotMayUseWeb(pilot) ? 'The web: no job has it yet.' : `${pilot.name} has no right to the web.`);
  // Agent's name before Claude Code 2.1.63.
  const known = tool === 'Task' ? 'Agent' : tool;
  if (!mayUse(pilot, known)) return no(`${pilot.name} has no right to use ${tool}.`);
  if (known === 'Bash') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    const why = commandRefusal(pilot, command, worktree);
    return why ? no(why) : jobCommandVerdict(command, worktree);
  }
  if (known === 'Agent') {
    const out = jobHelperHookOutput(tool, input).hookSpecificOutput;
    return out.permissionDecision === 'allow' ? { ok: true } : no(out.permissionDecisionReason);
  }
  if (known === 'Edit' || known === 'Write') {
    const path = input.file_path;
    if (typeof path !== 'string' || !insideWorktree(worktree, path))
      return no(`${String(path)} is outside the job's worktree.`);
    // The tests run the packages too.
    return /(^|[\\/])node_modules([\\/]|$)/i.test(path) && !has(pilot, 'commands')
      ? no(`${pilot.name} may run tests only, so it changes no package.`)
      : null;
  }
  if (known === 'Grep' && input.output_mode === 'content' && !has(pilot, 'read'))
    return no(`${pilot.name} has no right to read, so Grep gives it file names only.`);
  return jobReadVerdict(known, input, worktree);
}

/** The `PreToolUse` decision for a pilot's call; `text` is the pilot as the hook got it: unread, it refuses each call. */
export function pilotHookOutput(text: string, tool: unknown, input: unknown, worktree: string) {
  let verdict: JobCommandVerdict | null = { ok: false, why: 'NERV cannot read the rights of this pilot.' };
  try {
    const pilot = JSON.parse(text) as Partial<PilotRights> | null;
    if (typeof pilot?.name === 'string' && areRights(pilot.rights) && typeof tool === 'string')
      verdict = pilotCallVerdict(
        pilot as PilotRights,
        tool,
        input && typeof input === 'object' ? (input as Record<string, unknown>) : {},
        worktree,
      );
  } catch (e) {
    verdict = { ok: false, why: `NERV cannot check this call: ${(e as Error).message}` };
  }
  if (!verdict) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: verdict.ok ? ('allow' as const) : ('deny' as const),
      permissionDecisionReason: verdict.ok ? 'Within the rights of the pilot.' : verdict.why,
    },
  };
}

/** The setting `codingPackages`: npm packages, each at an exact version. */
export function validateCodingPackages(list: unknown): string[] {
  const ok = (p: unknown): p is string =>
    typeof p === 'string' &&
    /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(p);
  if (!Array.isArray(list) || !list.every(ok))
    throw new Error('Invalid codingPackages: a list of npm packages at an exact version, like "left-pad@1.3.0".');
  return [...list];
}
