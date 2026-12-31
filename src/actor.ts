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
