/**
 * F-193-T15: the coding pilots, `codingPilots` in config.json: who builds a step, with which program, model, effort and
 * rights (docs/design/F-193-coding-pilots.md). Six to start with; the settings change one by its id or add another. A
 * queue that names no pilot keeps its own program and model. The rights are enforced from F-193-T19. Plain TypeScript.
 */
import { claudeRefusal, effortRefusal, type ListedEffort } from './runner-models.ts';
import { RUNNERS, runnerModels, type Runner } from './queue-runs.ts';
import {
  READ_TOOLS,
  insideWorktree,
  jobCommandVerdict,
  jobHelperHookOutput,
  jobReadVerdict,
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

/** Programs with no tool list: they cannot be told to leave a tool out, so they keep only a job's own rights. */
const NO_TOOL_LIST: readonly Runner[] = ['codex', 'opencode-local'];

/** Whether the program can keep these rights: one with a tool list, always; one without, only the plain build rights. */
export function runnerKeepsRights(runner: Runner, rights: readonly string[]): boolean {
  if (!NO_TOOL_LIST.includes(runner)) return true;
  return rights.length === BUILDS.length && BUILDS.every((r) => rights.includes(r));
}

/** The pilots a program can keep the rights of: the others are not offered. */
export const offeredPilots = (pilots: readonly CodingPilot[]): CodingPilot[] =>
  pilots.filter((p) => runnerKeepsRights(p.runner, p.rights));

/** F-258-T06: whether the pilot may use the web: only when its rights say so. */
export const pilotMayUseWeb = (pilot: RightsOf): boolean => pilot.rights.includes('web');

/** What the check before a call needs of a pilot: its name and rights. */
type RightsOf = { name: string; rights: readonly string[] };

const WEB_TOOLS = ['WebSearch', 'WebFetch'];
/** The tool of each right that names one; read is Read, search is Glob and Grep. */
const TOOL_RIGHT: Record<string, (p: RightsOf) => boolean> = {
  Read: (p) => p.rights.includes('read'),
  Glob: (p) => p.rights.includes('search'),
  Grep: (p) => p.rights.includes('search'),
  Edit: (p) => p.rights.includes('change'),
  Write: (p) => p.rights.includes('change'),
  Bash: (p) => p.rights.includes('commands') || p.rights.includes('tests'),
  Agent: (p) => p.rights.includes('helper'),
  WebSearch: pilotMayUseWeb,
  WebFetch: pilotMayUseWeb,
};

/** A job's tools narrowed to the pilot's rights; the web only when the pilot has it. */
export function pilotTools(pilot: RightsOf, jobs: readonly string[]): string[] {
  const tools = jobs.filter((t) => TOOL_RIGHT[t]?.(pilot));
  return pilotMayUseWeb(pilot) ? [...tools, ...WEB_TOOLS] : tools;
}

const TESTS_ONLY = /^(npm test|npm run test[\w:-]*|node --test( [\w./-]+)*)$/;

/**
 * F-193-T19: the check before each call. A right is needed first; then the job's own check holds, so a pilot never does
 * more than a job may, whatever its settings ask for.
 */
export function pilotCallVerdict(
  pilot: RightsOf,
  tool: string,
  input: Record<string, unknown>,
  worktree: string,
): JobCommandVerdict {
  const tools = tool === 'Task' ? 'Agent' : tool;
  if (!TOOL_RIGHT[tools]?.(pilot)) return { ok: false, why: `${pilot.name} has no right to use ${tool}.` };
  if (tools === 'Bash') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!pilot.rights.includes('commands') && !TESTS_ONLY.test(command))
      return { ok: false, why: `${pilot.name} may run tests only.` };
    return jobCommandVerdict(command, worktree);
  }
  if ((READ_TOOLS as readonly string[]).includes(tools)) return jobReadVerdict(tools, input, worktree);
  if (tools === 'Agent') {
    const out = jobHelperHookOutput(tool, input).hookSpecificOutput;
    return out.permissionDecision === 'allow' ? { ok: true } : { ok: false, why: out.permissionDecisionReason };
  }
  // Edit and Write stay inside the worktree, as in any job; the web has no other check.
  if (tools === 'Edit' || tools === 'Write') {
    const path = input.file_path;
    return typeof path === 'string' && insideWorktree(worktree, path)
      ? { ok: true }
      : { ok: false, why: `${String(path)} is outside the job's worktree.` };
  }
  return { ok: true };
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
