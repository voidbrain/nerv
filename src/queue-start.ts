/**
 * F-185-T04 (docs/design/F-185-T04.md, items 4 to 6 and 8): the queue.start_batch card and what the nervous process
 * does with it. The card lists each step of a queue's batch with its runner, model and the fixed prompt every agent is
 * told; approving it approves that batch's grant, re-checked; `startQueueStep` (the nervous RPC `queue.startStep`)
 * re-checks again and starts one step through the store's own CodingJobs. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { batchBrief, jobBrief } from './batch-brief.ts';
import type { CodingJobStart } from './coding-job-runner.ts';
import { nearWhen } from './dates.ts';
import { activeDrain, EvaDrainingError, EvaLockedError, lockHolder } from './eva-jobs.ts';
import type { CardStep, QueueGrants, StandingGrant } from './queue-grants.ts';
import { RUNNERS, queueName, runnerAgent, runnerModels, type Runner } from './queue-runs.ts';
import { BATCH_SIZE } from './queues.ts';
import type { QueueStore } from './queue-store.ts';
import { transaction } from './sqlite-transaction.ts';
import { waitingJobCards } from './step-taken.ts';

/** The prompt every queue job gets, its placeholders filled per step; the owner's note on the step follows it. */
export const QUEUE_PROMPT =
  "Work on backlog step <step> in <repo> (<queue>, batch <batch>): follow the repository's AGENTS.md, commit on the job branch, never push, and report the step's state with queue_progress.";

/** The arguments of a queue.start_batch card. */
export interface StartBatchCard {
  queue: number;
  batch: number;
  frozen: string;
  template: string;
  /**
   * F-185-T30: the batch's brief (src/batch-brief.ts), shown once on the card and told to every agent after its
   * prompt. A card approved before it has none, and its agents are told none.
   */
  brief?: string;
  steps: CardStep[];
}

const STEP_REF = /^([a-z0-9][a-z0-9-]{0,40}):([A-Z]-\d{3}-T\d{2})$/;
const NOTE_MAX = 2100;
const MODEL_MAX = 100;
const BRIEF_MAX = 6000;

/** A queue.start_batch card's arguments, checked. */
export function parseStartBatchCard(value: unknown): StartBatchCard {
  const v = value as Record<string, unknown> | null;
  const keys = ['queue', 'batch', 'frozen', 'template', 'brief', 'steps'];
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k)))
    throw new Error('A start card takes queue, batch, frozen, template, brief and steps.');
  if (!Number.isInteger(v.queue) || (v.queue as number) < 1 || (v.queue as number) > 8)
    throw new Error('queue is a whole number from 1 to 8.');
  if (!Number.isInteger(v.batch) || (v.batch as number) < 1) throw new Error('batch is a positive whole number.');
  if (typeof v.frozen !== 'string' || !v.frozen) throw new Error('frozen is the time the batch was frozen.');
  if (v.template !== QUEUE_PROMPT) throw new Error('template is the fixed queue prompt.');
  if (v.brief !== undefined && (typeof v.brief !== 'string' || !v.brief || v.brief.length > BRIEF_MAX))
    throw new Error(`brief is the batch's brief, 1 to ${BRIEF_MAX} characters.`);
  if (!Array.isArray(v.steps) || !v.steps.length || v.steps.length > BATCH_SIZE)
    throw new Error(`steps lists 1 to ${BATCH_SIZE} steps.`);
  const steps = v.steps.map((raw: unknown): CardStep => {
    const s = raw as Record<string, unknown> | null;
    if (
      !s ||
      typeof s !== 'object' ||
      Object.keys(s).some((k) => !['step', 'repo', 'runner', 'model', 'note'].includes(k))
    )
      throw new Error('A card step takes step, repo, runner, model and note.');
    const ref = typeof s.step === 'string' ? STEP_REF.exec(s.step) : null;
    if (!ref || s.repo !== ref[1]) throw new Error('A card step names its step (repository:ID) and its repository.');
    if (!RUNNERS.includes(s.runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
    const runner = s.runner as Runner;
    // opencode-local runs on the owner's local model, named on the card.
    const modelOk =
      typeof s.model === 'string' &&
      (runnerModels(runner).includes(s.model) ||
        (runner === 'opencode-local' && /^[\w.:/-]{1,100}$/.test(s.model) && s.model.length <= MODEL_MAX));
    if (!modelOk) throw new Error(`model is one of ${runner}'s models.`);
    if (s.note !== undefined && (typeof s.note !== 'string' || !s.note || s.note.length > NOTE_MAX))
      throw new Error(`note has 1 to ${NOTE_MAX} characters.`);
    return {
      step: s.step as string,
      repo: s.repo as string,
      runner,
      model: s.model as string,
      ...(s.note !== undefined ? { note: s.note as string } : {}),
    };
  });
  if (new Set(steps.map((s) => s.step)).size !== steps.length) throw new Error('A step is on the card twice.');
  return {
    queue: v.queue as number,
    batch: v.batch as number,
    frozen: v.frozen,
    template: QUEUE_PROMPT,
    ...(v.brief !== undefined ? { brief: v.brief as string } : {}),
    steps,
  };
}

/**
 * The prompt one step's agent is told: the card's template filled for the step, then the owner's note, if any, then
 * the batch's brief (F-185-T30).
 */
export function stepPrompt(
  card: Pick<StartBatchCard, 'queue' | 'batch' | 'template' | 'brief'>,
  step: CardStep,
): string {
  const text = card.template
    .replace('<step>', step.step.slice(step.step.indexOf(':') + 1))
    .replace('<repo>', step.repo)
    .replace('<queue>', queueName(card.queue))
    .replace('<batch>', String(card.batch));
  return [text, step.note, card.brief].filter(Boolean).join('\n\n');
}

/** The card's title, in NERV's language: the queue, its batch, each step with its runner, and the limits. */
export function cardRequest(card: StartBatchCard, language: 'en' | 'it'): string {
  const steps = card.steps.map((s) => `${s.step} ${s.runner}${s.model === 'default' ? '' : ` ${s.model}`}`).join(', ');
  const n = card.steps.length;
  const letter = queueName(card.queue);
  return language === 'it'
    ? `${letter}, lotto ${card.batch}: ${n} ${n === 1 ? 'passo' : 'passi'} — ${steps}. Ogni passo: 30 min, limite $2; ogni push è la tua carta arancione.`
    : `${letter}, batch ${card.batch}: ${n} ${n === 1 ? 'step' : 'steps'} — ${steps}. Each step: 30 min, $2 limit; every push is your Orange card.`;
}

interface Stores {
  grants: QueueGrants;
  queues: QueueStore;
  /** The number of queues that run (forecast_settings.queues; none saved: 0). */
  count: number;
}

/** The batch is still one that may start: the queue within the count, its current batch as frozen, a step open. */
function checkBatch(stores: Stores, queue: number, batch: number, frozen: string) {
  if (queue > stores.count)
    throw new Error(
      `${queueName(queue)} is above the ${stores.count} ${stores.count === 1 ? 'queue' : 'queues'} that run: nothing starts.`,
    );
  const current = stores.queues.current(queue);
  if (!current || current.batch !== batch)
    throw new Error(`batch ${batch} is no longer ${queueName(queue)}'s current batch: nothing starts.`);
  if (current.frozen !== frozen)
    throw new Error(`batch ${batch} of ${queueName(queue)} was refrozen since its card: nothing starts.`);
  if (!current.steps.some((s) => s.state === 'open'))
    throw new Error(`every step of batch ${batch} is done: nothing starts.`);
  return current;
}

/**
 * The queue.start_batch executor (item 6): approves only the grant proposed with this very card, re-checked; a stale,
 * changed or outdated card is refused with the reason and approves nothing.
 */
export function approveStartBatch(
  stores: Stores,
  args: Record<string, unknown>,
  approvalId: string | undefined,
): { queue: number; batch: number; approved: true; steps: number } {
  const card = parseStartBatchCard(args);
  const stale = new Error(
    `This card is not the card ${queueName(card.queue)} waits for (a newer card replaced it, or it was decided): nothing starts.`,
  );
  const grant = stores.grants.get(card.queue, card.batch);
  if (!grant || grant.state !== 'proposed' || !approvalId || grant.approval !== approvalId) throw stale;
  const current = checkBatch(stores, card.queue, card.batch, card.frozen);
  // F-185-T30: the consent covers what every agent is told, so the brief on the card is the batch's own.
  // B-467-T06: a card proposed before jobs had their own brief carries the batch's, still the text its agents are told.
  if (card.brief !== jobBrief(current) && card.brief !== batchBrief(current))
    throw new Error("The card's brief is not this batch's brief: nothing starts.");
  if (grant.frozen !== card.frozen || JSON.stringify(grant.steps) !== JSON.stringify(card.steps))
    throw new Error("The card's steps differ from the ones proposed for this batch: nothing starts.");
  if (!stores.grants.approve(card.queue, card.batch, approvalId)) throw stale;
  return { queue: card.queue, batch: card.batch, approved: true, steps: card.steps.length };
}

/**
 * F-185-T34: the queue.allow card's arguments: the queue, the runner and model its grant is bound to, and when it ends
 * (absent: when the owner pauses or stops the queue).
 */
export interface AllowCard {
  queue: number;
  runner: Runner;
  model: string;
  until?: string;
  /** Review of #1888: the steps it starts (a + Queue run of N steps). */
  steps?: number;
  /** B-444-T07: the queue grant this card was made for; the executor approves no other grant with it. */
  grant: string;
}

/** B-444-T07: a card's grant id: a short text, as randomUUID makes. B-444-T09: a card without one approves nothing. */
function parseGrantId(value: unknown): string {
  if (value === undefined) throw new Error('This card names no queue grant: nothing runs.');
  if (typeof value !== 'string' || !value || value.length > 64) throw new Error('grant is a grant id.');
  return value;
}

/** F-185-T34: a queue.allow card's arguments, checked. */
export function parseAllowCard(value: unknown): AllowCard {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !['queue', 'runner', 'model', 'until', 'steps', 'grant'].includes(k))
  )
    throw new Error('A queue card takes queue, runner, model, until, steps and grant.');
  if (!Number.isInteger(v.queue) || (v.queue as number) < 1 || (v.queue as number) > 8)
    throw new Error('queue is a whole number from 1 to 8.');
  if (!RUNNERS.includes(v.runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
  if (typeof v.model !== 'string' || !v.model || v.model.length > MODEL_MAX)
    throw new Error(`model has 1 to ${MODEL_MAX} characters.`);
  if (v.until !== undefined && (typeof v.until !== 'string' || Number.isNaN(Date.parse(v.until))))
    throw new Error('until is an ISO time.');
  if (v.steps !== undefined && (!Number.isInteger(v.steps) || (v.steps as number) < 1 || (v.steps as number) > 1000))
    throw new Error('steps is a whole number from 1 to 1000.');
  const grant = parseGrantId(v.grant);
  return {
    queue: v.queue as number,
    runner: v.runner as Runner,
    model: v.model,
    ...(v.until !== undefined ? { until: v.until as string } : {}),
    ...(v.steps !== undefined ? { steps: v.steps as number } : {}),
    grant,
  };
}

/** F-185-T34: the queue card's title, in NERV's language: the queue, its runner and model, until when, and the limits. */
export function allowRequest(
  card: AllowCard,
  language: 'en' | 'it',
  options: { now: Date; timeZone?: string; repos?: readonly string[]; defaultEnd?: boolean },
): string {
  const on = `${card.runner}${card.model === 'default' ? '' : ` ${card.model}`}`;
  const letter = queueName(card.queue);
  const when = card.until
    ? nearWhen(Date.parse(card.until), options.now.getTime(), language, {
        ...(options.timeZone ? { timeZone: options.timeZone } : {}),
      })
    : null;
  const n = card.steps;
  // B-447-T05: the default end is the card's only limit, so it names that end alone.
  const it = when
    ? options.defaultEnd
      ? `fino a ${when}`
      : `fino a ${when} o finché non la fermi`
    : n
      ? `per ${n} ${n === 1 ? 'passo' : 'passi'} o finché non la fermi`
      : 'finché non la fermi';
  const en = when
    ? options.defaultEnd
      ? `until ${when}`
      : `until ${when} or until you stop it`
    : n
      ? `for ${n} ${n === 1 ? 'step' : 'steps'} or until you stop it`
      : 'until you stop it';
  // B-447-T02: the card names the repositories the approval covers (codingRepos, or the fewer the queue is limited to).
  const repos = options.repos?.length ? options.repos.join(', ') : null;
  const inIt = repos ? ` (repository: ${repos})` : '';
  const inEn = repos ? ` (${options.repos!.length === 1 ? 'repository' : 'repositories'}: ${repos})` : '';
  // Review of #1888: the card says the grant outlives a service restart.
  return language === 'it'
    ? `${letter} gira su ${on} ${it}${inIt}: ogni lotto successivo parte e la PR di ogni job si apre senza carta. Resta valido anche dopo un riavvio del servizio; Pausa o Stop lo chiudono; il merge resta al lander.${exactEnd(card.until, language)}`
    : `${letter} runs on ${on} ${en}${inEn}: each next batch starts and each job's PR opens without a card. It holds across a service restart; Pause or Stop ends it; the lander still merges.${exactEnd(card.until, language)}`;
}

/**
 * B-478: the card's end as its action carries it (UTC ISO). The local time alone ("today 08:00") cannot be matched by
 * a seat that sees the text and the action with no clock or time zone: Casper refused such a card.
 */
function exactEnd(until: string | readonly string[] | undefined, language: 'en' | 'it'): string {
  const ends = [...new Set(typeof until === 'string' ? [until] : (until ?? []))];
  if (!ends.length) return '';
  return language === 'it'
    ? ` Fine esatta (until, UTC): ${ends.join(', ')}.`
    : ` Exact end (until, UTC): ${ends.join(', ')}.`;
}

/**
 * F-185-T34: the queue.allow executor: approves only the queue grant proposed with this very card, unchanged, for a
 * queue within the count that is neither paused nor stopped; a stale or changed card approves nothing.
 */
export function approveQueueAllow(
  stores: Stores,
  args: Record<string, unknown>,
  approvalId: string | undefined,
  now = new Date(),
): { queue: number; approved: true; until: string | null } {
  const card = parseAllowCard(args);
  const s = stores.grants.standing(card.queue);
  // B-444-T04: the card is visible to the owner as soon as the Ledger writes it, before the supervisor writes its id on the
  // grant (`approval` null). An approval in that gap is for this grant when every check below holds, and binds the card.
  // B-444-T07: a card made with its grant's id approves that grant only: a stale card with the same terms is not it.
  if (
    !s ||
    s.state !== 'proposed' ||
    !approvalId ||
    card.grant !== s.id ||
    (s.approval !== null && s.approval !== approvalId)
  )
    throw new Error(
      `This card is not the card ${queueName(card.queue)} waits for (a newer card replaced it, it was decided, or the queue was paused or stopped): nothing runs.`,
    );
  // B-444-T08: a re-check that fails refuses this card's grant here, with its reason: the supervisor no longer reads an
  // approved card on a still-proposed grant as refused, since the executor may simply not have run yet.
  const refuse = (reason: string): never => {
    stores.grants.refuseStanding(s.id, reason, now);
    throw new Error(reason);
  };
  if (
    s.runner !== card.runner ||
    s.model !== card.model ||
    (s.until ?? undefined) !== card.until ||
    (s.steps ?? undefined) !== card.steps
  )
    // Other terms than the grant's: not a re-check of this grant but another card's terms; the grant is left as it is.
    throw new Error("The card's runner, model or end differ from the ones proposed for this queue: nothing runs.");
  if (card.queue > stores.count)
    refuse(`${queueName(card.queue)} is above the ${stores.count} that run: nothing runs.`);
  if (stores.queues.control(card.queue)) refuse(`${queueName(card.queue)} is paused or stopped: nothing runs.`);
  if (s.until !== null && s.until <= now.toISOString()) refuse("The card's end has passed: nothing runs.");
  if (s.approval === null) stores.grants.setStandingApproval(s.id, approvalId);
  if (!stores.grants.approveStanding(s.id, approvalId, now)) throw new Error('This card was already decided.');
  return { queue: card.queue, approved: true, until: s.until };
}

/** F-185-T35: one queue of the night card: its runner and model, and when its grant ends (the end of quiet hours). */
export interface NightQueue {
  queue: number;
  runner: Runner;
  model: string;
  until: string;
  /** B-444-T07: the queue grant this night card was made for. */
  grant: string;
}

/** F-185-T35: the queue.allow_night card's arguments: every running queue's grant, each ending with quiet hours. */
export interface NightCard {
  queues: NightQueue[];
}

/** F-185-T35: a queue.allow_night card's arguments, checked: each queue once, each with an end. */
export function parseNightCard(value: unknown): NightCard {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'queues'))
    throw new Error('A night card takes queues.');
  if (!Array.isArray(v.queues) || v.queues.length < 1 || v.queues.length > 8)
    throw new Error('queues is a list of 1 to 8 queues.');
  const seen = new Set<number>();
  const queues = (v.queues as unknown[]).map((q): NightQueue => {
    const one = q as Record<string, unknown> | null;
    if (
      !one ||
      typeof one !== 'object' ||
      Object.keys(one).some((k) => !['queue', 'runner', 'model', 'until', 'grant'].includes(k))
    )
      throw new Error('A night queue takes queue, runner, model, until and grant.');
    if (typeof one.until !== 'string' || Number.isNaN(Date.parse(one.until))) throw new Error('until is an ISO time.');
    const a = parseAllowCard(one);
    // Review of #1991, owner B-447 "2 B": opencode-local runs unsandboxed and is refused under a standing approval.
    if (a.runner === 'opencode-local')
      throw new Error('opencode-local runs unsandboxed: its queue asks with its own cards, never under a night card.');
    if (seen.has(a.queue)) throw new Error(`queue ${a.queue} is on the card twice.`);
    seen.add(a.queue);
    return {
      queue: a.queue,
      runner: a.runner,
      model: a.model,
      until: one.until,
      grant: a.grant,
    };
  });
  return { queues };
}

/**
 * F-185-T35: the night card's title: each queue it covers with its runner and model, and when it ends, in NERV's
 * language. Review of #1991: `own` names the opencode-local queues left off it, which keep asking with their own cards.
 */
export function nightRequest(
  card: NightCard,
  language: 'en' | 'it',
  options: { now: Date; timeZone?: string; own?: readonly number[] },
): string {
  const on = (q: NightQueue) =>
    `${queueName(q.queue)} ${language === 'it' ? 'su' : 'on'} ${q.runner}${q.model === 'default' ? '' : ` ${q.model}`}`;
  const list = card.queues.map(on).join(', ');
  const end = Math.max(...card.queues.map((q) => Date.parse(q.until)));
  const when = nearWhen(end, options.now.getTime(), language, {
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
  const own = (options.own ?? []).map(queueName);
  const many = own.length > 1;
  const ownText = !own.length
    ? ''
    : language === 'it'
      ? ` ${own.join(', ')} ${many ? 'girano' : 'gira'} su opencode-local, senza sandbox: ${many ? 'chiedono' : 'chiede'} con le sue carte.`
      : ` ${own.join(', ')} ${many ? 'run' : 'runs'} on opencode-local, unsandboxed: ${many ? 'they ask' : 'it asks'} with ${many ? 'their' : 'its'} own cards.`;
  // B-478: each queue's until as the action carries it (a run that ends sooner keeps its own).
  const exact = exactEnd(
    card.queues.map((q) => q.until),
    language,
  );
  return language === 'it'
    ? `Notte, fino a ${when}, senza altre carte: ${list}. Ogni lotto parte e la PR di ogni job si apre senza carta. Resta valido anche dopo un riavvio del servizio; Pausa o Stop chiudono una coda; il merge resta al lander.${exact}${ownText}`
    : `Night, until ${when}, with no more cards: ${list}. Each batch starts and each job's PR opens without a card. It holds across a service restart; Pause or Stop ends a queue's; the lander still merges.${exact}${ownText}`;
}

/**
 * F-185-T35: the queue.allow_night executor: approves, in one step, the queue grants proposed with this very card, each
 * re-checked as queue.allow checks its own; a queue that no longer qualifies is left unapproved. Throws when none is.
 */
export function approveQueueNight(
  stores: Stores,
  args: Record<string, unknown>,
  approvalId: string | undefined,
  now = new Date(),
): { queues: number[]; approved: true } {
  const card = parseNightCard(args);
  const approved: number[] = [];
  for (const q of card.queues) {
    const s = stores.grants.standing(q.queue);
    // B-444-T06: as queue.allow (B-444-T04), a grant whose card id the supervisor has not written yet (`approval` null) is
    // this card's when every check below holds, and binds it; a different card id still refuses.
    if (!s || s.state !== 'proposed' || !approvalId || (s.approval !== null && s.approval !== approvalId)) continue;
    // B-444-T07: a night card made with a grant's id approves that grant only, never a newer one with the same terms.
    if (q.grant !== s.id) continue;
    const terms = s.runner === q.runner && s.model === q.model && s.until === q.until && s.steps === null;
    // As queue.allow: other terms than the grant's leave it as it is.
    if (!terms) continue;
    // B-444-T08: as queue.allow, a grant of this card that the re-check leaves out is refused here, with the reason.
    const left =
      q.queue > stores.count
        ? `${queueName(q.queue)} is above the ${stores.count} that run: nothing runs.`
        : stores.queues.control(q.queue)
          ? `${queueName(q.queue)} is paused or stopped: nothing runs.`
          : s.until! <= now.toISOString()
            ? "The card's end has passed: nothing runs."
            : null;
    if (left !== null) {
      stores.grants.refuseStanding(s.id, left, now);
      continue;
    }
    if (s.approval === null) stores.grants.setStandingApproval(s.id, approvalId);
    if (stores.grants.approveStanding(s.id, approvalId, now)) approved.push(q.queue);
  }
  if (!approved.length) throw new Error('This card is not the card any queue waits for: nothing runs.');
  return { queues: approved, approved: true };
}

/** B-447-T06 (owner B-447-T04 "2 B"): said on the start card of a queue whose runner is opencode-local, never under a queue card. */
export function ownCardNote(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'opencode-local gira senza sandbox: chiede con le sue carte.'
    : 'opencode-local runs unsandboxed: it asks with its own cards.';
}

/** F-185-T34: every step of the card runs on the queue grant's runner and model. */
export function onGrantRunner(s: Pick<StandingGrant, 'runner' | 'model'>, steps: readonly CardStep[]): boolean {
  return steps.every((x) => x.runner === s.runner && x.model === s.model);
}

export interface StartStepParams {
  queue: number;
  batch: number;
  step: string;
  approval: string;
  /** F-221-T01: the supervisor starts a failed step again (a fresh session after a crash, or after a limit's reset). */
  retry?: boolean;
}

/**
 * What `queue.startStep` did: the job it started, why the start failed (the job row says it too), or `held`: another job
 * has the repository (B-516-T05), or a finished job's Open PR card has the step (B-516-T07); it waits, with no job row.
 */
export type StartStepReply =
  { state: 'running'; jobId: string } | { state: 'failed'; reason: string } | { state: 'held' };

/**
 * `queue.startStep` (item 5), in the nervous process: in one transaction it re-checks the grant (approved, this card,
 * the queue within the count, the same frozen batch, the step open and not tried under this card, no job of the queue
 * running) and writes the running row; then it starts the step with the card's runner and prompt on the card's sortie.
 * A refusal throws and writes nothing; a start that throws leaves a failed row with the reason; a repository another job
 * holds, or a step whose finished job's Open PR card waits, leaves no row (`held`).
 */
export function startQueueStep(
  deps: Stores & {
    db: DatabaseSync;
    start: (input: CodingJobStart, sortieId: string) => { jobId: string };
  },
  params: StartStepParams,
): StartStepReply {
  const { queue, batch, step, approval } = params;
  const claimed = transaction(deps.db, () => {
    // F-164-T93: the owner's Pause or Stop wins over whatever the supervisor read before calling.
    if (deps.queues.control(queue)) throw new Error(`${queueName(queue)} is paused or stopped: nothing starts.`);
    const grant = deps.grants.get(queue, batch);
    if (!grant || grant.state !== 'approved' || grant.approval !== approval)
      throw new Error(`${queueName(queue)} has no approved card for batch ${batch}: nothing starts.`);
    const current = checkBatch(deps, queue, batch, grant.frozen);
    if (current.steps.find((s) => s.step === step)?.state !== 'open')
      throw new Error(`${step} is not open in ${queueName(queue)}'s batch ${batch}.`);
    const row = deps.db
      .prepare(
        "SELECT x.args, x.sortie_id AS sortieId FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.id = ? AND a.decision = 'approve' AND x.tool = 'queue.start_batch'",
      )
      .get(approval) as { args: string; sortieId: string } | undefined;
    if (!row) throw new Error(`No approved start card ${approval}.`);
    const card = parseStartBatchCard(JSON.parse(row.args));
    const entry = card.steps.find((s) => s.step === step);
    if (!entry) throw new Error(`${step} is not on the card.`);
    // F-185-T34: a batch started under a queue grant takes a step only while that grant holds, on its runner and model.
    if (grant.cover) {
      const s = deps.grants.standingById(grant.cover);
      if (!deps.grants.standingLive(s) || s.queue !== queue || !onGrantRunner(s, [entry]))
        throw new Error(`${queueName(queue)}'s queue grant no longer holds: nothing starts.`);
      if (!deps.grants.stepAllowed(s, step))
        throw new Error(`${queueName(queue)}'s queue grant has started its ${s.steps} steps: nothing starts.`);
    }
    const agent = runnerAgent(entry.runner);
    if (!agent) throw new Error(`${step}: ${entry.runner} has no headless job adapter.`);
    const running = deps.grants.running(queue);
    if (running) throw new Error(`${queueName(queue)} already runs ${running.step}.`);
    // B-502-T01: a drain refuses here, before the claim, so the refusal spends no retry and never makes the queue Stuck.
    const drain = activeDrain(deps.db);
    if (drain) throw new EvaDrainingError(drain);
    // F-221-T01: a retry may start a step whose every earlier job under this card failed; nothing else starts twice.
    const earlier = deps.grants.jobs(queue, batch, grant.round).filter((j) => j.step === step);
    if (earlier.length && !(params.retry && earlier.every((j) => j.state === 'failed')))
      throw new Error(`${step} was already tried under this card.`);
    // B-516-T05: the supervisor may have read the repository as free just before another queue's start took it.
    if (lockHolder(deps.db, `coding:${entry.repo}`)) return null;
    // B-516-T07: or just between a job's end and its Open PR card, both written by this process: the card is here now.
    if (waitingJobCards(deps.db, new Date()).has(step)) return null;
    const claim = deps.grants.claimJob({
      queue,
      batch,
      step,
      runner: entry.runner,
      model: entry.model,
      round: grant.round,
      grant: grant.cover,
    });
    return { claim, card, entry, agent, sortieId: row.sortieId };
  });
  if (!claimed) return { state: 'held' };
  const { claim, card, entry, agent, sortieId } = claimed;
  try {
    const out = deps.start(
      {
        repoId: entry.repo,
        agent,
        prompt: stepPrompt(card, entry),
        ...(entry.model === 'default' ? {} : { model: entry.model }),
        stepId: step.slice(step.indexOf(':') + 1),
        onBehalfOf: `queue ${queue}`,
      },
      sortieId,
    );
    deps.grants.setJobId(claim, out.jobId);
    return { state: 'running', jobId: out.jobId };
  } catch (e) {
    if (e instanceof EvaLockedError) {
      deps.grants.dropClaim(claim);
      return { state: 'held' };
    }
    const reason = e instanceof Error ? e.message : String(e);
    deps.grants.endJob(claim, 'failed', reason);
    return { state: 'failed', reason: reason.slice(0, 500) };
  }
}
