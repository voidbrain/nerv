import { maySign, signedText } from './agent-name.ts';
import { queueName } from './queue-runs.ts';
/**
 * F-173-T04: who acted (threads design, section 4). For a coding job the actor comes from the job record (its agent,
 * model and id, and who started it), never from what the agent writes about itself.
 */
export interface Actor {
  kind: 'owner' | 'agent' | 'nerv';
  agent?: string;
  model?: string;
  /** `owner` when the owner started the job or approved its card; the queue's name (`queue 2`) when a queue did. */
  onBehalfOf: string;
  jobId?: string;
}

export function codingJobActor(job: {
  agent: string;
  model: string | null;
  jobId: string;
  onBehalfOf?: string;
}): Actor {
  return {
    kind: 'agent',
    agent: job.agent,
    ...(job.model ? { model: job.model } : {}),
    onBehalfOf: job.onBehalfOf ?? 'owner',
    jobId: job.jobId,
  };
}

/** An argument that means to sign: `--as`, `--as=x`, and the ways it is mistyped (`-as`, `--AS`, a long dash). */
const SIGNS = /^[-\u2013\u2014]+as(?![a-z])/i;

/**
 * F-256-T87: nobody writes in the owner's name. A message that names an agent (`--as <name>` or `--as=<name>`) is shown as
 * the agent's, from any terminal; a name that reads as the owner's or as one of NERV's own is refused (src/agent-name.ts),
 * and so is any other form of `--as`. The terminal of a coding job (NERV_JOB_RUN) or of Claude Code (CLAUDECODE) must
 * name its agent. The owner's own terminal stays his; an agent in one with neither mark is not recognised.
 */
export function signedChat(
  args: string[],
  env: Record<string, string | undefined>,
  owners: readonly string[] = [],
): { ok: true; message: string; actor: string } | { ok: false; error: string } {
  const signs = args.filter((a) => SIGNS.test(a));
  const flag = signs[0];
  const at = flag === undefined ? -1 : args.indexOf(flag);
  const inOne = flag?.startsWith('--as=') === true;
  const name = (inOne ? flag.slice('--as='.length) : (args[at + 1] ?? '')).trim();
  const message = (at >= 0 ? [...args.slice(0, at), ...args.slice(at + (inOne ? 1 : 2))] : args).join(' ');
  if (!message) return { ok: false, error: 'Usage: chat [--as <agent>] "what you want"' };
  if (at < 0 && !env.NERV_JOB_RUN && !env.CLAUDECODE) return { ok: true, message, actor: 'owner' };
  if (at < 0 || signs.length > 1 || (flag !== '--as' && !inOne) || !maySign(name, owners))
    return {
      ok: false,
      error:
        'A message from an agent names the agent, never the owner or one of NERV\'s own: chat --as <agent> "text".',
    };
  return { ok: true, message: signedText(name, message), actor: name };
}

const WORDS = {
  en: { for: 'for', owner: 'owner', job: 'job', nerv: 'NERV' },
  it: { for: 'per', owner: 'owner', job: 'job', nerv: 'NERV' },
} as const;

/** One line naming the actor: "claude claude-opus-5-5 for owner, job f-173-t04-1a2b3c4d" (Italian: "per …, Q-02"). */
export function actorLine(actor: Actor, language: 'en' | 'it' = 'en'): string {
  const w = WORDS[language];
  if (actor.kind === 'owner') return w.owner;
  const who = actor.kind === 'nerv' ? w.nerv : [actor.agent, actor.model].filter(Boolean).join(' ');
  const behalf =
    actor.onBehalfOf === 'owner'
      ? w.owner
      : actor.onBehalfOf.replace(/^queue (\d+)$/, (_, n: string) => queueName(Number(n)));
  return `${who} ${w.for} ${behalf}${actor.jobId ? `, ${w.job} ${actor.jobId}` : ''}`;
}

/** Reads an actor stored as JSON; anything else reads as none. */
export function parseActor(value: unknown): Actor | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const a = JSON.parse(value) as Partial<Actor>;
    if (!a || !['owner', 'agent', 'nerv'].includes(a.kind as string) || typeof a.onBehalfOf !== 'string')
      return undefined;
    return a as Actor;
  } catch {
    return undefined;
  }
}
