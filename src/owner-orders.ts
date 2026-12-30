/**
 * F-256-T47: an order the owner gave an agent in chat, with no step behind it. The look of src/unbuilt-approvals.ts
 * reads decision documents; this part reads the owner's own messages. A reader (a local model, in the service) names
 * each order of a message and the step that carries it out, if it knows one; the plan has the last word on whether
 * that step exists. Nothing of the chat is kept but the day and the one sentence. Plain TypeScript, no model here.
 */
import type { Found, Reading } from './keeper.ts';
import type { PlanStep } from './unbuilt-approvals.ts';

export interface OwnerMessage {
  day: string;
  text: string;
}
export interface OrderVerdict {
  /** The one sentence that is the order. */
  order: string;
  /** The step the reader says carries it out, or null. */
  step: string | null;
}
/** Names the orders of one message (none for a question or thanks), given the ids of the steps of the plan. */
export type OrderReader = (message: OwnerMessage, known: readonly string[]) => Promise<OrderVerdict[]>;

/** The orders of the owner's messages with no step in the plan; null messages mean the chat could not be read. */
export async function orderReading(
  project: string,
  messages: readonly OwnerMessage[] | null,
  steps: readonly PlanStep[],
  read: OrderReader,
): Promise<Reading> {
  if (!messages) return { unread: "The owner's messages to the agents cannot be read." };
  const known = steps.map((s) => s.id);
  const found: Found[] = [];
  try {
    for (const m of messages)
      for (const v of await read(m, known)) {
        if (v.step && known.includes(v.step)) continue;
        const order = v.order.replace(/\s+/g, ' ').trim().slice(0, 200);
        found.push({
          subject: `${project} chat ${m.day} ${order.slice(0, 60)}`,
          what: `The owner ordered on ${m.day}, and no step carries it out: ${order}`,
          clears: 'The step that carries it out is recorded, or the owner says it is not wanted.',
          since: `${m.day}T00:00:00.000Z`,
        });
      }
  } catch (e) {
    return { unread: `The owner's messages could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { found };
}
