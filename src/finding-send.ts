/**
 * F-166-T18: the choices made on a review's findings in one Summary panel, and their Send. Plain TypeScript, no
 * framework (the component only binds it). The limits are shared with the server's checks (src/new-record.ts and
 * src/finding-decisions.ts) and keep the worst case under the 40,000 bytes the server reads per request. Send proposes
 * the accepted findings first (one solution.new_record_pr, one approval card that authorises only those records) and
 * saves the declines only once the card is proposed, so a failing send saves nothing and keeps every choice.
 */

import type { Measure } from './review-marks.ts';

/** Per send: accepted findings (one PR), declines, and characters per finding text, evidence and reason. */
export const SEND_LIMITS = { accepted: 10, declined: 20, text: 600, evidence: 300, reason: 500 } as const;

export interface FindingDraft {
  repo: string;
  review: string;
  finding: { key?: string; text: string; evidence: string | null };
  decision: 'accepted' | 'declined';
  reason: string;
  /** F-166-T36: an accepted finding's measure ('' for none), its skill, and the run day the finding is from. */
  measure?: Measure;
  skill?: string;
  last?: string;
}

/** The choices not sent yet, by finding key (the key names the project, review, id, text and evidence). */
export type FindingDrafts = ReadonlyMap<string, FindingDraft>;

/** Accept or Decline; choosing the chosen one again takes it back, the other choice replaces it. */
export function toggleDraft(drafts: FindingDrafts, draft: FindingDraft): FindingDrafts {
  const key = draft.finding.key!;
  const next = new Map(drafts);
  if (drafts.get(key)?.decision === draft.decision) next.delete(key);
  else next.set(key, draft);
  return next;
}

export function draftsOf(drafts: FindingDrafts, repo: string): FindingDraft[] {
  return [...drafts.values()].filter((d) => d.repo === repo);
}

/** True when a send would pass the limits: Send is then disabled and refused. */
export function overLimit(list: readonly FindingDraft[]): boolean {
  const n = (d: FindingDraft['decision']) => list.filter((x) => x.decision === d).length;
  return n('accepted') > SEND_LIMITS.accepted || n('declined') > SEND_LIMITS.declined;
}

/** A finding's text as sent: one line, at most SEND_LIMITS.text characters, cut with an ellipsis. */
export function requestText(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= SEND_LIMITS.text ? line : `${line.slice(0, SEND_LIMITS.text - 1).trimEnd()}…`;
}

/** Inspect: a URL opens outside, a Markdown document of the project in the dialog, any other path is only named. */
export function evidenceKind(evidence: string | null): 'url' | 'doc' | 'path' | 'none' {
  if (!evidence) return 'none';
  if (/^https:\/\//.test(evidence)) return 'url';
  return /^docs\/[A-Za-z0-9._/-]+\.md$/.test(evidence) && !evidence.split('/').includes('..') ? 'doc' : 'path';
}

export type Request = (path: string, init?: { method: string; body: string }) => Promise<unknown>;

/** What a send did: the accepted keys on a proposed card, the declines saved, and why it stopped ('limit' or words). */
export interface SendResult {
  sent: string[];
  declined: { key: string; reason: string }[];
  error: string | null;
}

export async function sendFindingDecisions(
  repo: string,
  list: readonly FindingDraft[],
  request: Request,
): Promise<SendResult> {
  if (overLimit(list)) return { sent: [], declined: [], error: 'limit' };
  const accepted = list
    .filter((d) => d.decision === 'accepted')
    .map((d) => ({
      key: d.finding.key!,
      review: d.review,
      text: requestText(d.finding.text),
      evidence: d.finding.evidence,
      // F-166-T36: on the card the owner approves.
      ...(d.measure && d.last ? { measure: d.measure, last: d.last } : {}),
      ...(d.measure === 'skill' && d.last ? { skill: (d.skill ?? '').trim() } : {}),
    }));
  const declined = list
    .filter((d) => d.decision === 'declined')
    .map((d) => ({ key: d.finding.key!, reason: d.reason.trim().slice(0, SEND_LIMITS.reason) }));
  const sent: string[] = [];
  try {
    if (accepted.length) {
      const args = { repo, findings: accepted };
      const proposal = (await request('live-index/records/propose', { method: 'POST', body: JSON.stringify(args) })) as
        { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return { sent, declined: [], error: proposal.message };
      const act = (await request('actions', {
        method: 'POST',
        body: JSON.stringify({ request: proposal.title, tool: 'solution.new_record_pr', args, stage: 'production' }),
      })) as { outcome: string; reason?: string };
      if (act.outcome !== 'approval' && act.outcome !== 'grant')
        return { sent, declined: [], error: act.reason ?? act.outcome };
      sent.push(...accepted.map((f) => f.key));
    }
    if (declined.length)
      await request('live-index/finding-decisions', { method: 'PUT', body: JSON.stringify({ declines: declined }) });
    return { sent, declined, error: null };
  } catch (e) {
    return { sent, declined: [], error: e instanceof Error ? e.message : String(e) };
  }
}
