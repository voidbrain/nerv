/**
 * F-130-T05: Misato's apartment (the cards that need the owner) and the at-a-glance strip of the workspace, ported from
 * the old dashboard (dashboard.js renderNeeds and renderMemoryCard, live.js renderQuestions) so both show and decide the
 * same cards the same way. Decisions go through POST /api/approvals/:id, where the service applies its Scrolls; nothing
 * here decides on its own. Plain TypeScript, no framework; Italian and English.
 */
import type { ApprovalRow, HealthGlance, SortieRow } from './dashboard-view.ts';
import { startPrintText, startsPrint } from './print-plate.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { queueChangeText } from './queue-save-line.ts';

/** The Sync Ratio a card must reach to pass without the owner (dashboard.js SCROLLS.syncThreshold). */
export const SYNC_THRESHOLD = 80;

export interface Verdict {
  seat: string;
  vote: string;
  reason: string;
  confidence?: number;
  shadow?: boolean;
}

export interface SingleCard {
  kind: 'single';
  id: string;
  sortie: string;
  sortieTitle: string;
  tool: string;
  args: string;
  pattern: string;
  effect: string;
  sync: { value: number; ok: boolean; formula: string } | null;
  verdicts: { label: string; mark: string; vote: string; reason: string }[];
  reason: string;
  expires: number;
  /** B-405: when NERV asked and the tool that undoes the action (null: nothing does); undefined when not told. */
  asked: number | undefined;
  undo: string | null | undefined;
  fix: string | null;
  /**
   * F-223-T04: where alone this card can be approved, as a short reason shown by its disabled Approve button; null
   * when Approve works here. A lane card is approved only by a tap in Telegram (owner 2026-12-14, F-223-T09).
   */
  approveOnlyIn: string | null;
  /** F-191-T10: the PR a Land card (github.land_pr) lands, confirmed by a swipe on a phone; null on any other card. */
  land: number | null;
}

export interface MemoryCard {
  kind: 'memory';
  id: string;
  ids: string[];
  sortie: string;
  sortieTitle: string;
  pattern: string;
  facts: { id: string; text: string; fix: string | null }[];
  reason: string;
}

export type NeedCard = SingleCard | MemoryCard;

/** What stands where on the page: each card by its kind and id, and each fact in it (B-599: SteadyCards compares two). */
export function cardOrder(cards: readonly NeedCard[]): string[] {
  return cards.flatMap((c) => [`${c.kind}:${c.id}`, ...(c.kind === 'memory' ? c.ids : [])]);
}

/** The cards src/store-sorties.ts approves only by a tap in Telegram: a lane (F-223-T09). */
const TELEGRAM_ONLY = new Set(['lane.approve']);

const WORDS = {
  en: {
    seats: { melchior: 'RULES', balthasar: 'PROTECT', casper: 'INTENT' } as Record<string, string>,
    effect: 'effect',
    stage: 'stage',
    shadow: '(shadow)',
    nothing: 'nothing waits for you',
    calm: 'all checks pass',
    down: 'a process is down',
    modelDown: 'a model route is down · reminders still run',
    seeHealth: 'see the health card',
    scheduled: 'nothing scheduled',
    done: 'done',
    approveInTelegram: 'Approve in Telegram',
    failed: 'failed',
    stopped: 'stopped',
    reminders: 'reminders',
    ok: 'OK',
    degraded: 'degraded',
    issue: 'issue',
  },
  it: {
    approveInTelegram: 'Approva su Telegram',
    seats: { melchior: 'REGOLE', balthasar: 'PROTEZIONE', casper: 'INTENTO' } as Record<string, string>,
    effect: 'effetto',
    stage: 'fase',
    shadow: '(ombra)',
    nothing: 'niente ti aspetta',
    calm: 'tutti i controlli passano',
    down: 'un processo è fermo',
    modelDown: 'una via dei modelli è giù · i promemoria funzionano',
    seeHealth: 'vedi la scheda salute',
    scheduled: 'niente in programma',
    done: 'fatte',
    failed: 'fallite',
    stopped: 'fermate',
    reminders: 'promemoria',
    ok: 'OK',
    degraded: 'degradata',
    issue: 'problema',
  },
} satisfies Record<DateLanguage, unknown>;

const MAGI = ['melchior', 'balthasar', 'casper'];

/** A seat's name: the three MAGI by their role, or by name under Eva; another base's seat by its id (dashboard.js seatName). */
export function seatLabel(seat: string, language: DateLanguage, eva = false): string {
  if (seat.startsWith('extra:')) return seat.slice(6);
  if (eva && MAGI.includes(seat)) return seat.toUpperCase();
  return WORDS[language].seats[seat] ?? seat;
}

/** How the Sync Ratio was reached: effect × stage, and × Casper when it voted (dashboard.js syncFormula). */
export function syncFormula(inputs: Record<string, unknown>, language: DateLanguage): string {
  const w = WORDS[language];
  const casper = typeof inputs['casper'] === 'number' ? ` × Casper ${inputs['casper']}` : '';
  return `${w.effect} ${inputs['effect']} × ${w.stage} ${inputs['stage']}${casper}`;
}

const fixOf = (args: Record<string, unknown>): string | null =>
  typeof args['suggestedText'] === 'string' && args['suggestedText'] !== args['text'] ? args['suggestedText'] : null;

/**
 * The cards in the order the service gave them. Two or more memory.remember cards of one sortie make one card with a
 * fact each (approve all, or edit or remove one); a lone fact stays a single card.
 */
export function needCards(
  approvals: readonly ApprovalRow[],
  sorties: readonly SortieRow[],
  language: DateLanguage,
  eva = false,
): NeedCard[] {
  const title = (realId: string) => sorties.find((s) => s.realId === realId)?.title ?? '';
  const groups: ApprovalRow[][] = [];
  const memory = new Map<string, ApprovalRow[]>();
  for (const a of approvals) {
    if (a.tool !== 'memory.remember') {
      groups.push([a]);
      continue;
    }
    const group = memory.get(a.sortieId);
    if (group) group.push(a);
    else {
      const fresh = [a];
      memory.set(a.sortieId, fresh);
      groups.push(fresh);
    }
  }
  return groups.map((group): NeedCard => {
    const a = group[0]!;
    if (group.length > 1)
      return {
        kind: 'memory',
        id: a.id,
        ids: group.map((g) => g.id),
        sortie: a.sortie,
        sortieTitle: title(a.sortieId),
        pattern: a.pattern,
        facts: group.map((g) => ({ id: g.id, text: String(g.args['text'] ?? ''), fix: fixOf(g.args) })),
        reason: a.reason,
      };
    const w = WORDS[language];
    return {
      kind: 'single',
      id: a.id,
      sortie: a.sortie,
      sortieTitle: title(a.sortieId),
      tool: a.tool,
      args: [
        githubCardText(a.tool, a.args, language) ??
          (startsPrint(a.tool, a.args)
            ? JSON.stringify(a.args, null, 1).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
            : JSON.stringify(a.args, null, 1)),
        startPrintText(a.tool, a.args, language),
      ]
        .filter((line) => line !== null)
        .join('\n'),
      pattern: a.pattern,
      effect: a.effect,
      sync: a.sync
        ? { value: a.sync.value, ok: a.sync.value >= SYNC_THRESHOLD, formula: syncFormula(a.sync.inputs, language) }
        : null,
      verdicts: a.verdicts.map((v) => ({
        label:
          seatLabel(v.seat, language, eva) +
          (v.confidence ? ` ${v.confidence}` : '') +
          (v.shadow ? ` ${w.shadow}` : ''),
        mark: v.vote === 'approve' ? '✓' : v.vote === 'reject' ? '✗' : '·',
        vote: v.vote,
        reason: v.reason,
      })),
      reason: a.reason,
      expires: a.expires,
      asked: a.created,
      undo: a.undo,
      fix: a.tool === 'memory.remember' ? fixOf(a.args) : null,
      approveOnlyIn: TELEGRAM_ONLY.has(a.tool) ? w.approveInTelegram : null,
      land: a.tool === 'github.land_pr' && Number.isSafeInteger(a.args.pr) ? Number(a.args.pr) : null,
    };
  });
}

/** Time left before a card expires, m:ss; an expired card never approves. */
export function expiresIn(expires: number, now: number): { text: string; soon: boolean } {
  const left = Math.max(0, expires - now);
  const m = Math.floor(left / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  return { text: `${m}:${String(s).padStart(2, '0')}`, soon: left < 15 * 60_000 };
}

/** How long ago NERV asked, as the old card (dashboard.js ago): seconds, minutes, then hours. */
export function askedAgo(asked: number, now: number, language: DateLanguage): string {
  const s = Math.max(0, Math.round((now - asked) / 1000));
  const text = s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
  return language === 'it' ? `chiesto ${text} fa` : `asked ${text} ago`;
}

export interface GlanceTile {
  key: 'needs' | 'away' | 'next' | 'health' | 'budget';
  value: string;
  detail: string;
  tone: 'alert' | 'attn' | 'calm';
  /** The section of /full the tile leads to; none while that section is still on the old page. */
  target: string | null;
}

export interface GlanceInput {
  approvals: readonly ApprovalRow[];
  sorties: readonly SortieRow[];
  /** Reminders delivered since the last visit. */
  delivered: number;
  /** The coming reminders, earliest first. */
  reminders: readonly { title: string; due: string }[];
  health: HealthGlance;
  degraded: readonly string[];
  /** The last visit, in ms: what ended after it counts as "while you were away". */
  since: number;
  now: number;
}

/** A reminder's time, with its day when it is not today (live.js when). */
export function nextAt(due: string, now: number, language: DateLanguage): string {
  const at = formatDate(due, language, { now: new Date(now) });
  return at.short === formatDate(new Date(now).toISOString(), language, { now: new Date(now) }).short
    ? at.time
    : `${at.short} ${at.time}`;
}

/** The at-a-glance strip (live.js renderQuestions): needs you, while you were away, coming up, broken or stuck. */
export function glanceTiles(input: GlanceInput, language: DateLanguage): GlanceTile[] {
  const w = WORDS[language];
  const n = input.approvals.length;
  const ended = input.sorties.filter((s) => s.ended !== null && s.ended > input.since);
  const count = (status: string) => ended.filter((s) => s.status === status).length;
  const trouble = count('failed') + count('stood-down');
  const next = input.reminders.map((r) => ({ ...r, at: Date.parse(r.due) })).find((r) => r.at > input.now);
  const first = input.degraded[0] ?? '';
  const degradedText = input.degraded.some((r) => / route down since |brain process not answering/.test(r))
    ? w.modelDown
    : (first.length > 60 ? first.slice(0, 59) + '…' : first) || w.seeHealth;
  return [
    {
      key: 'needs',
      value: String(n),
      detail: n ? input.approvals.map((a) => a.tool).join(' · ') : w.nothing,
      tone: n ? 'alert' : 'calm',
      target: 'needs',
    },
    {
      key: 'away',
      value: `${count('done')} ${w.done}`,
      detail: `${count('failed')} ${w.failed} · ${count('stood-down')} ${w.stopped} · ${input.delivered} ${w.reminders}`,
      tone: trouble ? 'attn' : 'calm',
      target: 'away',
    },
    {
      key: 'next',
      value: next ? nextAt(next.due, input.now, language) : '—',
      detail: next ? next.title : w.scheduled,
      tone: 'calm',
      target: null,
    },
    {
      key: 'health',
      value:
        input.health === 'issue'
          ? w.issue
          : input.health === 'degraded'
            ? w.degraded
            : input.health === 'ok'
              ? w.ok
              : '—',
      detail: input.health === 'issue' ? w.down : input.health === 'degraded' ? degradedText : w.calm,
      tone: input.health === 'issue' ? 'alert' : input.health === 'degraded' ? 'attn' : 'calm',
      target: 'health',
    },
  ];
}

/** F-191-T06: the GitHub write cards' words, here because the dashboard bundle imports this file (no node imports). */
const EFFECT = {
  en: {
    'github.update_branch': 'merge the base branch into the PR branch',
    'github.rerun_failed': 'rerun the failed checks of this commit',
    'github.land_pr': 'land this PR alone when green',
    'github.train_add': 'add this PR to the next merge train',
    'coding.approve_pr': 'approve the PR at this commit',
    at: 'at',
  },
  it: {
    'github.update_branch': 'unisce il branch base nel branch della PR',
    'github.rerun_failed': 'rilancia i controlli falliti di questo commit',
    'github.land_pr': 'unisci questa PR da sola quando è verde',
    'github.train_add': 'aggiungi la PR al prossimo treno di merge',
    'coding.approve_pr': 'approva la PR a questo commit',
    at: 'su',
  },
} as const;

/** F-191-T27: the card of a push onto an open PR: the PR, its branch and base, then the commits and files NERV read. */
function ontoPrText(args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  const [, repo, pr] =
    /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)$/.exec(String(args.existingPrUrl)) ?? [];
  if (!repo || !args.head) return null;
  const branch = String(args.prBranch ?? args.branch);
  const [base, head] = [String(args.baseBranch), String(args.head).slice(0, 8)];
  const line =
    language === 'it'
      ? `${repo}#${pr} su ${head}: aggiunge questi commit al suo branch ${branch} (base ${base}); nessuna nuova PR`
      : `${repo}#${pr} at ${head}: adds these commits to its own branch ${branch} (base ${base}); no new PR`;
  return `${line}\n\n${String(args.diffSummary)}`;
}

/** The card's line for the owner: repo#pr, the short head and the effect in words, or a queue change (F-185-T31); null for any other tool, or a card that lacks one. */
export function githubCardText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  if (tool === 'queue.change') return args.was === undefined ? null : queueChangeText(args, language);
  if (tool === 'coding.push_pr') return ontoPrText(args, language);
  if (!Object.hasOwn(EFFECT.en, tool) || tool === 'at' || !args.repo || !args.pr || !args.head) return null;
  const w = EFFECT[language];
  return `${String(args.repo)}#${String(args.pr)} ${w.at} ${String(args.head).slice(0, 8)}: ${w[tool as keyof typeof w]}`;
}
