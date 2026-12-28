/**
 * F-193-T06: a stopped part of a plan asks the owner through the inbox, as a question with three choices: it reaches
 * the chat, the app, the phone and Telegram as every inbox item does. The table `orchestration_owner_cards` remembers
 * which stop was asked and whether it is settled, so a restart asks nothing twice, and an answer kept just before a
 * stop of NERV is carried out at the next start. The nervous process calls `tick` on its scheduler. Calls no model.
 */
import type { DateLanguage } from './dates.ts';
import type { InboxAnswerResult } from './inbox-surfaces.ts';
import {
  cardKey,
  newOwnerCards,
  ownerCardText,
  type OwnerCard,
  type OwnerDecision,
} from './orchestration-owner-cards.ts';
import type { StopReason } from './orchestration-store.ts';
import { transaction } from './sqlite-transaction.ts';
import type { Store } from './store.ts';

const WORDS = {
  en: {
    choices: {
      resume: 'Go on with this part',
      cancel_piece: 'Leave this part out',
      cancel_run: 'Stop the whole plan',
    } satisfies Record<OwnerDecision, string>,
    checkFirst: 'First check whether the change was made.',
    why: 'It stopped because',
    over: 'This part of the plan no longer waits for an answer.',
  },
  it: {
    choices: {
      resume: 'Riprendi questa parte',
      cancel_piece: 'Lascia fuori questa parte',
      cancel_run: 'Ferma tutto il piano',
    } satisfies Record<OwnerDecision, string>,
    checkFirst: 'Prima controlla se la modifica è stata fatta.',
    why: 'Si è fermata perché',
    over: 'Questa parte del piano non aspetta più una risposta.',
  },
} satisfies Record<DateLanguage, unknown>;

/** Whether a change happened is not known: the owner looks before going on. */
const UNKNOWN_EFFECT: StopReason[] = ['uncertain_effect', 'interrupted_during_mutation'];
const cut = (text: string, chars: number) => (text.length > chars ? text.slice(0, chars - 1).trimEnd() + '…' : text);

/** The question for one stop: its message for the channels that show text, and its choices. */
export function planQuestion(
  card: Pick<OwnerCard, 'reason' | 'piece' | 'lastOutput' | 'reviewerNotes'>,
  language: DateLanguage,
) {
  const w = WORDS[language];
  const { title, body, why } = ownerCardText(
    {
      reason: card.reason,
      piece: cut(card.piece, 400),
      lastOutput: cut(card.lastOutput, 1400),
      reviewerNotes: cut(card.reviewerNotes, 1400),
    },
    language,
  );
  const unknown = UNKNOWN_EFFECT.includes(card.reason);
  return {
    message: `${title}\n${body}`,
    surface: {
      version: 1,
      component: 'nerv-choice-card',
      props: {
        title,
        prompt: `${cut(card.piece, 300)}. ${w.why}: ${why}.`,
        multiple: false,
        allowOther: false,
        options: (Object.keys(w.choices) as OwnerDecision[]).map((id) => ({
          id,
          label: w.choices[id],
          ...(id === 'resume' && unknown ? { hint: w.checkFirst } : {}),
        })),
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
    const card = store.db.prepare('SELECT settled FROM orchestration_owner_cards WHERE delivery_id=?').get(id) as
      { settled: string | null } | undefined;
    if (card?.settled) return { ok: false, error: 'answered', reason: WORDS[language()].over };
    const result = store.inboxAnswer(id, value);
    if (card && result.ok) this.tick();
    return result;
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
      const { message, surface } = planQuestion(card, language());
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
      const { runId, chunkId, stop } = card;
      if (waiting.has(cardKey(card))) {
        if (card.answer === null) continue;
        const { answer } = JSON.parse(card.answer) as { answer: { optionIds: OwnerDecision[] } };
        // A stop of NERV between the decision and the line below only finds the piece no longer waiting.
        this.o
          .decide({ runId, chunkId, decision: answer.optionIds[0]! })
          .catch((e: unknown) => this.o.log(`A plan did not go on: ${e instanceof Error ? e.message : String(e)}`));
      }
      db.prepare('UPDATE orchestration_owner_cards SET settled=? WHERE run_id=? AND chunk_id=? AND stop=?').run(
        new Date().toISOString(),
        runId,
        chunkId,
        stop,
      );
    }
  }
}
