/**
 * F-185-T04 (docs/design/F-185-T04.md, items 4 to 6 and 8): the queue.start_batch card and what the nervous process
 * does with it. The card lists each step of a queue's batch with its runner, model and the fixed prompt every agent is
 * told; approving it approves that batch's grant, re-checked; `startQueueStep` (the nervous RPC `queue.startStep`)
 * re-checks again and starts one step through the store's own CodingJobs. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { batchBrief, jobBrief } from './batch-brief.ts';
import type { CodingJobStart } from './coding-job-runner.ts';
import { activeDrain, EvaDrainingError, EvaLockedError, lockHolders } from './eva-jobs.ts';
import type { JobWait } from './job-rules.ts';
import type { CardStep, QueueGrants, StandingGrant } from './queue-grants.ts';
import { RUNNERS, queueName, runnerAgent, runnerModels, type Runner } from './queue-runs.ts';
import { BATCH_SIZE } from './queues.ts';
import { promptHash } from './session-limit-resume.ts';
import type { QueueStore } from './queue-store.ts';
import { transaction } from './sqlite-transaction.ts';
import { coversModel, startsNow, STEP_TIERS, tierNote, type StepTier } from './step-tier.ts';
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
/** The owner's note, or a repair's line; on a card from before F-185-T48 all that the repair is told. */
const NOTE_MAX = 16_000;
const MODEL_MAX = 100;
const BRIEF_MAX = 6000;

/** A queue.start_batch card's arguments, checked. */
export function parseStartBatchCard(value: unknown, kept = false): StartBatchCard {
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
    const given = raw as Record<string, unknown> | null;
    // F-185-T25: a card already made still starts once its tier's model is gone, on the agent's default.
    const s =
      kept && given && STEP_TIERS.includes(given.tier as StepTier) && RUNNERS.includes(given.runner as Runner)
        ? { ...given, ...startsNow(given as unknown as CardStep) }
        : given;
    if (
      !s ||
      typeof s !== 'object' ||
      Object.keys(s).some((k) => !['step', 'repo', 'runner', 'model', 'tier', 'note', 'told'].includes(k))
    )
      throw new Error('A card step takes step, repo, runner, model, tier, note and told.');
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
    if (s.tier !== undefined && !STEP_TIERS.includes(s.tier as StepTier))
      throw new Error(`tier is one of ${STEP_TIERS.join(', ')}.`);
    if (s.note !== undefined && (typeof s.note !== 'string' || !s.note || s.note.length > NOTE_MAX))
      throw new Error(`note has 1 to ${NOTE_MAX} characters.`);
    if (s.told !== undefined && !/^[0-9a-f]{64}$/.test(String(s.told))) throw new Error('told is a hash.');
    return {
      step: s.step as string,
      repo: s.repo as string,
      runner,
      model: s.model as string,
      ...(s.tier !== undefined ? { tier: s.tier as StepTier } : {}),
      ...(s.note !== undefined ? { note: s.note as string } : {}),
      ...(s.told !== undefined ? { told: s.told as string } : {}),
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
  const missing = tierNote(card.steps, language);
  const note = missing ? `${missing}. ` : '';
  return language === 'it'
    ? `${letter}, lotto ${card.batch}: ${n} ${n === 1 ? 'passo' : 'passi'} — ${steps}. ${note}Ogni passo: 30 min, limite $2; ogni push è la tua carta arancione.`
    : `${letter}, batch ${card.batch}: ${n} ${n === 1 ? 'step' : 'steps'} — ${steps}. ${note}Each step: 30 min, $2 limit; every push is your Orange card.`;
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

/** B-447-T06 (owner B-447-T04 "2 B"): said on the start card of a queue whose runner is opencode-local, never under a queue card. */
export function ownCardNote(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'opencode-local gira senza sandbox: chiede con le sue carte.'
    : 'opencode-local runs unsandboxed: it asks with its own cards.';
}

/** F-268-T11, F-268-T14: the queue's end and step limit hold for a batch with a card of its own, also a switch's. */
export function ownCardLimits(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'La fine della coda e il suo limite di passi valgono anche per questo lotto.'
    : 'The queue’s end time and its step limit hold for this batch.';
}

/** F-185-T34: every step of the card runs on the queue grant's runner and model; F-185-T25: or a tier's its Save named. */
export function onGrantRunner(
  s: Pick<StandingGrant, 'runner' | 'model' | 'told'>,
  steps: readonly CardStep[],
): boolean {
  return steps.every((x) => coversModel(s, x));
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
 * What `queue.startStep` did: the job it started, why the start failed (the job row says it too), or `held`: the jobs
 * that run in the repository hold it back (B-516-T05; F-239-T02: `wait` says how), or a finished job's Open PR card has
 * the step (B-516-T07); it waits, with no job row.
 */
export type StartStepReply =
  { state: 'running'; jobId: string } | { state: 'failed'; reason: string } | { state: 'held'; wait?: JobWait };

/**
 * `queue.startStep` (item 5), in the nervous process: in one transaction it re-checks the grant (approved, this card,
 * the queue within the count, the same frozen batch, the step open and not tried under this card, no job of the queue
 * running) and writes the running row; then it starts the step with the card's runner and prompt on the card's sortie.
 * A refusal throws and writes nothing; a start that throws leaves a failed row with the reason; a step that the
 * jobs of its repository hold back, or one whose finished job's Open PR card waits, leaves no row (`held`).
 */
export function startQueueStep(
  deps: Stores & {
    db: DatabaseSync;
    start: (input: CodingJobStart, sortieId: string) => { jobId: string };
    /** F-239-T02: why the step does not start beside the jobs of its repository (absent: any job holds it). */
    wait?: (repo: string, step: string) => JobWait | null;
    /** F-185-T48: what a repair's job is told, when `told` of its card covers it. */
    repairText?: (step: string, told: string) => string | undefined;
    /** B-614: the jobs stopped at their usage limit. */
    limited?: {
      /** What its session was told (`promptHash`). */
      told: (jobId: string) => string | undefined;
      /** It goes on (`CodingJobs.resumeLimited`), `prompt` being what it was told. */
      resume: (jobId: string, prompt: string) => { jobId: string };
      /** A job whose step starts in a new session does not go on as well. */
      drop: (jobId: string) => void;
    };
  },
  params: StartStepParams,
): StartStepReply {
  const { queue, batch, step, approval } = params;
  const waitFor = (repo: string): JobWait | null => {
    if (deps.wait) return deps.wait(repo, step.slice(step.indexOf(':') + 1));
    const running = lockHolders(deps.db, `coding:${repo}`).length;
    return running ? { cause: 'repo-held', repo, running, limit: 1 } : null;
  };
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
    const card = parseStartBatchCard(JSON.parse(row.args), true);
    const named = card.steps.find((s) => s.step === step);
    if (!named) throw new Error(`${step} is not on the card.`);
    // F-185-T48: a repair's card names it; its job is told the text that the card covers, or nothing starts.
    const text = named.told && deps.repairText?.(step, named.told);
    if (named.told && !text) throw new Error(`${step}: what its job is told changed since the card: nothing starts.`);
    const entry = text ? { ...named, note: text } : named;
    // F-185-T34: a batch started under a queue grant takes a step only while that grant holds, on its runner and model.
    if (grant.cover) {
      const s = deps.grants.standingById(grant.cover);
      if (!deps.grants.standingLive(s) || s.queue !== queue || !onGrantRunner(s, [entry]))
        throw new Error(`${queueName(queue)}'s queue grant no longer holds: nothing starts.`);
      if (!deps.grants.stepAllowed(s, step))
        throw new Error(`${queueName(queue)}'s queue grant has started its ${s.steps} steps: nothing starts.`);
    }
    // F-268-T14: a batch switched to another agent counts towards the queue's step limit too.
    const counted = grant.switchTo ? deps.grants.standing(queue) : null;
    if (counted && !deps.grants.stepAllowed(counted, step))
      throw new Error(`${queueName(queue)}'s queue grant has started its ${counted.steps} steps: nothing starts.`);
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
    // B-614: also a job of an earlier round, as a restart of NERV ends the round.
    const waits = deps.limited && deps.grants.limitedJob(queue, batch, entry);
    // The session knows only what it was told: a newer card with another note or brief starts a new one.
    const limited =
      waits && deps.limited!.told(waits.jobId) === promptHash(stepPrompt(card, entry)) ? waits : undefined;
    if (limited?.resetAt && Date.parse(limited.resetAt) > Date.now())
      throw new Error(`${step} waits for its usage limit's reset.`);
    // B-516-T05: the supervisor may have read the repository as free just before another queue's start took it.
    const wait = waitFor(entry.repo);
    if (wait) return { wait };
    // B-516-T07: or read the cards just before a job wrote its Open PR card and let the repository go: the card is here now.
    if (waitingJobCards(deps.db, new Date()).has(step)) return null;
    if (limited) {
      deps.grants.reopenLimited(limited.jobId, grant.round, grant.cover, counted?.id);
      return { claim: limited.jobId, card, entry, agent, sortieId: row.sortieId, limited };
    }
    for (const j of deps.grants.jobs(queue, batch)) if (j.step === step) deps.limited?.drop(j.jobId);
    const claim = deps.grants.claimJob({
      queue,
      batch,
      step,
      runner: entry.runner,
      model: entry.model,
      round: grant.round,
      grant: grant.cover,
      countsFor: counted?.id,
    });
    return { claim, card, entry, agent, sortieId: row.sortieId };
  });
  if (!claimed) return { state: 'held' };
  if ('wait' in claimed) return { state: 'held', wait: claimed.wait };
  const { claim, card, entry, agent, sortieId } = claimed;
  const held = (repo: string): StartStepReply => {
    const wait = waitFor(repo);
    return { state: 'held', ...(wait ? { wait } : {}) };
  };
  if ('limited' in claimed)
    try {
      deps.limited!.resume(claim, stepPrompt(card, entry));
      return { state: 'running', jobId: claim };
    } catch (e) {
      if (e instanceof EvaLockedError || e instanceof EvaDrainingError) {
        deps.grants.limitedAgain(claimed.limited!);
        return held(entry.repo);
      }
      const reason = e instanceof Error ? e.message : String(e);
      deps.grants.endJob(claim, 'failed', reason, new Date(), { cause: 'not-resumed' });
      return { state: 'failed', reason: reason.slice(0, 500) };
    }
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
      return held(entry.repo);
    }
    const reason = e instanceof Error ? e.message : String(e);
    deps.grants.endJob(claim, 'failed', reason);
    return { state: 'failed', reason: reason.slice(0, 500) };
  }
}
