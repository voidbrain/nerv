/**
 * F-193-T06: a stopped part of a plan asks the owner through the inbox, as a question with three choices: it reaches
 * the chat, the app, the phone and Telegram as every inbox item does. The table `orchestration_owner_cards` remembers
 * which stop was asked and whether it is settled, so a restart asks nothing twice, and an answer kept just before a
 * stop of NERV is carried out at the next start. The nervous process calls `tick` on its scheduler. Calls no model.
 */
import { sortieRef } from './brief.ts';
import type { DateLanguage } from './dates.ts';
import type { InboxAnswerResult } from './inbox-surfaces.ts';
import { keptWords } from './kept-asks.ts';
import { isKept } from './kept-here.ts';
import {
  cardKey,
  newOwnerCards,
  ownerCardText,
  type OwnerCard,
  type OwnerDecision,
} from './orchestration-owner-cards.ts';
import type { StopReason } from './orchestration-store.ts';
import { resumeBar, type ResumeBar } from './plan-resume.ts';
import { transaction } from './sqlite-transaction.ts';
import type { Store } from './store.ts';

const WORDS = {
  en: {
    choices: {
      resume: 'Go on with this part',
      cancel_piece: 'Leave this part out',
      cancel_run: 'Stop the whole plan',
    } satisfies Record<OwnerDecision, string>,
    ask: 'How should NERV go on?',
    checkFirst: 'First check whether the change was made.',
    bars: {
      plan_calls: 'It cannot go on: the plan has used all its model answers.',
      actions: 'It cannot go on: this part has used all its actions.',
      card: 'Answer the approval card first, then this part can go on.',
      cloud: 'It can go on once the monthly limit for cloud models has room: from the 1st, or when you raise it.',
    } satisfies Record<ResumeBar['why'], string>,
    over: 'This part of the plan no longer waits for an answer.',
  },
  it: {
    choices: {
      resume: 'Riprendi questa parte',
      cancel_piece: 'Lascia fuori questa parte',
      cancel_run: 'Ferma tutto il piano',
    } satisfies Record<OwnerDecision, string>,
    ask: 'Come deve continuare NERV?',
    checkFirst: 'Prima controlla se la modifica è stata fatta.',
    bars: {
      plan_calls: 'Non può riprendere: il piano ha usato tutte le sue risposte del modello.',
      actions: 'Non può riprendere: questa parte ha usato tutte le sue azioni.',
      card: 'Rispondi prima alla richiesta di approvazione, poi questa parte può riprendere.',
      cloud: 'Può riprendere quando il limite mensile dei modelli nel cloud ha spazio: dal giorno 1, o se lo alzi.',
    } satisfies Record<ResumeBar['why'], string>,
    over: 'Questa parte del piano non aspetta più una risposta.',
  },
} satisfies Record<DateLanguage, unknown>;

/** Whether a change happened is not known: the owner looks before going on. */
const UNKNOWN_EFFECT: StopReason[] = ['uncertain_effect', 'interrupted_during_mutation'];
const cut = (text: string, chars: number) => (text.length > chars ? text.slice(0, chars - 1).trimEnd() + '…' : text);

/** A failed decision is tried again after this long, then twice as long each time. */
const RETRY_MS = { first: 1000, most: 300_000 };

/** The question for one stop: its message for the channels that show text, and its choices. */
export function planQuestion(
  card: Pick<OwnerCard, 'reason' | 'piece' | 'lastOutput' | 'reviewerNotes' | 'card'>,
  language: DateLanguage,
  bar?: ResumeBar,
) {
  const w = WORDS[language];
  const { title, body } = ownerCardText(
    {
      reason: card.reason,
      card: card.card,
      piece: cut(card.piece, 400),
      lastOutput: cut(card.lastOutput, 1400),
      reviewerNotes: cut(card.reviewerNotes, 1400),
    },
    language,
  );
  const note = bar ? w.bars[bar.why] : UNKNOWN_EFFECT.includes(card.reason) ? w.checkFirst : '';
  const choices = (Object.keys(w.choices) as OwnerDecision[]).filter((id) => id !== 'resume' || bar?.when !== 'never');
  return {
    message: [title, body, ...(note ? [note] : [])].join('\n'),
    surface: {
      version: 1,
      component: 'nerv-choice-card',
      props: {
        title,
        prompt: note ? `${note} ${w.ask}` : w.ask,
        multiple: false,
        allowOther: false,
        options: choices.map((id) => ({ id, label: w.choices[id] })),
      },
    },
  };
}

export interface PlanCardsOptions {
  store: Store;
  language: () => DateLanguage;
  /** The runner's `decide`: the decision is taken before it first waits; the run then goes on. */
  decide: (input: { runId: string; chunkId: string; decision: OwnerDecision }) => Promise<unknown>;
  log: (line: string) => void;
  now?: () => number;
}

interface CardRow {
  runId: string;
  chunkId: string;
  stop: number;
  answer: string | null;
}

export class PlanCards {
  private readonly o: PlanCardsOptions;
  private lastFault = '';
  /** The answers that were handed on and did not take effect yet: when to try again. */
  private readonly tries = new Map<string, { at: number; pause: number; fault?: string }>();

  constructor(options: PlanCardsOptions) {
    this.o = options;
  }

  /** Asks about each new stop, carries out what was answered, and closes what no longer waits. Never throws. */
  tick(): void {
    try {
      this.send();
      this.settle();
      this.lastFault = '';
    } catch (e) {
      // The scheduler comes back four times a second: one fault is one line.
      const fault = e instanceof Error ? e.message : String(e);
      if (fault !== this.lastFault) this.o.log(`Questions about a plan: ${fault}`);
      this.lastFault = fault;
    }
  }

  /** The owner's answer to any inbox question; one about a plan is carried out at once. */
  answer(id: string, value: unknown): InboxAnswerResult {
    const { store, language } = this.o;
    this.tick();
    const card = store.db
      .prepare(
        'SELECT run_id AS runId, chunk_id AS chunkId, stop, settled FROM orchestration_owner_cards WHERE delivery_id=?',
      )
      .get(id) as { runId: string; chunkId: string; stop: number; settled: string | null } | undefined;
    const w = WORDS[language()];
    if (card?.settled) return { ok: false, error: 'answered', reason: w.over };
    const wants = (value as { optionIds?: unknown[] } | null)?.optionIds;
    if (card && Array.isArray(wants) && wants[0] === 'resume') {
      // Going on would only stop at the same place again: the question stays, and says what comes first.
      const piece = store.orchestration.blockedPieces().find((p) => cardKey(p) === cardKey(card));
      const bar = piece && resumeBar(store, piece, this.now());
      if (bar) return { ok: false, error: 'invalid', reason: w.bars[bar.why] };
    }
    const result = store.inboxAnswer(id, value);
    if (card && result.ok) this.tick();
    return result;
  }

  private now(): Date {
    return new Date(this.o.now?.() ?? Date.now());
  }

  private send(): void {
    const { store, language } = this.o;
    const { db, orchestration } = store;
    const waiting = orchestration.blockedPieces();
    if (!waiting.length) return;
    const asked = db.prepare('SELECT 1 FROM orchestration_owner_cards WHERE run_id=? AND chunk_id=? AND stop=?');
    const known = new Set(waiting.filter((p) => asked.get(p.runId, p.chunkId, p.stop)).map(cardKey));
    if (known.size === waiting.length) return;
    for (const card of newOwnerCards(orchestration, language(), known)) {
      // F-142-T04: this goes wherever the inbox goes, so a plan about a picture is named by its number alone.
      const plan = orchestration.run(card.runId)!.sortieId;
      const kept = [plan, orchestration.pieceSortie(card.runId, card.chunkId)].some((id) => id && isKept(db, id));
      const piece = `${sortieRef(plan)}· ${keptWords(language()).title}`;
      const said = kept ? { ...card, piece, lastOutput: '', reviewerNotes: '' } : card;
      const { message, surface } = planQuestion(said, language(), resumeBar(store, card, this.now()));
      transaction(db, () => {
        const { id } = store.addInboxQuestion(message, surface);
        db.prepare('INSERT INTO orchestration_owner_cards VALUES(?,?,?,?,NULL)').run(
          card.runId,
          card.chunkId,
          card.stop,
          id,
        );
      });
    }
  }

  /**
   * Hands each answer to the runner, and settles a question only once its part no longer waits: an answer that could not
   * be carried out (a locked database, a full disk) is kept, here and across a restart, and handed on again.
   */
  private settle(): void {
    const { db, orchestration } = this.o.store;
    const open = db
      .prepare(
        'SELECT c.run_id AS runId, c.chunk_id AS chunkId, c.stop, s.answer FROM orchestration_owner_cards c LEFT JOIN inbox_surfaces s ON s.delivery_id=c.delivery_id WHERE c.settled IS NULL',
      )
      .all() as unknown as CardRow[];
    if (!open.length) return;
    const waiting = new Set(orchestration.blockedPieces().map(cardKey));
    for (const card of open) {
      const key = cardKey(card);
      if (waiting.has(key)) {
        if (card.answer !== null) this.carryOut(key, card, card.answer);
        continue;
      }
      db.prepare('UPDATE orchestration_owner_cards SET settled=? WHERE run_id=? AND chunk_id=? AND stop=?').run(
        this.now().toISOString(),
        card.runId,
        card.chunkId,
        card.stop,
      );
      this.tries.delete(key);
    }
  }

  private carryOut(key: string, { runId, chunkId }: CardRow, stored: string): void {
    const now = this.now().getTime();
    const last = this.tries.get(key);
    if (last && now < last.at) return;
    const pause = Math.min(last ? last.pause * 2 : RETRY_MS.first, RETRY_MS.most);
    const attempt = { at: now + pause, pause, ...(last?.fault ? { fault: last.fault } : {}) };
    this.tries.set(key, attempt);
    const { answer } = JSON.parse(stored) as { answer: { optionIds: OwnerDecision[] } };
    this.o.decide({ runId, chunkId, decision: answer.optionIds[0]! }).catch((e: unknown) => {
      const fault = e instanceof Error ? e.message : String(e);
      if (fault !== attempt.fault) this.o.log(`A plan did not go on: ${fault}`);
      attempt.fault = fault;
    });
  }
}
