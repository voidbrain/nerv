/**
 * F-169-T13 (owner 2026-12-06, "a status recap for all"): why a step is where it is, from the live index node and its
 * record, with no model call: its state, the prerequisites it still waits on with where each stands, the first block its
 * chain reaches, and the record's latest next action as one sentence. No framework.
 */
import type { WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';
import { depStatus, type DepStatus } from './workshop-cards.ts';
import type { StepBlock } from './workshop-runway.ts';

export type RecapState = 'done' | 'verify' | 'available' | 'waiting' | 'blocked';

export interface StepRecap {
  state: RecapState;
  /** The prerequisites not done yet, in the step's order, each with where it stands. */
  waits: { id: string; status: DepStatus }[];
  block: StepBlock | null;
}

type RecapNode = Pick<WorkGraphNode, 'state' | 'status' | 'ownerKind' | 'dependsOn' | 'block'> & {
  category?: string | null;
  lane?: string | null;
  agentHours?: number | null;
  ownerHours?: number | null;
};

export function stepRecap(node: RecapNode, nodeOf: (id: string) => RecapNode | undefined): StepRecap {
  const state: RecapState =
    node.state === 'done'
      ? 'done'
      : toVerify(node)
        ? 'verify'
        : node.state === 'available'
          ? 'available'
          : node.state === 'blocked'
            ? 'blocked'
            : 'waiting';
  const open = state === 'available' || state === 'waiting' || state === 'blocked';
  const waits = open
    ? node.dependsOn.map((id) => ({ id, status: depStatus(nodeOf(id)) })).filter((w) => w.status !== 'done')
    : [];
  return { state, waits, block: open && state !== 'available' ? node.block : null };
}

export interface RecapWords {
  state: Record<RecapState, string>;
  status: Record<DepStatus, string>;
  waitingOn: string;
  block: (b: StepBlock) => string;
}

/** The recap in one line, for a card's hover title and the List view: "Waiting on 🚦 Alpha:F-001-T01 (Ready)". */
export function recapLine(r: StepRecap, words: RecapWords, label: (id: string) => string): string {
  const parts = [words.state[r.state]];
  if (r.waits.length)
    parts.push(`${words.waitingOn} ${r.waits.map((w) => `${label(w.id)} (${words.status[w.status]})`).join(', ')}`);
  else if (r.block) parts.push(words.block(r.block));
  return parts.join(' · ');
}

const MAX_NEXT = 280;

/**
 * The record's latest next action: the first entry of its "Next action / closure evidence" line, as one sentence
 * without Markdown, and its day when the entry starts with one; null when the record has no such line.
 * F-190-T01: a JSON-and-prose record (harness 12.4.0) keeps it as the first line of its `## Notes`, newest first.
 */
export function nextActionOf(markdown: string): { day: string | null; text: string } | null {
  const line =
    /^\*\*Next action[^*\n]*:\*\*[ \t]*(.+)$/m.exec(markdown)?.[1] ??
    /^## Notes[ \t]*\n(?:[ \t]*\n)*(?!#)([^\n]*\S[^\n]*)$/m.exec(markdown)?.[1];
  if (!line) return null;
  const plain = line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .trim();
  const dated = /^(\d{4}-\d{2}-\d{2}):?\s+/.exec(plain);
  const rest = dated ? plain.slice(dated[0].length) : plain;
  const end = /\.(?=\s|$)/.exec(rest);
  let text = (end ? rest.slice(0, end.index + 1) : rest).trim();
  if (!text) return null;
  if (text.length > MAX_NEXT) text = text.slice(0, MAX_NEXT - 1).trimEnd() + '…';
  return { day: dated?.[1] ?? null, text };
}
