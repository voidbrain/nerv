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

/**
 * F-256-T87: nobody writes in the owner's name. A message that names an agent (`--as <name>`) is shown as the agent's,
 * from any terminal. One of a coding agent carries NERV_JOB_RUN: without a name, or as the owner, its message is
 * refused. The owner's own terminal stays his.
 */
export function signedChat(
  args: string[],
  env: Record<string, string | undefined>,
): { ok: true; message: string; actor: string } | { ok: false; error: string } {
  const at = args.indexOf('--as');
  const name = at >= 0 ? (args[at + 1] ?? '').trim() : '';
  const message = (at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args).join(' ');
  if (!message) return { ok: false, error: 'Usage: chat [--as <agent>] "what you want"' };
  if (at < 0 && !env.NERV_JOB_RUN) return { ok: true, message, actor: 'owner' };
  if (!name || !/^[\w.-]{1,40}$/.test(name) || name.toLowerCase() === 'owner')
    return { ok: false, error: 'A message from an agent names the agent, never the owner: chat --as <agent> "text".' };
  return { ok: true, message: `[${name}] ${message}`, actor: name };
}

/** The text to send as the chat message, or an error when it may not be sent. */
export function signedChatText(args: string[], env: Record<string, string | undefined>): string {
  const signed = signedChat(args, env);
  if (!signed.ok) throw new Error(signed.error);
  return signed.message;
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
