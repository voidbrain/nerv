/**
 * B-497-T12: what ran in a request that never reached its answer. Only what may have changed something is done; a look
 * (a tool of effect `read`) is told as a look, for the owner once read "Done: memory.recall." for a daily check that
 * nobody had set up. A tool NERV does not know counts as a change. Plain TypeScript.
 */
import { toolDocs } from './executors.ts';
import { doneReply } from './misato.ts';

export interface Ran {
  tool: string;
  args: Record<string, unknown>;
}

const isLook = (r: Ran): boolean => toolDocs.find((d) => d.name === r.tool)?.effect === 'read';

export const changes = (ran: Ran[]): Ran[] => ran.filter((r) => !isLook(r));

function lookedReply(language: 'it' | 'en', ran: Ran[]): string {
  const what = [...new Set(ran.map((r) => r.tool))].join(', ');
  return language === 'it'
    ? `Non ci sono riuscita: ho solo guardato (${what}) e non ho cambiato nulla. Prova a chiedermelo con altre parole.`
    : `I did not manage it: I only looked (${what}) and changed nothing. Try asking me in other words.`;
}

/** How a request ends that stops after what ran, and what the owner reads. In NERV's own watch a look is the whole job. */
export function ranReply(language: 'it' | 'en', ran: Ran[], watch: boolean): ['done' | 'failed', string] {
  const changed = watch ? ran : changes(ran);
  return changed.length ? ['done', doneReply(language, changed)] : ['failed', lookedReply(language, ran)];
}
