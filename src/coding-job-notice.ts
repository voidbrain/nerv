/**
 * B-450 (owner 2026-12-18): what a coding job came to, kept as data beside its inbox line, and how Telegram shows it:
 * an emoji by outcome, the queue, step and title, the PR and duration, then a short summary. ⏰ is only for reminders.
 */
export const CODING_OUTCOMES = ['done', 'failed', 'waiting', 'skipped', 'stopped', 'started'] as const;
export type CodingJobOutcome = (typeof CODING_OUTCOMES)[number];

import type { Actor } from './actor.ts';

export interface CodingJobNotice {
  outcome: CodingJobOutcome;
  jobId: string;
  repoId: string;
  stepId?: string;
  title?: string;
  /** The queue that ran the job (`queue 2` → 2). */
  queue?: number;
  durationMs?: number;
  summary?: string;
  prUrl?: string;
}

const EMOJI: Record<CodingJobOutcome, string> = {
  done: '✅',
  failed: '❌',
  waiting: '⏸️',
  skipped: '⏭️',
  stopped: '🛑',
  started: '▶️',
};

const WORDS = {
  en: { digest: (n: number) => `Coding jobs during quiet hours (${n}):` },
  it: { digest: (n: number) => `Job di coding durante le ore di silenzio (${n}):` },
};

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// TODO(B-448, #1941): use its queueName formatter once it lands; Q-0N until then.
const queueName = (n: number) => `Q-${String(n).padStart(2, '0')}`;

const prNumber = (url: string) => /\/pull\/(\d+)/.exec(url)?.[1];

function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** At most three lines and 280 characters, cut at a word with an ellipsis. */
function shortSummary(text: string): string {
  const lines = text
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3);
  let out = lines.join('\n');
  if (out.length > 280) out = `${out.slice(0, 280).replace(/\s+\S*$/, '')}…`;
  return out;
}

/** Cuts raw text before it is escaped, so the HTML stays well-formed and the whole message under Telegram's 4000. */
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function parts(n: CodingJobNotice) {
  const ids = n.stepId ? [n.stepId] : [n.repoId, n.jobId];
  const head = [
    EMOJI[n.outcome],
    [...(n.queue !== undefined ? [queueName(n.queue)] : []), ...ids.map((id) => cut(id, 40))]
      .concat(n.title ? [cut(n.title, 120)] : [])
      .join(' · '),
  ].join(' ');
  // A PR URL longer than any GitHub one is not shown.
  const url = n.prUrl && n.prUrl.length <= 300 ? n.prUrl : undefined;
  const pr = url ? prNumber(url) : undefined;
  return { head, pr, url, summary: n.summary ? shortSummary(n.summary) : '' };
}

/** The notice in Telegram HTML: every piece of job text escaped. */
export function codingNoticeHtml(n: CodingJobNotice): string {
  const { head, pr, url, summary } = parts(n);
  const link = pr && url && /^https:\/\//.test(url) ? `<a href="${escape(url)}">PR #${pr}</a>` : pr ? `PR #${pr}` : '';
  const second = [link, n.durationMs !== undefined ? duration(n.durationMs) : ''].filter(Boolean).join(' · ');
  return [`<b>${escape(head)}</b>`, second, escape(summary)].filter(Boolean).join('\n');
}

/** The same notice as plain text, for a relay through the main base (plain text only). */
export function codingNoticeText(n: CodingJobNotice): string {
  const { head, pr, url, summary } = parts(n);
  const second = [pr ? `PR #${pr} ${url}` : '', n.durationMs !== undefined ? duration(n.durationMs) : '']
    .filter(Boolean)
    .join(' · ');
  return [head, second, summary].filter(Boolean).join('\n');
}

/** The quiet-hours digest: one line per job (emoji, step, PR); a line with no outcome keeps its own text. */
export function codingDigest(held: { message: string; notice?: CodingJobNotice }[], language: 'en' | 'it'): string {
  const cut = (m: string) => (m.length > 240 ? m.slice(0, 239) + '…' : m);
  const line = (h: (typeof held)[number]) => {
    if (!h.notice) return cut(h.message);
    const pr = h.notice.prUrl ? prNumber(h.notice.prUrl) : undefined;
    return [`${EMOJI[h.notice.outcome]} ${h.notice.stepId ?? h.notice.jobId}`, ...(pr ? [`PR #${pr}`] : [])].join(
      ' · ',
    );
  };
  return `${WORDS[language].digest(held.length)}\n${held.map((h) => `• ${line(h)}`).join('\n')}`;
}

/** A stored notice read back; anything else (or nothing) is undefined. */
export function readCodingJobNotice(raw: string | null | undefined): CodingJobNotice | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<CodingJobNotice>;
    if (
      !v ||
      typeof v !== 'object' ||
      !CODING_OUTCOMES.includes(v.outcome as CodingJobOutcome) ||
      typeof v.jobId !== 'string' ||
      typeof v.repoId !== 'string'
    )
      return undefined;
    return v as CodingJobNotice;
  } catch {
    return undefined;
  }
}

/** A finished job's inbox line, held until its PR is known (B-450 review: kept in the database under a queue grant). */
export interface CodingJobLine {
  message: string;
  actor?: Actor;
  notice: CodingJobNotice;
}

/** The line as it ends: its outcome, the PR it opened, or the sentence that says why not (added to the line). */
export function settledLine(
  line: CodingJobLine,
  outcome: CodingJobOutcome,
  detail?: { prUrl?: string; error?: string },
): [string, Actor | undefined, CodingJobNotice] {
  return [
    detail?.error ? `${line.message} ${detail.error}` : line.message,
    line.actor,
    {
      ...line.notice,
      outcome,
      ...(detail?.error ? { summary: detail.error } : {}),
      ...(detail?.prUrl ? { prUrl: detail.prUrl } : {}),
    },
  ];
}
